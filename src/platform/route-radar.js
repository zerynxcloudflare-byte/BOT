const ISSUER="https://token.actions.githubusercontent.com";
const JWKS_URL=ISSUER+"/.well-known/jwks";
const POOL_KEY="ZERYNX_CLEAN_IP_POOL";
const META_KEY="ZERYNX_ROUTE_RADAR_META";
const NONCE_PREFIX="ZERYNX_ROUTE_RADAR_NONCE:";
const POOL_TTL=4*60*60;
const MAX_BODY=24000;
const MAX_POOL=64;
let jwksCache={keys:[],expires:0};

function decodePart(part){
 const normalized=String(part||"").replace(/-/g,"+").replace(/_/g,"/");
 const binary=atob(normalized+"=".repeat((4-normalized.length%4)%4));
 const bytes=Uint8Array.from(binary,char=>char.charCodeAt(0));
 return JSON.parse(new TextDecoder().decode(bytes));
}
function safeEqual(a,b){
 if(typeof a!=="string"||typeof b!=="string"||a.length!==b.length)return false;
 let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);
 return diff===0;
}
async function signingKeys(){
 if(jwksCache.expires>Date.now()&&jwksCache.keys.length)return jwksCache.keys;
 const response=await fetch(JWKS_URL,{signal:AbortSignal.timeout(3500)});
 if(!response.ok)throw new Error("github_oidc_keys_unavailable");
 const payload=await response.json();
 if(!Array.isArray(payload.keys))throw new Error("github_oidc_keys_invalid");
 jwksCache={keys:payload.keys,expires:Date.now()+10*60*1000};
 return jwksCache.keys;
}
async function verifyOidc(token,expected){
 const raw=String(token||"");if(raw.length>8192)throw new Error("oidc_token_too_large");
 const parts=raw.split(".");if(parts.length!==3||parts.some(x=>!x))throw new Error("oidc_token_malformed");
 const header=decodePart(parts[0]),claims=decodePart(parts[1]),now=Math.floor(Date.now()/1000);
 const aud=Array.isArray(claims.aud)?claims.aud:[claims.aud];
 const expectedWorkflow=expected.repo+"/.github/workflows/route-radar.yml@refs/heads/main";
 const exp=Number(claims.exp),iat=Number(claims.iat),nbf=claims.nbf===undefined?iat:Number(claims.nbf);
 if(header.alg!=="RS256"||header.typ!=="JWT"||!header.kid||
    claims.iss!==ISSUER||!aud.includes(expected.audience)||
    claims.repository!==expected.repo||claims.ref!=="refs/heads/main"||
    claims.sub!=="repo:"+expected.repo+":ref:refs/heads/main"||
    claims.workflow_ref!==expectedWorkflow||!claims.jti||
    !Number.isFinite(exp)||!Number.isFinite(iat)||!Number.isFinite(nbf)||
    exp<=now||exp<=iat||exp-iat>600||iat>now+60||now-iat>600||nbf>now+60){
   throw new Error("oidc_claims_rejected");
 }
 let jwk=(await signingKeys()).find(key=>key.kid===header.kid&&key.kty==="RSA");
 if(!jwk){jwksCache.expires=0;throw new Error("oidc_signing_key_missing");}
 const key=await crypto.subtle.importKey("jwk",jwk,{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["verify"]);
 const signature=parts[2].replace(/-/g,"+").replace(/_/g,"/");
 const sig=Uint8Array.from(atob(signature+"=".repeat((4-signature.length%4)%4)),c=>c.charCodeAt(0));
 if(!await crypto.subtle.verify("RSASSA-PKCS1-v1_5",key,sig,new TextEncoder().encode(parts[0]+"."+parts[1])))throw new Error("oidc_signature_invalid");
 return claims;
}
async function readJsonBounded(request){
 if((request.headers.get("content-type")||"").split(";",1)[0].trim().toLowerCase()!=="application/json")return {error:"json_content_type_required",status:415};
 const length=request.headers.get("content-length");
 if(length!==null&&(!/^\d+$/.test(length)||Number(length)>MAX_BODY))return {error:"payload_too_large",status:413};
 if(!request.body)return {error:"empty_body",status:400};
 const reader=request.body.getReader(),chunks=[];let total=0;
 try{
  while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>MAX_BODY){await reader.cancel();return {error:"payload_too_large",status:413};}chunks.push(value);}
 }catch{return {error:"body_read_failed",status:400};}
 const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 try{return {value:JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes))};}
 catch{return {error:"invalid_json",status:400};}
}
const CF_RANGES=[
 ["173.245.48.0",20],["103.21.244.0",22],["103.22.200.0",22],["103.31.4.0",22],
 ["141.101.64.0",18],["108.162.192.0",18],["190.93.240.0",20],["188.114.96.0",20],
 ["197.234.240.0",22],["198.41.128.0",17],["162.158.0.0",15],["104.16.0.0",13],
 ["104.24.0.0",14],["172.64.0.0",13],["131.0.72.0",22]
];
function ipNumber(ip){
 const p=String(ip||"").split(".");
 if(p.length!==4||p.some(x=>!/^\d{1,3}$/.test(x)||Number(x)>255))return null;
 return p.reduce((n,x)=>n*256+Number(x),0);
}
export function isCloudflareIPv4(ip){
 const value=ipNumber(ip);if(value===null)return false;
 return CF_RANGES.some(([base,bits])=>{
  const start=ipNumber(base);const mask=(0xffffffff<<(32-bits))>>>0;
  return (value&mask)===(start&mask);
 });
}
export function normalizeRadarCandidates(rows,now){
 if(!Array.isArray(rows))return [];
 const seen=new Set(),out=[];
 const allowedPorts=new Set([443,8443,2053,2083,2087,2096]);
 for(const row of rows.slice(0,MAX_POOL)){
  const ip=String(row?.ip||"").trim(),port=Number(row?.port||443);
  const latency=Number(row?.latency_ms),successes=Number(row?.successes??row?.probe_count??0);
  const attempts=Number(row?.attempts??row?.probe_count??3);
  const success=attempts>0?successes/attempts:Number(row?.success_rate??0);
  if(!isCloudflareIPv4(ip)||!allowedPorts.has(port)||seen.has(ip+":"+port)||
     row?.healthy!==true||!Number.isFinite(latency)||latency<1||latency>8000||
     !Number.isInteger(attempts)||attempts!==3||!Number.isInteger(successes)||successes<2||successes>3||
     !Number.isFinite(success)||success<2/3||success>1)continue;
  const supplied=Number(row?.score);
  const score=Number.isFinite(supplied)?Math.max(0,Math.min(1000,Math.round(supplied))):
   Math.max(0,Math.min(1000,Math.round(1000-latency*.65+(success-2/3)*180)));
  seen.add(ip+":"+port);
  out.push({ip,port,latencyMs:Math.round(latency),latency:Math.round(latency),
   score,successRate:success,checkedAt:now,source:"github-actions-radar",healthy:true});
 }
 return out.sort((a,b)=>b.score-a.score||a.latencyMs-b.latencyMs).slice(0,MAX_POOL);
}

function json(data,status=200){
 return new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff"}});
}
export async function handleRadarRequest(request,env,expected){
 const url=new URL(request.url);
 if(url.pathname==="/api/radar/status"&&request.method==="GET"){
  if(!env?.BOT_STATE?.get)return json({ok:false,error:"state_binding_missing"},503);
  const [pool,meta]=await Promise.all([
   env.BOT_STATE.get(POOL_KEY,"json").catch(()=>null),
   env.BOT_STATE.get(META_KEY,"json").catch(()=>null)
  ]);
  const rows=Array.isArray(pool)?pool:[];
  return json({ok:true,healthy:rows.length,best_latency_ms:rows[0]?.latencyMs??null,last_scan:meta?.completedAt??null,expires_in:meta?.expiresIn??0});
 }
 if(url.pathname!=="/api/radar/ingest")return null;
 if(request.method!=="POST")return json({ok:false,error:"method_not_allowed"},405);
 if(!env?.BOT_STATE?.get||!env?.BOT_STATE?.put)return json({ok:false,error:"state_binding_missing"},503);
 const parsed=await readJsonBounded(request);
 if(parsed.error)return json({ok:false,error:parsed.error},parsed.status);
 const body=parsed.value;
 if(!body||typeof body!=="object"||Array.isArray(body)||!Array.isArray(body.candidates)||body.candidates.length>MAX_POOL)
  return json({ok:false,error:"invalid_radar_payload"},400);
 let claims;
 try{claims=await verifyOidc((request.headers.get("authorization")||"").replace(/^Bearer\s+/i,""),expected);}
 catch(error){return json({ok:false,error:"radar_unauthorized",reason:String(error?.message||error).slice(0,100)},401);}
 const nonce=String(claims.jti||"");
 if(!nonce||nonce.length>200)return json({ok:false,error:"invalid_radar_token"},401);
 const nonceKey=NONCE_PREFIX+nonce;
 if(await env.BOT_STATE.get(nonceKey).catch(()=>null))return json({ok:false,error:"radar_token_replayed"},409);
 await env.BOT_STATE.put(nonceKey,"1",{expirationTtl:600});
 const now=Math.floor(Date.now()/1000),rows=normalizeRadarCandidates(body.candidates,now);
 if(!rows.length)return json({ok:false,error:"no_verified_routes"},422);
 const meta={completedAt:now,startedAt:Math.max(now-900,Math.min(now,Number(body.started_at)||now)),
  scanned:Math.max(0,Math.min(2000,Number(body.scanned)||0)),
  tcpReachable:Math.max(0,Math.min(2000,Number(body.tcp_reachable)||0)),
  healthy:rows.length,expiresIn:POOL_TTL,source:"github-actions-radar"};
 await Promise.all([
  env.BOT_STATE.put(POOL_KEY,JSON.stringify(rows),{expirationTtl:POOL_TTL}),
  env.BOT_STATE.put(META_KEY,JSON.stringify(meta),{expirationTtl:POOL_TTL})
 ]);
 return json({ok:true,scanned:meta.scanned,tcp_reachable:meta.tcpReachable,healthy:rows.length,best_latency_ms:rows[0].latencyMs,expires_in:POOL_TTL});
}
