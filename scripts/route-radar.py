#!/usr/bin/env python3
"""Bounded Cloudflare edge radar. Runs on GitHub Actions, never inside Worker."""
import asyncio,ipaddress,json,os,random,re,ssl,statistics,time,urllib.request
PORTS=(443,8443,2053,2083,2087,2096)
MAX_IPS=256;QUICK_LIMIT=96;MAX_RESULTS=64
QUICK_CONCURRENCY=96;DEEP_CONCURRENCY=24;QUICK_TIMEOUT=1.5;DEEP_TIMEOUT=3.0
ATTEMPTS=3;MIN_SUCCESS=2;UA="ZERYNX-Route-Radar/2.0"
SOURCES=("https://www.cloudflare.com/ips-v4","https://raw.githubusercontent.com/cmliu/cmliu/main/CF-CIDR.txt",
 "https://raw.githubusercontent.com/ipverse/asn-ip/master/as/13335/ipv4-aggregated.txt",
 "https://raw.githubusercontent.com/ipverse/asn-ip/master/as/209242/ipv4-aggregated.txt")
FALLBACK=("173.245.48.0/20","103.21.244.0/22","103.22.200.0/22","103.31.4.0/22","141.101.64.0/18",
 "108.162.192.0/18","190.93.240.0/20","188.114.96.0/20","197.234.240.0/22","198.41.128.0/17",
 "162.158.0.0/15","104.16.0.0/13","104.24.0.0/14","172.64.0.0/13","131.0.72.0/22")
def valid_host(host):
 host=str(host or "").strip()
 if not host or len(host)>253:return False
 try:ipaddress.ip_address(host);return False
 except ValueError:pass
 return bool(re.fullmatch(r"(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?[.])+[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?",host))
def valid_path(path):
 return str(path or "").startswith("/") and len(str(path))<=120 and not any(c in str(path) for c in "\r\n ")
def supported_port(port):
 try:return int(port) in PORTS
 except (TypeError,ValueError):return False
def fetch_text(url):
 req=urllib.request.Request(url,headers={"User-Agent":UA})
 with urllib.request.urlopen(req,timeout=8) as r:
  if r.status!=200:raise RuntimeError("source_http_"+str(r.status))
  return r.read(1_000_000).decode("utf-8","replace")
def parse_networks(text):
 out=[]
 for line in str(text or "").splitlines():
  value=line.strip().split("#",1)[0].strip()
  if not value:continue
  try:
   net=ipaddress.ip_network(value,strict=False)
   if net.version==4:out.append(net)
  except ValueError:pass
 return out
def parse_ips(text):
 out=[]
 for line in str(text or "").splitlines():
  value=line.strip().split("#",1)[0].strip()
  if not value or "/" in value:continue
  if ":" in value:value=value.rsplit(":",1)[0]
  try:
   ip=ipaddress.ip_address(value)
   if ip.version==4 and ip.is_global:out.append(str(ip))
  except ValueError:pass
 return out
async def load_networks():
 data=await asyncio.gather(*(asyncio.to_thread(fetch_text,u) for u in SOURCES),return_exceptions=True)
 official=parse_networks(data[0]) if not isinstance(data[0],Exception) else []
 if not official:official=parse_networks("\n".join(FALLBACK))
 seeds=[]
 for part in data[1:]:
  if isinstance(part,Exception):continue
  seeds.extend(parse_ips(part))
  for net in parse_networks(part):
   if net.num_addresses<=4096 and any(net.subnet_of(x) for x in official):seeds.extend(str(x) for x in net.hosts())
 seeds=[x for x in dict.fromkeys(seeds) if any(ipaddress.ip_address(x) in n for n in official)]
 return tuple(official),seeds
def sample_ips(networks,seeds):
 rng=random.SystemRandom();out=list(dict.fromkeys(seeds))[:MAX_IPS]
 for _ in range(MAX_IPS*8):
  if len(out)>=MAX_IPS:break
  net=rng.choice(networks)
  if net.num_addresses>2:
   ip=str(net.network_address+rng.randrange(1,net.num_addresses-1))
   if ip not in out:out.append(ip)
 return out[:MAX_IPS]
async def tcp_probe(ip,port,sem):
 async with sem:
  t=time.perf_counter();writer=None
  try:
   _,writer=await asyncio.wait_for(asyncio.open_connection(ip,port),timeout=QUICK_TIMEOUT)
   return {"ip":ip,"port":port,"tcp_ms":max(1,round((time.perf_counter()-t)*1000))}
  except Exception:return None
  finally:
   if writer:
    writer.close()
    try:await writer.wait_closed()
    except Exception:pass
async def tls_connect(ip,port,host,ctx):
 t=time.perf_counter();reader=writer=None
 try:
  reader,writer=await asyncio.wait_for(asyncio.open_connection(ip,port,ssl=ctx,server_hostname=host,ssl_handshake_timeout=DEEP_TIMEOUT),timeout=DEEP_TIMEOUT+.5)
  return reader,writer,max(1,round((time.perf_counter()-t)*1000))
 except Exception:
  if writer:
   writer.close()
   try:await writer.wait_closed()
   except Exception:pass
  return None
async def check_worker_health(reader,writer,host,path):
 try:
  writer.write((f"GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\nAccept: application/json\r\nAccept-Encoding: identity\r\nUser-Agent: {UA}\r\n\r\n").encode("ascii"))
  await asyncio.wait_for(writer.drain(),timeout=DEEP_TIMEOUT)
  status=await asyncio.wait_for(reader.readline(),timeout=DEEP_TIMEOUT)
  parts=status.decode("ascii","replace").strip().split()
  if len(parts)<2 or not parts[1].isdigit() or int(parts[1])!=200:return False
  total=0
  while True:
   line=await asyncio.wait_for(reader.readline(),timeout=DEEP_TIMEOUT);total+=len(line)
   if not line or line in (b"\r\n",b"\n") or total>8192:break
  body=await asyncio.wait_for(reader.read(1024),timeout=DEEP_TIMEOUT)
  return b'"ok":true' in body.replace(b" ",b"")
 except Exception:return False
async def deep_probe(row,host,path,sem,ctx):
 async with sem:
  lat=[];successes=0;health_checked=False;health_ok=False
  for _ in range(ATTEMPTS):
   conn=await tls_connect(row["ip"],row["port"],host,ctx)
   if conn:
    reader,writer,ms=conn;successes+=1;lat.append(ms)
    if not health_checked:
     health_checked=True;health_ok=await check_worker_health(reader,writer,host,path)
    writer.close()
    try:await writer.wait_closed()
    except Exception:pass
   await asyncio.sleep(.06)
  if successes<MIN_SUCCESS or not health_checked or not health_ok:return None
  return {"ip":row["ip"],"port":row["port"],"healthy":True,
   "latency_ms":max(1,round(statistics.median(lat))),"successes":successes,"attempts":ATTEMPTS}

async def main():
 host=os.environ.get("WORKER_HOST","").strip().lower();path=os.environ.get("HEALTH_PATH","/").strip()
 if not valid_host(host):raise SystemExit("Set WORKER_HOST to a hostname without https://")
 if not valid_path(path):raise SystemExit("Invalid HEALTH_PATH")
 started=int(time.time());nets,seeds=await load_networks();ips=sample_ips(nets,seeds)
 if not ips:raise SystemExit("No Cloudflare IP candidates; previous pool remains")
 sem=asyncio.Semaphore(QUICK_CONCURRENCY)
 quick=await asyncio.gather(*(tcp_probe(ip,p,sem) for ip in ips for p in PORTS))
 alive=sorted((x for x in quick if x),key=lambda x:(x["tcp_ms"],x["ip"],x["port"]))[:QUICK_LIMIT]
 if not alive:raise SystemExit("No open TCP candidates; previous pool remains")
 ctx=ssl.create_default_context();deep_sem=asyncio.Semaphore(DEEP_CONCURRENCY)
 rows=await asyncio.gather(*(deep_probe(x,host,path,deep_sem,ctx) for x in alive))
 healthy=sorted((x for x in rows if x),key=lambda x:(x["latency_ms"],-x["successes"],x["ip"],x["port"]))[:MAX_RESULTS]
 if not healthy:raise SystemExit("No TLS + Worker health routes; previous pool remains")
 payload={"started_at":started,"scanned":len(ips)*len(PORTS),"target_host":host,
  "run_id":os.environ.get("GITHUB_RUN_ID",""),"run_attempt":os.environ.get("GITHUB_RUN_ATTEMPT","1"),"candidates":healthy}
 with open("radar-results.json","w",encoding="utf-8") as f:json.dump(payload,f,separators=(",",":"))
 print(f"{payload['scanned']} TCP probes; {len(healthy)} TLS + Worker-health verified routes.")
if __name__=="__main__":asyncio.run(main())
