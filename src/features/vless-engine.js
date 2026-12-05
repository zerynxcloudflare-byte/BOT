
const PATH = "/vless";
export const TUNNEL_BUFFER_LIMIT = 4 * 1024 * 1024;
export const WEBSOCKET_DRAIN_HIGH_WATER = 512 * 1024;
export function shouldPauseWebSocketSend(bufferedAmount) {
  return Math.max(0, Number(bufferedAmount) || 0) > WEBSOCKET_DRAIN_HIGH_WATER;
}

const enc = new TextEncoder();
const hmacKeys = new Map();
const dec = new TextDecoder();
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
const fromHex = value => /^[0-9a-f]{32}$/i.test(value) ? Uint8Array.from(value.match(/../g), x => parseInt(x, 16)) : null;
const uuid = bytes => { const h=hex(bytes); return h.slice(0,8)+"-"+h.slice(8,12)+"-"+h.slice(12,16)+"-"+h.slice(16,20)+"-"+h.slice(20); };
const secretOk = env => typeof env.VLESS_SECRET === "string" && env.VLESS_SECRET.length >= 32;
async function mac(env, data) {
  const secret=env.VLESS_SECRET;
  let keyPromise=hmacKeys.get(secret);
  if(!keyPromise){
    keyPromise=crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
    hmacKeys.set(secret,keyPromise);
    if(hmacKeys.size>4)hmacKeys.delete(hmacKeys.keys().next().value);
  }
  const key=await keyPromise;
  return new Uint8Array(await crypto.subtle.sign("HMAC",key,data));
}
function candidatePort(value,fallback=443) {
  const raw=String(value||"").trim().replace(/#.*$/,"");
  const match=raw.match(/^(?:\d{1,3}\.){3}\d{1,3}:(\d{1,5})$/)||raw.match(/^\[[0-9a-f:]+\]:(\d{1,5})$/i);
  const port=Number(match?.[1]||fallback);
  return Number.isInteger(port)&&port>=1&&port<=65535?port:fallback;
}
function candidateIp(value) {
  const raw=String(value||"").trim().replace(/#.*$/,"");
  const ipv4Port=raw.match(/^((?:\d{1,3}\.){3}\d{1,3}):(\d{1,5})$/);
  if(ipv4Port) return validIp(ipv4Port[1]);
  const bracketed=raw.match(/^\[([0-9a-f:]+)\]:(\d{1,5})$/i);
  if(bracketed) return validIp(bracketed[1]);
  return validIp(raw);
}
function validIp(value) {
  const ip=String(value||"").trim().replace(/^\[|\]$/g,"");
  const parts=ip.split(".");
  if(parts.length===4 && parts.every(part=>/^\d{1,3}$/.test(part)&&Number(part)>=0&&Number(part)<=255)) return ip;
  if(ip.includes(":") && /^[0-9a-f:]+$/i.test(ip) && ip.length<=45 && ip.split(":").length>=3) return ip;
  return null;
}
const RADAR_PORTS = new Set([443,8443,2053,2083,2087,2096]);
const RADAR_POOL_CACHE = new Map();
export async function cleanIpCandidates(env, hostname = "") {
  const host=String(hostname||env.VLESS_HOST||"").trim().toLowerCase(),now=Math.floor(Date.now()/1000),verified=[];
  const cached=RADAR_POOL_CACHE.get(host);
  let radarPool=cached&&cached.expiresAt>Date.now()?cached.rows:null;
  if(!radarPool){
    radarPool=typeof env.BOT_STATE?.get==="function"?await env.BOT_STATE.get("ZERYNX_CLEAN_IP_POOL:"+host,"json").catch(()=>null):[];
    if(!Array.isArray(radarPool))radarPool=[];
    if(RADAR_POOL_CACHE.size>32)RADAR_POOL_CACHE.clear();
    RADAR_POOL_CACHE.set(host,{rows:radarPool,expiresAt:Date.now()+30000});
  }
  for(const row of Array.isArray(radarPool)?radarPool:[]){
    const ip=candidateIp(row?.ip),port=Number(row?.port),expiresAt=Number(row?.expiresAt);
    const attempts=Number(row?.attempts),successes=Number(row?.successes);
    if(!ip||row?.verified!==true||String(row?.targetHost||"").toLowerCase()!==host||
      !Number.isFinite(expiresAt)||expiresAt<=now||!RADAR_PORTS.has(port)||
      attempts!==3||!Number.isInteger(successes)||successes<2||successes>attempts)continue;
    verified.push({ip,port,isp:"Cloudflare Edge",city:"",country:"",latency:Number(row?.latencyMs||9999),
      score:Number(row?.score||0),verified:true,targetHost:host,expiresAt});
  }
  if(verified.length)return verified.sort((a,b)=>b.score-a.score||a.latency-b.latency).slice(0,64);
  const importedPool=typeof env.BOT_STATE?.get==="function"?await env.BOT_STATE.get("ZERYNX_CLEAN_IP_POOL").catch(()=>null):null;
  const raw=String(importedPool||env.CLEAN_IP_POOL||env.CLEAN_IPS||"").trim(),values=[];
  if(raw.startsWith("[")){
    try{for(const row of JSON.parse(raw)){
      if(row&&typeof row==="object"&&row.enabled===false)continue;
      const source=typeof row==="string"?row:row?.ip,ip=candidateIp(source),rawPort=Number(row?.port)||candidatePort(source),port=RADAR_PORTS.has(rawPort)?rawPort:443;
      if(ip)values.push({ip,port,isp:String(row?.isp||"").slice(0,40),city:String(row?.city||"").slice(0,40),
        country:String(row?.country||"").slice(0,40),latency:Number(row?.latencyMs||row?.latency||9999),verified:false});
    }}catch{}
  }else{
    for(const entry of raw.split(/[\s,;]+/)){
      const fields=entry.split("|"),ip=candidateIp(fields[0]),rawPort=candidatePort(fields[0]),port=RADAR_PORTS.has(rawPort)?rawPort:443,label=fields[1]||entry.split("#")[1]||"";
      if(ip)values.push({ip,port,isp:String(label).slice(0,40),city:String(fields[3]||"").slice(0,40),country:String(fields[4]||"").slice(0,40),latency:Number(fields[2]||9999),verified:false});
    }
  }
  return values.sort((a,b)=>a.latency-b.latency).slice(0,64);
}

export function getWorkerHostList(env, hostname) {
  const host=String(hostname||"").trim().toLowerCase();
  return [host,...String(env.VLESS_HOST_FALLBACKS||"").split(/[\s,;]+/).map(x=>x.trim().toLowerCase()).filter(x=>/^[a-z0-9.-]{1,253}$/.test(x)&&x!==host)];
}
export async function createWorkerVlessConfigs(env, hostname, expiresAt, count=5, options={}) {
  if(!secretOk(env)) throw new Error("VLESS_SECRET must be a random secret of at least 32 characters");
  const host=String(hostname||"").trim().toLowerCase();
  if(!/^[a-z0-9.-]{1,253}$/.test(host)) throw new Error("Invalid VLESS hostname");
  const hosts=getWorkerHostList(env,host);
  const configs=[];
  const credentialIds=[];
  const cleanIps=await cleanIpCandidates(env,host);
  for(let i=0;i<count;i++){
    const token=new Uint8Array(16);
    new DataView(token.buffer).setUint32(0,expiresAt,false);
    crypto.getRandomValues(token.subarray(4,8));
    token.set((await mac(env,token.subarray(0,8))).subarray(0,8),8);
    const configHost=hosts[i%hosts.length];
    const q=new URLSearchParams({encryption:"none",security:"tls",sni:configHost,type:"ws",host:configHost,path:PATH,fp:"chrome"});
    const candidate=cleanIps.length?cleanIps[i%cleanIps.length]:null;
    const verifiedRoute=Boolean(candidate?.verified===true&&candidate.targetHost===configHost&&Number(candidate.expiresAt)>Math.floor(Date.now()/1000));
    const legacyRoute=String(env.CLEAN_IP_POOL_WORKER_COMPATIBLE||"")==="1"&&Boolean(candidate)&&candidate.verified!==true;
    const useCleanIp=verifiedRoute||legacyRoute;
    const endpoint=useCleanIp?candidate.ip:configHost;
    const authority=endpoint.includes(":")?"["+endpoint+"]":endpoint;
    credentialIds.push(hex(token));
    const template=String(env.VPN_NODE_TEMPLATE||"ZERYNX-{INDEX}");
    const port=useCleanIp?(candidate?.port||443):443;
    const nodeName=template.replaceAll("{INDEX}",String(i+1)).replaceAll("{ISP}",candidate?.isp||"CF").replaceAll("{CITY}",candidate?.city||"").replaceAll("{COUNTRY}",candidate?.country||"").replaceAll("{IP}",endpoint).replaceAll("{PORT}",String(port)).replaceAll("{HOST}",configHost);
    configs.push("vless://"+uuid(token)+"@"+authority+":"+port+"?"+q.toString()+"#"+encodeURIComponent(nodeName));
  }
  if(options.ownerId && env.BOT_STATE?.put){
    const ttl=Number(expiresAt)>0?Math.max(60,Number(expiresAt)-Math.floor(Date.now()/1000)+300):0;
    const putOptions=ttl>0?{expirationTtl:ttl}:undefined;
    await env.BOT_STATE.put("ZERYNX_VLESS_USER_CREDENTIALS:"+String(options.ownerId),JSON.stringify(credentialIds),putOptions);
    await Promise.all(credentialIds.map(id=>env.BOT_STATE.put("ZERYNX_VLESS_CREDENTIAL:"+id,JSON.stringify({ownerId:String(options.ownerId),expiresAt:Number(expiresAt),enabled:true}),putOptions)));
  }
  return configs;
}
export async function revokeVlessCredentials(env, ownerId) {
  const state=env.BOT_STATE;
  if(!state?.get||!state?.put) return 0;
  const key="ZERYNX_VLESS_USER_CREDENTIALS:"+String(ownerId);
  const ids=await state.get(key,"json").catch(()=>null);
  if(!Array.isArray(ids)||!ids.length){await state.delete?.(key).catch(()=>{});return 0;}
  const revokedAt=Math.floor(Date.now()/1000);
  await Promise.all(ids.filter(id=>/^[0-9a-f]{32}$/i.test(id)).map(async id=>{
    const credentialKey="ZERYNX_VLESS_CREDENTIAL:"+id;
    const metadata=await state.get(credentialKey,"json").catch(()=>null);
    const ttl=Number(metadata?.expiresAt)>0?Math.max(60,Number(metadata.expiresAt)-revokedAt+86400):0;
    const options=ttl>0?{expirationTtl:ttl}:undefined;
    await state.put(credentialKey,JSON.stringify({enabled:false,revokedAt}),options);
  }));
  await state.delete?.(key).catch(()=>{});
  return ids.length;
}
async function authenticate(env,id) {
  const token=fromHex(id);
  if(!token||!secretOk(env)) return 0;
  if(env.BOT_STATE?.get){
    try {
      const credential=await env.BOT_STATE.get("ZERYNX_VLESS_CREDENTIAL:"+id,"json");
      if(credential?.enabled===false) return 0;
      if(credential?.ownerId && await env.BOT_STATE.get("ZERYNX_VPN_ACCESS:"+String(credential.ownerId))==="0") return 0;
    } catch { return 0; }
  }
  const expiry=new DataView(token.buffer,token.byteOffset,token.byteLength).getUint32(0,false);
  if(expiry!==0 && expiry<=Math.floor(Date.now()/1000)) return 0;
  const sig=await mac(env,token.subarray(0,8));
  let diff=0; for(let i=0;i<8;i++) diff|=sig[i]^token[i+8];
  return diff===0?(expiry===0?Number.MAX_SAFE_INTEGER:expiry):0;
}
function address(data,offset,type) {
  if(type===1){if(data.length<offset+4)return null;return{host:Array.from(data.subarray(offset,offset+4)).join("."),next:offset+4};}
  if(type===2){if(data.length<offset+1)return null;const n=data[offset];if(data.length<offset+1+n)return null;return{host:dec.decode(data.subarray(offset+1,offset+1+n)),next:offset+1+n};}
  if(type===3){if(data.length<offset+16)return null;const parts=[];for(let i=0;i<16;i+=2)parts.push(((data[offset+i]<<8)|data[offset+i+1]).toString(16));return{host:parts.join(":"),next:offset+16};}
  throw new Error("Unsupported VLESS address type");
}
function parse(data) {
  if(data.length<18)return null;
  const version=data[0],id=hex(data.subarray(1,17));
  let offset=18+data[17];
  if(data.length<offset+4)return null;
  const command=data[offset++]; if(command!==1)throw new Error("Only VLESS TCP is supported");
  const port=(data[offset]<<8)|data[offset+1];offset+=2;
  const type=data[offset++];const addr=address(data,offset,type);if(!addr)return null;
  return{version,id,host:addr.host,port,payload:data.slice(addr.next)};
}
async function tunnel(ws,env) {
  let buffer=new Uint8Array(0),writer=null,socket=null,expiresAt=0,ready=false,chain=Promise.resolve(),closed=false,stage="handshake",pendingBytes=0,handshakeTimer=null,idleTimer=null,credentialTimer=null;
  const close=(code=1000,reason="session ended")=>{
    if(closed)return;closed=true;
    if(handshakeTimer)clearTimeout(handshakeTimer);
    if(idleTimer)clearTimeout(idleTimer);
    if(credentialTimer)clearTimeout(credentialTimer);
    try{ws.close(code,reason.slice(0,120));}catch{}
    try{writer?.releaseLock();}catch{}
    // Socket.close() is asynchronous in Workers. Swallow its rejection explicitly;
    // a fire-and-forget rejected Promise can escape the request boundary and surface as 1101.
    try{void Promise.resolve(socket?.close()).catch(()=>{});}catch{}
  };
  const fail=error=>{
    console.warn("ZERYNX_VLESS_TUNNEL_ERROR",JSON.stringify({stage,error:String(error?.message||error).slice(0,180)}));
    close(1011,"upstream connection failed");
  };
  const touch=()=>{if(idleTimer)clearTimeout(idleTimer);idleTimer=setTimeout(()=>close(1000,"idle timeout"),300000);};
  const writeToSocket=data=>writer.write(data);
  const send=async data=>{
    if(closed||Number(data?.byteLength||0)>TUNNEL_BUFFER_LIMIT)return false;
    while(shouldPauseWebSocketSend(ws.bufferedAmount)){
      if(closed||ws.readyState!==1)return false;
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    if(closed||ws.readyState!==1)return false;
    ws.send(data);touch();return true;
  };
  handshakeTimer=setTimeout(()=>{if(!ready){stage="handshake_timeout";fail(new Error("VLESS handshake timeout"));}},10000);
  ws.addEventListener("message",event=>{
    touch();
    const queuedSize=Number(event.data?.byteLength||event.data?.size||0);
    pendingBytes+=queuedSize;
    if(pendingBytes>TUNNEL_BUFFER_LIMIT){fail(new Error("Inbound queue limit exceeded"));return;}
    chain=chain.then(async()=>{
      let chunk;
      if(event.data instanceof ArrayBuffer)chunk=new Uint8Array(event.data);
      else if(ArrayBuffer.isView(event.data))chunk=new Uint8Array(event.data.buffer,event.data.byteOffset,event.data.byteLength);
      else if(event.data instanceof Blob)chunk=new Uint8Array(await event.data.arrayBuffer());
      else throw new Error("Unsupported WebSocket frame");
      if(closed)return;
      if(!ready){
        buffer=concat(buffer,chunk);
        if(buffer.length>65536)throw new Error("VLESS handshake exceeds limit");
        const head=parse(buffer);if(!head)return;
        stage="authentication";
        expiresAt=await authenticate(env,head.id);
        if(!expiresAt||head.version!==0)throw new Error("Invalid or expired credential");
        if(!head.port||!head.host||head.host.length>253)throw new Error("Invalid destination");
        stage="tcp_connect";
        const { connect } = await import("cloudflare:sockets");
        socket=connect({hostname:head.host,port:head.port},{allowHalfOpen:true});
        void socket.closed.catch(error=>{if(!closed)fail(error);});
        let connectTimer;
        try{
          await Promise.race([
            socket.opened,
            new Promise((_,reject)=>{connectTimer=setTimeout(()=>reject(new Error("TCP connect timeout")),10000);})
          ]);
        }finally{clearTimeout(connectTimer);}
        if(closed)throw new Error("Client disconnected during TCP connect");
        writer=socket.writable.getWriter();ready=true;stage="tunnel";
        clearTimeout(handshakeTimer);handshakeTimer=null;touch();
        if(expiresAt < 2147483647) credentialTimer=setTimeout(()=>close(1000,"credential expired"),Math.max(0,(expiresAt-Math.floor(Date.now()/1000))*1000));
        if(!await send(new Uint8Array([head.version,0])))return;
        if(head.payload.length)await writeToSocket(head.payload);
        buffer=new Uint8Array(0);
        (async()=>{
          const reader=socket.readable.getReader();
          try{
            while(!closed&&Date.now()/1000<expiresAt){
              const part=await reader.read();
              if(part.done)break;
              if(part.value?.byteLength&&!await send(part.value))break;
            }
          }catch(error){
            if(!closed)fail(error);
          }finally{
            try{reader.releaseLock();}catch{}
            if(!closed)close(1000,"upstream closed");
          }
        })();
        return;
      }
      if(Date.now()/1000>=expiresAt)throw new Error("Credential expired");
      if(chunk.length)await writeToSocket(chunk);
    }).catch(fail).finally(()=>{pendingBytes=Math.max(0,pendingBytes-queuedSize);});
  });
  ws.addEventListener("close",()=>close(1000,"client closed"));
  ws.addEventListener("error",()=>{console.warn("ZERYNX_VLESS_WEBSOCKET_ERROR",JSON.stringify({stage}));close(1011,"websocket error");});
}
export async function handleVlessRequest(request,env) {
  if(new URL(request.url).pathname!==PATH)return null;
  const pressureRaw=await env.BOT_STATE?.get("SYSTEM_PRESSURE").catch(()=>null);
  try{const pressure=JSON.parse(pressureRaw||"null");if(pressure?.level==="critical"&&Number(pressure.until||0)>Math.floor(Date.now()/1000))return new Response("Worker emergency protection is active",{status:503,headers:{"retry-after":"60","cache-control":"no-store"}});}catch{}
  if(request.method!=="GET"||request.headers.get("upgrade")?.toLowerCase()!=="websocket")return new Response("WebSocket upgrade required",{status:426,headers:{upgrade:"websocket"}});
  if(!secretOk(env))return new Response("VLESS engine is not configured",{status:503});
  const pair=new WebSocketPair(),client=pair[0],server=pair[1];server.binaryType="arraybuffer";server.accept({allowHalfOpen:true});await tunnel(server,env);
  return new Response(null,{status:101,webSocket:client,headers:{"cache-control":"no-store"}});
}
function concat(a,b){const out=new Uint8Array(a.length+b.length);out.set(a);out.set(b,a.length);return out;}
