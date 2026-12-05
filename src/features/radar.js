const EXPECTED_REPOSITORY = "zerynxcloudflare-byte/BOT";
const EXPECTED_WORKFLOW = EXPECTED_REPOSITORY + "/.github/workflows/route-radar.yml@refs/heads/main";
const OIDC_ISSUER = "https://token.actions.githubusercontent.com", OIDC_AUDIENCE = "zerynx-route-radar";
const POOL_TTL=4*60*60,MAX_BODY_BYTES=32768,MAX_POOL=64;
const PORTS=new Set([443,8443,2053,2083,2087,2096]);
const CLOUDFLARE_CIDRS=[
"173.245.48.0/20","103.21.244.0/22","103.22.200.0/22","103.31.4.0/22","141.101.64.0/18",
"108.162.192.0/18","190.93.240.0/20","188.114.96.0/20","197.234.240.0/22","198.41.128.0/17",
"162.158.0.0/15","104.16.0.0/13","104.24.0.0/14","172.64.0.0/13","131.0.72.0/22"
].map(value=>{
 const [base,bits]=value.split("/"),o=base.split(".").map(Number);
 const n=(((o[0]*256+o[1])*256+o[2])*256+o[3])>>>0,m=bits==="0"?0:(0xffffffff<<(32-Number(bits)))>>>0;
 return {number:n&m,mask:m};
});
let jwksCache=null,jwksExpires=0,jwksInFlight=null;
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
function ipv4Number(value){
 const p=String(value||"").split(".");
 if(p.length!==4||p.some(x=>!/^(0|[1-9]\d{0,2})$/.test(x)||Number(x)>255))return null;
 return (((Number(p[0])*256+Number(p[1]))*256+Number(p[2]))*256+Number(p[3]))>>>0;
}
export function isCloudflareIPv4(value){const n=ipv4Number(value);return n!==null&&CLOUDFLARE_CIDRS.some(r=>(n&r.mask)===r.number);}
function decode64(value){const s=String(value||"").replace(/-/g,"+").replace(/_/g,"/");const b=atob(s+"=".repeat((4-s.length%4)%4));return Uint8Array.from(b,c=>c.charCodeAt(0));}
function decodeJson(value){return JSON.parse(new TextDecoder().decode(decode64(value)));}
async function getJwk(kid){
 if(!jwksCache||Date.now()>jwksExpires){
  if(!jwksInFlight)jwksInFlight=(async()=>{
   const r=await fetch(OIDC_ISSUER+"/.well-known/jwks",{headers:{accept:"application/json"},signal:AbortSignal.timeout(3500)});
   if(!r.ok)throw new Error("github_jwks_unavailable");
   const d=await r.json();if(!Array.isArray(d.keys))throw new Error("github_jwks_invalid");
   jwksCache=d.keys;jwksExpires=Date.now()+600000;
  })().finally(()=>{jwksInFlight=null;});
  await jwksInFlight;
 }
 const key=jwksCache.find(x=>x.kid===kid&&x.kty==="RSA");if(!key)throw new Error("github_signing_key_unknown");return key;
}
async function verifyGitHubOidc(token){
 const p=String(token||"").split(".");if(p.length!==3)throw new Error("invalid_oidc_token");
 const h=decodeJson(p[0]),c=decodeJson(p[1]);if(h.alg!=="RS256"||!h.kid)throw new Error("invalid_oidc_header");
 const jwk=await getJwk(h.kid),key=await crypto.subtle.importKey("jwk",jwk,{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["verify"]);
 if(!await crypto.subtle.verify("RSASSA-PKCS1-v1_5",key,decode64(p[2]),new TextEncoder().encode(p[0]+"."+p[1])))throw new Error("invalid_oidc_signature");
 const now=Math.floor(Date.now()/1000),aud=Array.isArray(c.aud)?c.aud:[c.aud];
 if(c.iss!==OIDC_ISSUER||!aud.includes(OIDC_AUDIENCE)||Number(c.exp)<=now||Number(c.iat)>now+60||(c.nbf&&Number(c.nbf)>now+30))throw new Error("invalid_oidc_claims");
 if(c.repository!==EXPECTED_REPOSITORY||c.ref!=="refs/heads/main"||c.sub!=="repo:"+EXPECTED_REPOSITORY+":ref:refs/heads/main"||
  c.workflow_ref!==EXPECTED_WORKFLOW||!c.jti)throw new Error("oidc_workflow_not_allowed");
 return c;
}
async function readJsonBounded(req){
 if(Number(req.headers.get("content-length")||0)>MAX_BODY_BYTES)return {ok:false,status:413,error:"payload_too_large"};
 const reader=req.body?.getReader();
 if(!reader){const text=await req.text();if(new TextEncoder().encode(text).length>MAX_BODY_BYTES)return {ok:false,status:413,error:"payload_too_large"};try{return {ok:true,value:JSON.parse(text)}}catch{return {ok:false,status:400,error:"invalid_json"}}}
 const chunks=[];let total=0;
 try{while(true){const x=await reader.read();if(x.done)break;total+=x.value.byteLength;if(total>MAX_BODY_BYTES){await reader.cancel();return {ok:false,status:413,error:"payload_too_large"}}chunks.push(x.value)}}catch{return {ok:false,status:400,error:"body_read_failed"}}
 const bytes=new Uint8Array(total);let offset=0;for(const x of chunks){bytes.set(x,offset);offset+=x.byteLength;}
 try{return {ok:true,value:JSON.parse(new TextDecoder().decode(bytes))}}catch{return {ok:false,status:400,error:"invalid_json"}}
}
export function normalizeRadarPool(input,targetHost,now=Math.floor(Date.now()/1000)){
 if(!Array.isArray(input))return [];
 const host=String(targetHost||"").trim().toLowerCase(),seen=new Set(),rows=[];
 for(const x of input.slice(0,MAX_POOL*2)){
  const ip=String(x?.ip||"").trim(),port=Number(x?.port),latency=Number(x?.latency_ms),successes=Number(x?.successes),attempts=Number(x?.attempts),key=ip+":"+port;
  if(!isCloudflareIPv4(ip)||!PORTS.has(port)||seen.has(key)||x?.healthy!==true||!Number.isFinite(latency)||latency<1||latency>8000||attempts!==3||!Number.isInteger(successes)||successes<2||successes>attempts)continue;
  seen.add(key);const stability=successes/attempts,score=Math.round((stability*700+Math.max(0,300-latency*.1)+(port===443?5:0))*100)/100;
  rows.push({ip,port,verified:true,targetHost:host,latencyMs:Math.round(latency),successes,attempts,stabilityPct:Math.round(stability*100),score,checkedAt:now,expiresAt:now+POOL_TTL,source:"github-actions"});
 }
 return rows.sort((a,b)=>b.score-a.score||a.latencyMs-b.latencyMs).slice(0,MAX_POOL);
}
export async function handleRadarRequest(request,env,url=new URL(request.url)){
 if(url.pathname!=="/api/radar/ingest"&&url.pathname!=="/api/radar/status")return null;
 const host=String(env?.VLESS_HOST||"").trim().toLowerCase();
 if(!host||url.hostname.toLowerCase()!==host)return json({ok:false,error:"radar_host_mismatch"},404);
 if(url.pathname==="/api/radar/status"){
  if(request.method!=="GET")return json({ok:false,error:"method_not_allowed"},405);
  if(!env?.BOT_STATE?.get)return json({ok:false,error:"kv_unavailable"},503);
  const [pool,meta]=await Promise.all([env.BOT_STATE.get("ZERYNX_CLEAN_IP_POOL:"+host,"json").catch(()=>null),env.BOT_STATE.get("ZERYNX_RADAR_META:"+host,"json").catch(()=>null)]);
  const rows=Array.isArray(pool)?pool.filter(x=>x?.verified===true&&x.targetHost===host&&Number(x.expiresAt)>Math.floor(Date.now()/1000)):[];
  return json({ok:true,host,healthy:rows.length,best_latency_ms:rows.length?Math.min(...rows.map(x=>Number(x.latencyMs)||99999)):null,updated_at:meta?.updatedAt||null,scanned:meta?.scanned||0});
 }
 if(request.method!=="POST")return json({ok:false,error:"method_not_allowed"},405);
 if(!env?.BOT_STATE?.get||!env?.BOT_STATE?.put)return json({ok:false,error:"kv_unavailable"},503);
 const parsed=await readJsonBounded(request);if(!parsed.ok)return json({ok:false,error:parsed.error},parsed.status);
 const body=parsed.value;
 if(!body||typeof body!=="object"||Array.isArray(body)||String(body.target_host||"").toLowerCase()!==host||!Array.isArray(body.candidates)||body.candidates.length>MAX_POOL)
  return json({ok:false,error:"invalid_radar_payload"},400);
 let claims;
 try{claims=await verifyGitHubOidc(String(request.headers.get("authorization")||"").replace(/^Bearer\s+/i,"").trim())}
 catch(error){console.warn("ZERYNX_RADAR_AUTH_REJECTED",String(error?.message||error).slice(0,120));return json({ok:false,error:"radar_unauthorized"},401)}
 const runId=Number(body.run_id),attempt=Number(body.run_attempt||1);
 if(!Number.isSafeInteger(runId)||runId<1||!Number.isInteger(attempt)||attempt<1||attempt>10)return json({ok:false,error:"invalid_run_metadata"},400);
 const now=Math.floor(Date.now()/1000),rows=normalizeRadarPool(body.candidates,host,now);
 if(!rows.length)return json({ok:false,error:"no_healthy_routes"},422);
 const nonceKey="ZERYNX_RADAR_JTI:"+String(claims.jti);
 if(await env.BOT_STATE.get(nonceKey).catch(()=>null))return json({ok:false,error:"radar_token_replayed"},409);
 await env.BOT_STATE.put(nonceKey,"1",{expirationTtl:600});
 const lastKey="ZERYNX_RADAR_LAST_RUN:"+host,previous=await env.BOT_STATE.get(lastKey,"json").catch(()=>null);
 if(previous&&(runId<Number(previous.runId)||(runId===Number(previous.runId)&&attempt<=Number(previous.attempt))))return json({ok:false,error:"stale_radar_run"},409);
 const median=[...rows].map(x=>x.latencyMs).sort((a,b)=>a-b)[Math.floor(rows.length/2)];
 const meta={targetHost:host,updatedAt:now,runId,attempt,scanned:Math.max(rows.length,Math.min(10000,Number(body.scanned)||rows.length)),healthy:rows.length,bestLatencyMs:rows[0].latencyMs,medianLatencyMs:median,expiresAt:now+POOL_TTL};
 await env.BOT_STATE.put("ZERYNX_CLEAN_IP_POOL:"+host,JSON.stringify(rows),{expirationTtl:POOL_TTL});
 await env.BOT_STATE.put("ZERYNX_RADAR_META:"+host,JSON.stringify(meta),{expirationTtl:30*86400});
 await env.BOT_STATE.put(lastKey,JSON.stringify({runId,attempt}),{expirationTtl:30*86400});
 console.log("ZERYNX_RADAR_INGEST",JSON.stringify({host,scanned:meta.scanned,healthy:rows.length,best_latency_ms:meta.bestLatencyMs}));
 return json({ok:true,host,scanned:meta.scanned,healthy:rows.length,best_latency_ms:meta.bestLatencyMs,expires_in:POOL_TTL});
}
