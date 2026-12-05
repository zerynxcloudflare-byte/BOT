const PATH="/trojan";
export const TUNNEL_BUFFER_LIMIT = 4 * 1024 * 1024;
export const WEBSOCKET_DRAIN_HIGH_WATER = 512 * 1024;
export function shouldPauseWebSocketSend(bufferedAmount) {
  return Math.max(0, Number(bufferedAmount) || 0) > WEBSOCKET_DRAIN_HIGH_WATER;
}

const enc=new TextEncoder();
const dec=new TextDecoder();
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
const K=[
0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
];
const rotr=(x,n)=>(x>>>n)|(x<<(32-n));
export function sha224(bytes) {
  const bitLength=bytes.length*8;
  const totalLength=Math.ceil((bytes.length+9)/64)*64;
  const padded=new Uint8Array(totalLength);
  padded.set(bytes);padded[bytes.length]=0x80;
  const view=new DataView(padded.buffer);
  view.setUint32(totalLength-8,Math.floor(bitLength/0x100000000));
  view.setUint32(totalLength-4,bitLength>>>0);
  const h=[0xc1059ed8,0x367cd507,0x3070dd17,0xf70e5939,0xffc00b31,0x68581511,0x64f98fa7,0xbefa4fa4];
  for(let offset=0;offset<totalLength;offset+=64){
    const w=new Uint32Array(64);
    for(let i=0;i<16;i++)w[i]=view.getUint32(offset+i*4);
    for(let i=16;i<64;i++){
      const a=w[i-15],b=w[i-2];
      const s0=rotr(a,7)^rotr(a,18)^(a>>>3);
      const s1=rotr(b,17)^rotr(b,19)^(b>>>10);
      w[i]=(w[i-16]+s0+w[i-7]+s1)>>>0;
    }
    let [a,b,c,d,e,f,g,hh]=h;
    for(let i=0;i<64;i++){
      const s1=rotr(e,6)^rotr(e,11)^rotr(e,25);
      const ch=(e&f)^(~e&g);
      const t1=(hh+s1+ch+K[i]+w[i])>>>0;
      const s0=rotr(a,2)^rotr(a,13)^rotr(a,22);
      const maj=(a&b)^(a&c)^(b&c);
      const t2=(s0+maj)>>>0;
      hh=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;
    }
    h[0]=(h[0]+a)>>>0;h[1]=(h[1]+b)>>>0;h[2]=(h[2]+c)>>>0;h[3]=(h[3]+d)>>>0;
    h[4]=(h[4]+e)>>>0;h[5]=(h[5]+f)>>>0;h[6]=(h[6]+g)>>>0;h[7]=(h[7]+hh)>>>0;
  }
  const out=new Uint8Array(28),result=new DataView(out.buffer);
  for(let i=0;i<7;i++)result.setUint32(i*4,h[i]);
  return out;
}
export function sha224Hex(value){return hex(sha224(enc.encode(String(value))));}
export async function createWorkerTrojanConfigs(env,hostname,expiresAt,count=3,options={}) {
  const host=String(hostname||"").trim().toLowerCase();
  if(!/^[a-z0-9.-]{1,253}$/.test(host))throw new Error("Invalid Trojan hostname");
  const {cleanIpCandidates,getWorkerHostList}=await import("./vless-engine.js");
  const cleanIps=await cleanIpCandidates(env,host);
  const hosts=getWorkerHostList(env,host);
  const configs=[],hashes=[];
  for(let i=0;i<count;i++){
    const password=hex(crypto.getRandomValues(new Uint8Array(24)));
    const credentialHash=sha224Hex(password);
    hashes.push(credentialHash);
    const configHost=hosts[i%hosts.length];
    const candidate=cleanIps.length?cleanIps[(i+3)%cleanIps.length]:null;
    const verifiedRoute=Boolean(candidate?.verified===true&&candidate.targetHost===configHost&&Number(candidate.expiresAt)>Math.floor(Date.now()/1000));
    const legacyRoute=String(env.CLEAN_IP_POOL_WORKER_COMPATIBLE||"")==="1"&&Boolean(candidate)&&candidate.verified!==true;
    const useCleanIp=verifiedRoute||legacyRoute;
    const endpoint=useCleanIp?candidate.ip:configHost;
    const authority=endpoint.includes(":")?"["+endpoint+"]":endpoint;
    const q=new URLSearchParams({security:"tls",sni:configHost,type:"ws",host:configHost,path:PATH,fp:"chrome"});
    const template=String(env.VPN_NODE_TEMPLATE||"ZERYNX-TROJAN-{INDEX}");
    const port=useCleanIp?(candidate?.port||443):443;
    const nodeName=template.replaceAll("{INDEX}",String(i+1)).replaceAll("{ISP}",candidate?.isp||"CF").replaceAll("{CITY}",candidate?.city||"").replaceAll("{COUNTRY}",candidate?.country||"").replaceAll("{IP}",endpoint).replaceAll("{PORT}",String(port)).replaceAll("{HOST}",configHost);
    configs.push("trojan://"+password+"@"+authority+":"+port+"?"+q.toString()+"#"+encodeURIComponent(nodeName));
  }
  if(options.ownerId&&env.BOT_STATE?.put){
    const ttl=Number(expiresAt)>0?Math.max(60,Number(expiresAt)-Math.floor(Date.now()/1000)+300):0;
    const putOptions=ttl>0?{expirationTtl:ttl}:undefined;
    await env.BOT_STATE.put("ZERYNX_TROJAN_USER_CREDENTIALS:"+String(options.ownerId),JSON.stringify(hashes),putOptions);
    await Promise.all(hashes.map(hash=>env.BOT_STATE.put("ZERYNX_TROJAN_CREDENTIAL:"+hash,JSON.stringify({ownerId:String(options.ownerId),expiresAt:Number(expiresAt),enabled:true}),putOptions)));
  }
  return configs;
}
export async function revokeTrojanCredentials(env,ownerId){
  const state=env.BOT_STATE;if(!state?.get||!state?.put)return 0;
  const key="ZERYNX_TROJAN_USER_CREDENTIALS:"+String(ownerId);
  const hashes=await state.get(key,"json").catch(()=>null);
  if(!Array.isArray(hashes)||!hashes.length){await state.delete?.(key).catch(()=>{});return 0;}
  const now=Math.floor(Date.now()/1000);
  await Promise.all(hashes.filter(hash=>/^[0-9a-f]{56}$/i.test(hash)).map(async hash=>{
    const credentialKey="ZERYNX_TROJAN_CREDENTIAL:"+hash;
    const metadata=await state.get(credentialKey,"json").catch(()=>null);
    const ttl=Number(metadata?.expiresAt)>0?Math.max(60,Number(metadata.expiresAt)-now+86400):0;
    await state.put(credentialKey,JSON.stringify({enabled:false,revokedAt:now}),ttl>0?{expirationTtl:ttl}:undefined);
  }));
  await state.delete?.(key).catch(()=>{});
  return hashes.length;
}
async function authenticate(env,hash){
  if(!/^[0-9a-f]{56}$/i.test(hash)||!env.BOT_STATE?.get)return null;
  const credential=await env.BOT_STATE.get("ZERYNX_TROJAN_CREDENTIAL:"+hash,"json").catch(()=>null);
  if(!credential||credential.enabled===false)return null;
  if(credential.ownerId && await env.BOT_STATE.get("ZERYNX_VPN_ACCESS:"+String(credential.ownerId)).catch(()=>null)==="0")return null;
  const expiry=Number(credential.expiresAt||0);
  if(expiry>0&&expiry<=Math.floor(Date.now()/1000))return null;
  return expiry===0?Number.MAX_SAFE_INTEGER:expiry;
}
function concat(a,b){const out=new Uint8Array(a.length+b.length);out.set(a);out.set(b,a.length);return out;}
function parseHandshake(data){
  if(data.length<60)return null;
  const hash=dec.decode(data.subarray(0,56));
  if(!/^[0-9a-f]{56}$/i.test(hash)||data[56]!==13||data[57]!==10)throw new Error("Invalid Trojan authentication header");
  if(data[58]!==1)throw new Error("Only Trojan TCP CONNECT is supported");
  let offset=60,host;
  const type=data[59];
  if(type===1){if(data.length<offset+4)return null;host=Array.from(data.subarray(offset,offset+4)).join(".");offset+=4;}
  else if(type===3){if(data.length<offset+1)return null;const length=data[offset++];if(data.length<offset+length)return null;host=dec.decode(data.subarray(offset,offset+length));offset+=length;}
  else if(type===4){if(data.length<offset+16)return null;const parts=[];for(let i=0;i<16;i+=2)parts.push(((data[offset+i]<<8)|data[offset+i+1]).toString(16));host=parts.join(":");offset+=16;}
  else throw new Error("Unsupported Trojan address type");
  if(data.length<offset+4)return null;
  const port=(data[offset]<<8)|data[offset+1];offset+=2;
  if(data[offset]!==13||data[offset+1]!==10)throw new Error("Invalid Trojan request terminator");
  offset+=2;
  if(!host||host.length>253||!port)throw new Error("Invalid Trojan destination");
  return {hash,host,port,payload:data.slice(offset)};
}
async function tunnel(ws,env){
  let buffer=new Uint8Array(0),writer=null,reader=null,socket=null,expiresAt=0,ready=false,chain=Promise.resolve(),closed=false,pendingBytes=0,handshakeTimer=null,idleTimer=null,credentialTimer=null;
  const close=(code=1000,reason="session ended")=>{
    if(closed)return;closed=true;
    if(handshakeTimer)clearTimeout(handshakeTimer);if(idleTimer)clearTimeout(idleTimer);if(credentialTimer)clearTimeout(credentialTimer);
    try{ws.close(code,reason.slice(0,120));}catch{}
    try{writer?.releaseLock();}catch{}try{reader?.releaseLock();}catch{}
    try{void Promise.resolve(socket?.close()).catch(()=>{});}catch{}
  };
  const fail=error=>{console.warn("ZERYNX_TROJAN_TUNNEL_ERROR",JSON.stringify({error:String(error?.message||error).slice(0,180)}));close(1011,"upstream connection failed");};
  const touch=()=>{if(idleTimer)clearTimeout(idleTimer);idleTimer=setTimeout(()=>close(1000,"idle timeout"),300000);};
  const send=async data=>{
    if(closed||Number(data?.byteLength||0)>TUNNEL_BUFFER_LIMIT)return false;
    while(shouldPauseWebSocketSend(ws.bufferedAmount)){
      if(closed||ws.readyState!==1)return false;
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    if(closed||ws.readyState!==1)return false;
    ws.send(data);touch();return true;
  };
  const write=data=>writer.write(data);
  const readLoop=async()=>{try{while(!closed){const result=await reader.read();if(result.done)break;if(result.value?.byteLength&&!await send(result.value))break;}close();}catch(error){fail(error);}};
  handshakeTimer=setTimeout(()=>{if(!ready)fail(new Error("Trojan handshake timeout"));},10000);
  ws.addEventListener("message",event=>{
    touch();
    pendingBytes+=Number(event.data?.byteLength||event.data?.size||0);
    if(pendingBytes>TUNNEL_BUFFER_LIMIT){fail(new Error("Inbound queue limit exceeded"));return;}
    chain=chain.then(async()=>{
      let chunk;
      if(event.data instanceof ArrayBuffer)chunk=new Uint8Array(event.data);
      else if(ArrayBuffer.isView(event.data))chunk=new Uint8Array(event.data.buffer,event.data.byteOffset,event.data.byteLength);
      else if(event.data instanceof Blob)chunk=new Uint8Array(await event.data.arrayBuffer());
      else throw new Error("Unsupported WebSocket frame");
      if(closed)return;
      if(!ready){
        buffer=concat(buffer,chunk);if(buffer.length>65536)throw new Error("Trojan handshake exceeds limit");
        const request=parseHandshake(buffer);if(!request)return;
        expiresAt=await authenticate(env,request.hash);
        if(!expiresAt)throw new Error("Invalid, revoked or expired Trojan credential");
        const {connect}=await import("cloudflare:sockets");
        socket=connect({hostname:request.host,port:request.port},{allowHalfOpen:true});
        void socket.closed.catch(error=>{if(!closed)fail(error);});
        let timer;try{await Promise.race([socket.opened,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error("TCP connect timeout")),10000);})]);}finally{if(timer)clearTimeout(timer);}
        if(closed)throw new Error("Client disconnected during TCP connect");
        writer=socket.writable.getWriter();reader=socket.readable.getReader();ready=true;clearTimeout(handshakeTimer);handshakeTimer=null;touch();
        if(expiresAt<2147483647)credentialTimer=setTimeout(()=>close(1000,"credential expired"),Math.max(0,(expiresAt-Math.floor(Date.now()/1000))*1000));
        if(request.payload.length)await write(request.payload);
        void readLoop();
      }else await write(chunk);
    }).catch(fail).finally(()=>{pendingBytes=Math.max(0,pendingBytes-Number(event.data?.byteLength||event.data?.size||0));});
  });
  ws.addEventListener("close",()=>close());ws.addEventListener("error",()=>close(1011,"websocket error"));
  touch();
}
export async function handleTrojanRequest(request,env){
  const url=new URL(request.url);
  if(url.pathname!=="/trojan")return null;
  const pressureRaw=await env.BOT_STATE?.get("SYSTEM_PRESSURE").catch(()=>null);
  try{const pressure=JSON.parse(pressureRaw||"null");if(pressure?.level==="critical"&&Number(pressure.until||0)>Math.floor(Date.now()/1000))return new Response("Worker emergency protection is active",{status:503,headers:{"retry-after":"60","cache-control":"no-store"}});}catch{}
  if(request.method!=="GET")return new Response("Method Not Allowed",{status:405,headers:{allow:"GET"}});
  if(request.headers.get("Upgrade")?.toLowerCase()!=="websocket")return new Response("WebSocket upgrade required",{status:426,headers:{upgrade:"websocket"}});
  const pair=new WebSocketPair(),client=pair[0],server=pair[1];server.binaryType="arraybuffer";server.accept({allowHalfOpen:true});void tunnel(server,env);
  return new Response(null,{status:101,webSocket:client});
}
