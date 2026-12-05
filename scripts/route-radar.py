#!/usr/bin/env python3
"""Multi-source Cloudflare/edge radar. Runs on GitHub Actions, never inside Worker.
Every published route passes TCP, repeated TLS with the real Worker SNI, and one
actual Worker health request. Worker invocations are bounded to one per route."""
import asyncio,ipaddress,json,os,random,re,socket,ssl,statistics,time,urllib.parse,urllib.request
PORTS=(443,8443,2053,2083,2087,2096)
MAX_IPS=256;QUICK_LIMIT=96;MAX_RESULTS=64
QUICK_CONCURRENCY=96;DEEP_CONCURRENCY=24;QUICK_TIMEOUT=1.5;DEEP_TIMEOUT=3.0
ATTEMPTS=3;MIN_SUCCESS=2;UA="ZERYNX-Route-Radar/2.1"
SOURCE_URLS=(
 "https://www.cloudflare.com/ips-v4/",
 "https://raw.githubusercontent.com/cmliu/cmliu/main/CF-CIDR.txt",
 "https://raw.githubusercontent.com/ipverse/asn-ip/master/as/13335/ipv4-aggregated.txt",
 "https://raw.githubusercontent.com/ipverse/asn-ip/master/as/209242/ipv4-aggregated.txt",
 "https://raw.githubusercontent.com/ipverse/asn-ip/master/as/24429/ipv4-aggregated.txt",
 "https://raw.githubusercontent.com/ipverse/asn-ip/master/as/199524/ipv4-aggregated.txt",
 "https://raw.githubusercontent.com/cmliu/ACL4SSR/main/baipiao.txt",
 "https://raw.githubusercontent.com/Blacknuno/Nova-Proxy/refs/heads/main/dominos.text",
 "https://raw.githubusercontent.com/Blacknuno/Nova-Proxy/refs/heads/main/IRdominos.text",
)
FALLBACK_CIDRS=("173.245.48.0/20","103.21.244.0/22","103.22.200.0/22","103.31.4.0/22",
 "141.101.64.0/18","108.162.192.0/18","190.93.240.0/20","188.114.96.0/20",
 "197.234.240.0/22","198.41.128.0/17","162.158.0.0/15","104.16.0.0/13",
 "104.24.0.0/14","172.64.0.0/13","131.0.72.0/22")
CLOUDFLARE_NETWORKS=tuple(ipaddress.ip_network(value) for value in FALLBACK_CIDRS)
def is_cloudflare_edge_ip(value):
 try:
  address=ipaddress.ip_address(str(value).strip())
  return address.version==4 and any(address in network for network in CLOUDFLARE_NETWORKS)
 except ValueError:return False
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
   if net.version==4 and net.num_addresses>2:out.append(net)
  except ValueError:pass
 return out
def parse_ip_port_lines(text,source):
 out=[]
 for line in str(text or "").splitlines():
  value=line.strip().split("#",1)[0].strip()
  if not value:continue
  if "://" in value:
   parsed=urllib.parse.urlparse(value);value=parsed.netloc
  if value.startswith("[") or "/" in value:continue
  if ":" in value:
   ip_text,port_text=value.rsplit(":",1)
   if not port_text.isdigit():continue
   port=int(port_text)
  else:ip_text,port_text=value,443;port=443
  try:
   ip=ipaddress.ip_address(ip_text)
   if ip.version==4 and ip.is_global and supported_port(port):out.append((str(ip),port,source))
  except ValueError:pass
 return out

def parse_ip_lines(text):
 # Compatibility helper for unit tests and external tooling: plain public IPv4 seeds.
 return list(dict.fromkeys(ip for ip,port,_source in parse_ip_port_lines(text, "seed") if port==443))

def parse_domains(text):
 out=[]
 for line in str(text or "").splitlines():
  value=line.strip().split("#",1)[0].strip()
  if not value:continue
  if "://" in value:host=urllib.parse.urlparse(value).hostname
  else:host=value.split("/",1)[0].rsplit(":",1)[0]
  if not host or len(host)>253 or "." not in host:continue
  try:ipaddress.ip_address(host);continue
  except ValueError:pass
  if re.fullmatch(r"(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\\.)+[A-Za-z]{2,63}",host):
   out.append(host.lower())
 return list(dict.fromkeys(out))
async def resolve_domain(host,sem):
 async with sem:
  try:
   records=await asyncio.to_thread(socket.getaddrinfo,host,443,socket.AF_INET,socket.SOCK_STREAM)
   result=[]
   for item in records:
    ip=item[4][0]
    try:
     address=ipaddress.ip_address(ip)
     if address.version==4 and address.is_global:result.append(str(address))
    except ValueError:pass
   return list(dict.fromkeys(result))
  except Exception:return []
async def load_sources():
 results=await asyncio.gather(*(asyncio.to_thread(fetch_text,url) for url in SOURCE_URLS),return_exceptions=True)
 networks=[]
 for result in results[:6]:
  if not isinstance(result,Exception):networks.extend(parse_networks(result))
 if not networks:networks=parse_networks("\n".join(FALLBACK_CIDRS))
 proxy_pairs=[] if isinstance(results[6],Exception) else parse_ip_port_lines(results[6],"proxyip")
 proxy_pairs=[row for row in proxy_pairs if is_cloudflare_edge_ip(row[0])]
 domains=[]
 for result in results[7:]:
  if not isinstance(result,Exception):domains.extend(parse_domains(result))
 sem=asyncio.Semaphore(16)
 resolved=await asyncio.gather(*(resolve_domain(domain,sem) for domain in list(dict.fromkeys(domains))[:100]))
 domain_pairs=[(ip,443,"domain") for group in resolved for ip in group if is_cloudflare_edge_ip(ip)]
 return tuple(networks),proxy_pairs[:160],domain_pairs[:160]
def sample_ips(networks,count):
 usable=[]
 for net in networks:
  if net.version!=4:continue
  for edge in CLOUDFLARE_NETWORKS:
   if not net.overlaps(edge):continue
   low=max(int(net.network_address),int(edge.network_address))+1
   high=min(int(net.broadcast_address),int(edge.broadcast_address))-1
   if high>=low:usable.append((low,high))
 if not usable:return []
 rng=random.SystemRandom();out=[];seen=set()
 for _ in range(count*24):
  if len(out)>=count:break
  low,high=rng.choice(usable)
  ip=str(ipaddress.IPv4Address(rng.randint(low,high)))
  if ip in seen:continue
  seen.add(ip);out.append(ip)
 return out
async def tcp_probe(ip,port,source,sem):
 async with sem:
  started=time.perf_counter();writer=None
  try:
   _,writer=await asyncio.wait_for(asyncio.open_connection(ip,port),timeout=QUICK_TIMEOUT)
   return {"ip":ip,"port":port,"source":source,"tcp_ms":max(1,round((time.perf_counter()-started)*1000))}
  except Exception:return None
  finally:
   if writer:
    writer.close()
    try:await writer.wait_closed()
    except Exception:pass
async def tls_connect(ip,port,host,ctx):
 started=time.perf_counter();reader=writer=None
 try:
  reader,writer=await asyncio.wait_for(asyncio.open_connection(ip,port,ssl=ctx,server_hostname=host,ssl_handshake_timeout=DEEP_TIMEOUT),timeout=DEEP_TIMEOUT+.5)
  return reader,writer,max(1,round((time.perf_counter()-started)*1000))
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
  return {"ip":row["ip"],"port":row["port"],"source":row["source"],"healthy":True,
   "latency_ms":max(1,round(statistics.median(lat))),"successes":successes,"attempts":ATTEMPTS}
async def main():
 host=os.environ.get("WORKER_HOST","").strip().lower();path=os.environ.get("HEALTH_PATH","/").strip()
 if not valid_host(host):raise SystemExit("Set WORKER_HOST to a hostname without https://")
 if not valid_path(path):raise SystemExit("Invalid HEALTH_PATH")
 started=int(time.time());networks,proxy_pairs,domain_pairs=await load_sources()
 if not networks and not proxy_pairs and not domain_pairs:raise SystemExit("No usable source data; previous pool remains")
 random_ips=sample_ips(networks,MAX_IPS)
 pair_sources={}
 for ip in random_ips:
  for port in PORTS:pair_sources.setdefault((ip,port),"cidr")
 for ip,port,source in proxy_pairs:pair_sources[(ip,port)]=source
 for ip,port,source in domain_pairs:pair_sources.setdefault((ip,port),source)
 if not pair_sources:raise SystemExit("No candidate IP/port pairs; previous pool remains")
 sem=asyncio.Semaphore(QUICK_CONCURRENCY)
 quick=await asyncio.gather(*(tcp_probe(ip,port,source,sem) for (ip,port),source in pair_sources.items()))
 alive=sorted((x for x in quick if x),key=lambda x:(x["tcp_ms"],x["ip"],x["port"]))[:QUICK_LIMIT]
 if not alive:raise SystemExit("No open TCP candidates; previous pool remains")
 ctx=ssl.create_default_context();deep_sem=asyncio.Semaphore(DEEP_CONCURRENCY)
 rows=await asyncio.gather(*(deep_probe(x,host,path,deep_sem,ctx) for x in alive))
 healthy=sorted((x for x in rows if x),key=lambda x:(x["latency_ms"],-x["successes"],x["ip"],x["port"]))[:MAX_RESULTS]
 if not healthy:raise SystemExit("No TLS + Worker-health routes; previous pool remains")
 payload={"started_at":started,"scanned":len(pair_sources),"target_host":host,
  "run_id":os.environ.get("GITHUB_RUN_ID",""),"run_attempt":os.environ.get("GITHUB_RUN_ATTEMPT","1"),"candidates":healthy}
 with open("radar-results.json","w",encoding="utf-8") as f:json.dump(payload,f,separators=(",",":"))
 print(f"{payload['scanned']} TCP IP/port probes; {len(healthy)} TLS + Worker-health verified routes from multiple sources.")
if __name__=="__main__":asyncio.run(main())
