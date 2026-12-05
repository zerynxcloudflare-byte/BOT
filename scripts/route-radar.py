#!/usr/bin/env python3
"""Bounded two-phase Cloudflare edge radar. All probing runs in GitHub Actions."""
import asyncio,ipaddress,json,os,random,re,ssl,time,urllib.request

MAX_CANDIDATES=256
DEEP_CANDIDATES=96
PUBLISH_LIMIT=64
TCP_CONCURRENCY=64
TLS_CONCURRENCY=24
TCP_TIMEOUT=1.8
TLS_TIMEOUT=3.0
PROBES_PER_IP=3
USER_AGENT="ZERYNX-Route-Radar/2.0"
FALLBACK_CIDRS=("173.245.48.0/20","103.21.244.0/22","103.22.200.0/22","103.31.4.0/22","141.101.64.0/18","108.162.192.0/18","190.93.240.0/20","188.114.96.0/20","197.234.240.0/22","198.41.128.0/17","162.158.0.0/15","104.16.0.0/13","104.24.0.0/14","172.64.0.0/13","131.0.72.0/22")

def valid_worker_host(host):
 host=str(host or "").strip()
 try:ipaddress.ip_address(host);return False
 except ValueError:pass
 return bool(re.fullmatch(r"(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?[.])+[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?",host))

def load_ranges():
 req=urllib.request.Request("https://www.cloudflare.com/ips-v4",headers={"User-Agent":USER_AGENT})
 try:
  with urllib.request.urlopen(req,timeout=8) as response: rows=response.read(65536).decode("ascii").splitlines()
  networks=[ipaddress.ip_network(row.strip()) for row in rows if row.strip()]
  if networks:return networks
 except Exception as error:print("Cloudflare range fetch failed; using fallback:",str(error)[:120])
 return [ipaddress.ip_network(row) for row in FALLBACK_CIDRS]

def candidates(networks=None,limit=MAX_CANDIDATES,rng=None):
 networks=networks or load_ranges();rng=rng or random.SystemRandom();found=set()
 for network in networks:
  if network.version!=4 or network.num_addresses<=4:continue
  usable=network.num_addresses-2
  for offset in rng.sample(range(1,usable+1),min(32,usable)):found.add(str(network.network_address+offset))
 result=list(found);rng.shuffle(result)
 return result[:max(1,min(int(limit),MAX_CANDIDATES))]

async def tcp_probe(ip,semaphore):
 async with semaphore:
  started=time.perf_counter();writer=None
  try:
   _,writer=await asyncio.wait_for(asyncio.open_connection(ip,443),timeout=TCP_TIMEOUT)
   return (ip,max(1,round((time.perf_counter()-started)*1000)))
  except Exception:return None
  finally:
   if writer:
    writer.close()
    try:await writer.wait_closed()
    except Exception:pass

async def tls_probe(ip,host,path,context,semaphore):
 async with semaphore:
  started=time.perf_counter();writer=None
  try:
   reader,writer=await asyncio.wait_for(asyncio.open_connection(ip,443,ssl=context,server_hostname=host,ssl_handshake_timeout=TLS_TIMEOUT),timeout=TLS_TIMEOUT+.5)
   request=f"GET {path} HTTP/1.1\\r\\nHost: {host}\\r\\nUser-Agent: {USER_AGENT}\\r\\nAccept: application/json\\r\\nConnection: close\\r\\n\\r\\n"
   writer.write(request.encode("ascii"));await asyncio.wait_for(writer.drain(),timeout=1)
   header=await asyncio.wait_for(reader.readuntil(b"\\r\\n\\r\\n"),timeout=TLS_TIMEOUT)
   if b" 200 " not in header.split(b"\\r\\n",1)[0]:return None
   body=await asyncio.wait_for(reader.read(2048),timeout=TLS_TIMEOUT)
   if b'"ok":true' not in body.replace(b" ",b""):return None
   return max(1,round((time.perf_counter()-started)*1000))
  except Exception:return None
  finally:
   if writer:
    writer.close()
    try:await writer.wait_closed()
    except Exception:pass

def score_candidate(latencies):
 good=sorted(int(v) for v in latencies if isinstance(v,(int,float)) and v>0)
 if len(good)<2:return None
 median=good[len(good)//2];jitter=good[-1]-good[0];reliability=len(good)/PROBES_PER_IP
 score=max(0,min(1000,round(1000-median*.65-jitter*1.5-(1-reliability)*180)))
 return {"latency_ms":median,"jitter_ms":jitter,"success_rate":round(reliability,3),"score":score}

async def scan(host,path,addresses):
 tcp_sem=asyncio.Semaphore(TCP_CONCURRENCY)
 tcp_rows=await asyncio.gather(*(tcp_probe(ip,tcp_sem) for ip in addresses))
 reachable=sorted((r for r in tcp_rows if r),key=lambda r:r[1])[:DEEP_CANDIDATES]
 context=ssl.create_default_context();tls_sem=asyncio.Semaphore(TLS_CONCURRENCY)
 async def verify(ip):
  results=await asyncio.gather(*(tls_probe(ip,host,path,context,tls_sem) for _ in range(PROBES_PER_IP)))
  measured=score_candidate([v for v in results if v])
  return {"ip":ip,"healthy":True,"probe_count":PROBES_PER_IP,**measured} if measured else None
 rows=await asyncio.gather(*(verify(ip) for ip,_ in reachable))
 return sorted((r for r in rows if r),key=lambda r:(-r["score"],r["latency_ms"],r["jitter_ms"]))[:PUBLISH_LIMIT],len(tcp_rows),len([r for r in tcp_rows if r])

async def main():
 host=os.environ.get("WORKER_HOST","").strip()
 path=os.environ.get("RADAR_HEALTH_PATH","/").strip()
 if not valid_worker_host(host):raise SystemExit("Set WORKER_HOST to a valid hostname without https://")
 if not path.startswith("/") or any(c in path for c in "\\r\\n "):raise SystemExit("RADAR_HEALTH_PATH must be a safe absolute path")
 started=int(time.time());addresses=candidates()
 verified,scanned,reachable=await scan(host,path,addresses)
 with open("radar-results.json","w",encoding="utf-8") as output:
  json.dump({"started_at":started,"scanned":scanned,"tcp_reachable":reachable,"candidates":verified},output,separators=(",",":"))
 print(f"TCP phase: {scanned} scanned, {reachable} reachable; TLS+health phase: {len(verified)} verified.")
 if not verified:raise SystemExit("No routes passed repeated TLS health checks; last known-good pool is preserved.")

if __name__=="__main__":asyncio.run(main())
