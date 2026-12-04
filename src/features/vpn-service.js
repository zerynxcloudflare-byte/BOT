import { retryTransient } from "../platform/retry.js";

const CONFIG_COUNT = 6;
const REQUIRED_PROTOCOL_COUNTS = Object.freeze({ vless: 2, vmess: 1, ss: 2, trojan: 1 });
const SERVICE_DAYS = 2;
const SERVICE_QUOTA_GB = 0; // ZERYNX VPN panel treats zero total and daily quota as unlimited.
const REQUEST_TIMEOUT_MS = 10000;
const PANEL_TOKEN_KEY = "VPN_PANEL_BEARER";

function panelOrigin(value) {
  const url = new URL(String(value || ""));
  if (!["https:", "http:"].includes(url.protocol)) throw new Error("PANEL_API_URL must use HTTP(S)");
  return url.origin;
}
function decodeBase64Json(value) {
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
    return JSON.parse(atob(padded));
  } catch {
    return null;
  }
}
function validConfigUri(line) {
  const scheme = line.slice(0, line.indexOf("://")).toLowerCase();
  const payload = line.slice(line.indexOf("://") + 3);
  if (!payload || /[\s\u0000-\u001f]/.test(payload)) return false;
  if (scheme === "vmess") {
    const config = decodeBase64Json(payload.split("#", 1)[0]);
    return Boolean(config && typeof (config.add || config.server) === "string" &&
      (config.add || config.server).length <= 253 &&
      Number(config.port) > 0 && Number(config.port) <= 65535 &&
      typeof config.id === "string" && config.id.length >= 16);
  }
  if (scheme === "ss") {
    // Support both SIP002 (method:password@host:port) and legacy base64 payloads.
    if (payload.includes("@")) {
      try {
        const parsed = new URL("ss://" + payload);
        let credentialsValid = Boolean(parsed.username && parsed.password);
        if (!credentialsValid && parsed.username) {
          try {
            const encoded = parsed.username.replace(/-/g, "+").replace(/_/g, "/");
            const padded = encoded + "=".repeat((4 - encoded.length % 4) % 4);
            credentialsValid = atob(padded).includes(":");
          } catch { credentialsValid = false; }
        }
        return Boolean(parsed.hostname && Number(parsed.port) > 0 &&
          Number(parsed.port) <= 65535 && credentialsValid);
      } catch { return false; }
    }
    try {
      const decoded = atob(payload.split("#", 1)[0].split("?", 1)[0].replace(/-/g, "+").replace(/_/g, "/"));
      return decoded.includes(":") && decoded.length >= 8;
    } catch { return false; }
  }
  if (scheme === "vless" || scheme === "trojan") {
    try {
      const parsed = new URL(line);
      return Boolean(parsed.hostname && Number(parsed.port) > 0 &&
        Number(parsed.port) <= 65535 && parsed.username &&
        (scheme !== "trojan" || parsed.password || parsed.username));
    } catch { return false; }
  }
  return false;
}
function validateConfigs(text, options = {}) {
  const rows = String(text || "").split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  const supported = new Set(["vless", "vmess", "ss", "trojan"]);
  const schemes = rows.map(row => row.slice(0, row.indexOf("://")).toLowerCase());
  const counts = schemes.reduce((result, scheme) => {
    result[scheme] = (result[scheme] || 0) + 1;
    return result;
  }, {});
  const expectedProtocolCounts=Object.fromEntries(Object.entries(options.protocolCounts||REQUIRED_PROTOCOL_COUNTS).map(([scheme,count])=>[scheme==="shadowsocks"?"ss":scheme,count]));
  const exactMix = Object.entries(expectedProtocolCounts).every(([scheme, count]) => counts[scheme] === count);
  const nativeVlessOnly = options.allowNativeVless === true && rows.length === CONFIG_COUNT && schemes.every(scheme => scheme === "vless");
  const expectedCount=Number.isInteger(options.expectedCount)?options.expectedCount:CONFIG_COUNT;
  const nativeWorkerMix = options.allowNativeWorkerMix === true && rows.length === expectedCount && counts.vless === counts.trojan && counts.vless+counts.trojan===expectedCount;
  const nativeWorkerSingle = options.allowNativeWorkerSingle === true && rows.length === expectedCount && (schemes.every(scheme=>scheme==="vless")||schemes.every(scheme=>scheme==="trojan"));
  const invalidIndexes = rows.map((row, index) => validConfigUri(row) ? -1 : index + 1).filter(index => index > 0);
  if (rows.length !== expectedCount || schemes.some(scheme => !supported.has(scheme)) ||
      (!exactMix && !nativeVlessOnly && !nativeWorkerMix && !nativeWorkerSingle) || invalidIndexes.length || new Set(rows).size !== rows.length) {
    throw new Error("VPN config validation failed: count=" + rows.length + ", mix=" + JSON.stringify(counts) +
      ", invalid_rows=" + invalidIndexes.join(",") + ", duplicates=" + (new Set(rows).size !== rows.length));
  }
  return rows;
}
let panelLoginInFlight = null;
async function panelLogin(env) {
  if (panelLoginInFlight) return panelLoginInFlight;
  panelLoginInFlight = (async () => {
    const cached = await env.BOT_STATE?.get(PANEL_TOKEN_KEY).catch(() => null);
    if (cached) return String(cached);
    if (!env.PANEL_API_URL || !env.PANEL_ADMIN_USERNAME || !env.PANEL_ADMIN_PASSWORD) {
      throw new Error("VPN backend credentials are not configured");
    }
    const response = await retryTransient(()=>fetch(panelOrigin(env.PANEL_API_URL) + "/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: env.PANEL_ADMIN_USERNAME, password: env.PANEL_ADMIN_PASSWORD }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    }),{attempts:2,baseDelay:300});
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.token || data?.must_change) throw new Error("VPN backend authentication failed; change the panel default credentials first");
    await env.BOT_STATE?.put(PANEL_TOKEN_KEY, data.token, { expirationTtl: 6 * 86400 }).catch(() => {});
    return data.token;
  })();
  try { return await panelLoginInFlight; }
  finally { panelLoginInFlight = null; }
}
async function panelRequest(env, token, path, method = "GET", body) {
  const sendRequest = bearer => {
    const request=()=>fetch(panelOrigin(env.PANEL_API_URL) + path, {
      method,
      headers: {
        authorization: "Bearer " + bearer,
        ...(body ? { "content-type": "application/json" } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    return ["GET","PATCH","DELETE"].includes(method)?retryTransient(request,{attempts:2,baseDelay:250}):request();
  };
  let response = await sendRequest(token);
  if (response.status === 401) {
    await env.BOT_STATE?.delete(PANEL_TOKEN_KEY).catch(() => {});
    const refreshed = await panelLogin(env);
    response = await sendRequest(refreshed);
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error("VPN backend request failed (" + response.status + ")");
  return payload;
}
export async function getActiveService(DB, telegramId) {
  const id=String(telegramId);
  const now=Math.floor(Date.now()/1000);
  const registered=await DB.prepare("SELECT telegram_id,panel_user_id,expires_at,status,request_key FROM zerynx_vpn_services WHERE telegram_id=?")
    .bind(id).first();

  // A genuinely live registry service remains authoritative.
  if(registered?.status==="active" &&
    (Number(registered.expires_at)===0 || Number(registered.expires_at)>now)) return registered;

  // A delivered manual config is also a service. Read its own delivery timestamp
  // and validity window instead of trusting a possibly stale registry row.
  const manual=await DB.prepare(
    "SELECT d.telegram_id,NULL AS panel_user_id,"+
    "CAST(strftime('%s',d.created_at) AS INTEGER)+COALESCE(c.validity_hours,48)*3600 AS expires_at,"+
    "d.request_key,d.created_at FROM zerynx_config_deliveries d "+
    "LEFT JOIN zerynx_config c ON c.id=1 "+
    "WHERE d.telegram_id=? AND d.status='delivered' ORDER BY d.id DESC LIMIT 1"
  ).bind(id).first();

  if(manual) {
    const manualExpiry=Number(manual.expires_at)||0;
    const manualIsLive=manualExpiry>now;
    const sameRequest=registered && String(registered.request_key||"")===String(manual.request_key||"");

    // If Telegram delivery succeeded but the registry activation write did not,
    // the delivery ledger is the source of truth for that same request. Recover
    // it as active; once expired, release the stuck provisioning claim.
    if(sameRequest && ["provisioning","reconcile"].includes(registered.status)) {
      if(manualIsLive) return {...manual,status:"active"};
      await DB.prepare(
        "UPDATE zerynx_vpn_services SET status='failed',expires_at=0,updated_at=? "+
        "WHERE telegram_id=? AND request_key=? AND status IN ('provisioning','reconcile')"
      ).bind(now,id,String(manual.request_key)).run();
      return {...manual,status:"expired"};
    }

    if(manualIsLive) return {...manual,status:"active"};
    if(!registered) return {...manual,status:"expired"};
  }

  // Preserve in-flight requests only when no successful manual delivery proves
  // that the same request has already completed.
  return registered || (manual ? {...manual,status:"expired"} : null);
}

export async function disableVpnService(env, telegramId) {
  const row = await getActiveService(env.DB, telegramId);
  if (!row) return false;
  if (!row.panel_user_id) {
    if(String(row.request_key||"").startsWith("config:")) {
      await env.DB.prepare("UPDATE zerynx_config_deliveries SET status='failed' WHERE request_key=? AND status='delivered'")
        .bind(String(row.request_key)).run();
    }
    await env.DB.prepare("UPDATE zerynx_vpn_services SET status='failed',expires_at=0,updated_at=? WHERE telegram_id=? AND status='active'").bind(Math.floor(Date.now()/1000),String(telegramId)).run();
    const { revokeVlessCredentials } = await import("./vless-engine.js");
    const { revokeTrojanCredentials } = await import("./trojan-engine.js");
    await revokeVlessCredentials(env,telegramId);
    await revokeTrojanCredentials(env,telegramId);
    await env.BOT_STATE?.delete("ZERYNX_VPN_CONFIGS:"+String(telegramId)+":"+Number(row.expires_at)).catch(()=>{});
    const { revokeSubscription } = await import("./nova-subscription.js");
    await revokeSubscription(env,telegramId);
    return true;
  }
  const token = await panelLogin(env);
  await panelRequest(env, token, "/api/users/" + encodeURIComponent(row.panel_user_id), "PATCH", { enabled: false });
  await env.DB.prepare("UPDATE zerynx_vpn_services SET status='failed',expires_at=0,updated_at=? WHERE telegram_id=?")
    .bind(Math.floor(Date.now()/1000), String(telegramId)).run();
  const { revokeVlessCredentials } = await import("./vless-engine.js");
  const { revokeTrojanCredentials } = await import("./trojan-engine.js");
  await revokeVlessCredentials(env,telegramId);
  await revokeTrojanCredentials(env,telegramId);
  await env.BOT_STATE?.delete("ZERYNX_VPN_CONFIGS:"+String(telegramId)+":"+Number(row.expires_at)).catch(()=>{});
    const { revokeSubscription } = await import("./nova-subscription.js");
  await revokeSubscription(env,telegramId);
  return true;
}
export async function setVpnServiceAccess(env, telegramId, enabled) {
  const id=String(telegramId);
  const row=await getActiveService(env.DB,id);
  if(!row||row.status!=="active") throw new Error("این کاربر سرویس فعال ندارد");
  const now=Math.floor(Date.now()/1000);
  if(Number(row.expires_at)>0&&Number(row.expires_at)<=now) throw new Error("اعتبار کانفیگ این کاربر تمام شده است");
  if(String(row.request_key||"").startsWith("config:")) {
    const state=env.BOT_STATE;
    if(!state?.put) throw new Error("ذخیره‌سازی وضعیت دسترسی در دسترس نیست");
    const ttl=Number(row.expires_at)>0?Math.max(60,Number(row.expires_at)-now+86400):undefined;
    await state.put("ZERYNX_VPN_ACCESS:"+id,enabled?"1":"0",ttl?{expirationTtl:ttl}:undefined);
    return true;
  }
  if(row.panel_user_id){
    const token=await panelLogin(env);
    await panelRequest(env,token,"/api/users/"+encodeURIComponent(row.panel_user_id),"PATCH",{enabled:Boolean(enabled)});
  } else {
    const state=env.BOT_STATE;
    if(!state?.get||!state?.put) throw new Error("ذخیره‌سازی کانفیگ در دسترس نیست");
    let found=0;
    for(const [listKey,prefix] of [["ZERYNX_VLESS_USER_CREDENTIALS:"+id,"ZERYNX_VLESS_CREDENTIAL:"],["ZERYNX_TROJAN_USER_CREDENTIALS:"+id,"ZERYNX_TROJAN_CREDENTIAL:"]]){
      const ids=await state.get(listKey,"json").catch(()=>null);
      if(!Array.isArray(ids)) continue;
      for(const credentialId of ids){
        const key=prefix+String(credentialId);
        const metadata=await state.get(key,"json").catch(()=>null);
        if(!metadata) continue;
        const ttl=Number(metadata.expiresAt)>0?Math.max(60,Number(metadata.expiresAt)-now+300):0;
        await state.put(key,JSON.stringify({...metadata,enabled:Boolean(enabled)}),ttl>0?{expirationTtl:ttl}:undefined);
        found++;
      }
    }
    if(!found) throw new Error("اطلاعات اعتبار کانفیگ در KV پیدا نشد");
  }
  const ttl=Number(row.expires_at)>0?Math.max(60,Number(row.expires_at)-now+86400):undefined;
  await env.BOT_STATE.put("ZERYNX_VPN_ACCESS:"+id,enabled?"1":"0",ttl?{expirationTtl:ttl}:undefined);
  return true;
}

export async function getActiveVpnConfigs(env, telegramId, expiresAt) {
  const expiry=Number(expiresAt);
  if(!Number.isSafeInteger(expiry)||(expiry!==0&&expiry<=Math.floor(Date.now()/1000))) return null;
  const key="ZERYNX_VPN_CONFIGS:"+String(telegramId)+":"+expiry;
  const state=env.BOT_STATE;
  if(!state?.get) throw new Error("VPN config storage is not available");
  const saved=await state.get(key,"json").catch(()=>null);
  if(!Array.isArray(saved?.configs)||![CONFIG_COUNT,10].includes(saved.configs.length)) return null;
  // Recovery accepts either the exact validated panel mix or the explicitly
  // marked native VLESS-only or VLESS/Trojan Worker mix. It never silently upgrades one into another.
  try { return validateConfigs(saved.configs.join("\n"), { allowNativeVless: true, allowNativeWorkerMix: true, allowNativeWorkerSingle:true, expectedCount:saved.configs.length }); }
  catch { return null; }
}

async function createWorkerVpnService(env, id, validityHours=SERVICE_DAYS*24) {
  const now = Math.floor(Date.now()/1000);
  const hours=Math.max(1,Math.min(720,Number(validityHours)||SERVICE_DAYS*24));
  const expiresAt = now + hours * 3600;
  const existing = await getActiveService(env.DB, id);
  if (existing?.status === "active" && (Number(existing.expires_at) === 0 || Number(existing.expires_at) > now)) return { alreadyActive:true, expiresAt:Number(existing.expires_at) };
  if (existing && ["provisioning","reconcile"].includes(existing.status)) throw new Error("A previous VPN request is still being reconciled");
  const control = await env.DB.prepare("SELECT enabled,max_per_hour,paused_until,auto_paused_until FROM zerynx_vpn_control WHERE id=1").first();
  if (control && (Number(control.enabled)!==1 || Number(control.paused_until||0)>now)) throw new Error("VPN provisioning is paused by the administrator");
  const maxPerHour = Math.max(1,Math.min(500,Number(control?.max_per_hour||30)));
  const requestKey = "worker-vpn:" + id + ":" + crypto.randomUUID();
  const rate = await env.DB.prepare("INSERT INTO zerynx_vpn_request_events(request_key,telegram_id,created_at) SELECT ?,?,? WHERE (SELECT COUNT(*) FROM zerynx_vpn_request_events WHERE created_at>?) < ?").bind(requestKey,id,now,now-3600,maxPerHour).run();
  if (!rate.meta?.changes) throw new Error("VPN provisioning capacity reached; retry later");
  const claim = await env.DB.prepare("INSERT INTO zerynx_vpn_services(telegram_id,panel_user_id,expires_at,status,request_key,updated_at) VALUES(?,NULL,0,'provisioning',?,?) ON CONFLICT(telegram_id) DO UPDATE SET panel_user_id=NULL,expires_at=0,status='provisioning',request_key=excluded.request_key,updated_at=excluded.updated_at WHERE zerynx_vpn_services.status NOT IN ('provisioning','reconcile') AND (zerynx_vpn_services.status!='active' OR (zerynx_vpn_services.expires_at>0 AND zerynx_vpn_services.expires_at<=?))").bind(id,requestKey,now,now).run();
  if (!claim.meta?.changes) throw new Error("A VPN service is already active or being provisioned");
  try {
    const hostname = String(env.VLESS_HOST || "").trim();
    if (!hostname) throw new Error("Set VLESS_HOST to the deployed workers.dev hostname or custom domain");
    const { createWorkerVlessConfigs, revokeVlessCredentials } = await import("./vless-engine.js");
    const { createWorkerTrojanConfigs, revokeTrojanCredentials } = await import("./trojan-engine.js");
    let vlessConfigs=[],trojanConfigs=[],vlessError=null,trojanError=null;
    if(typeof env.VLESS_SECRET==="string"&&env.VLESS_SECRET.length>=32){
      try{vlessConfigs=await createWorkerVlessConfigs(env,hostname,expiresAt,3,{ownerId:id});}
      catch(error){vlessError=error;await revokeVlessCredentials(env,id).catch(()=>{});}
    }
    try{trojanConfigs=await createWorkerTrojanConfigs(env,hostname,expiresAt,3,{ownerId:id});}
    catch(error){trojanError=error;await revokeTrojanCredentials(env,id).catch(()=>{});}
    let configs;
    if(vlessConfigs.length===3&&trojanConfigs.length===3)configs=[...vlessConfigs,...trojanConfigs];
    else if(vlessConfigs.length===3){await revokeTrojanCredentials(env,id).catch(()=>{});await revokeVlessCredentials(env,id).catch(()=>{});configs=await createWorkerVlessConfigs(env,hostname,expiresAt,6,{ownerId:id});}
    else if(trojanConfigs.length===3){await revokeVlessCredentials(env,id).catch(()=>{});await revokeTrojanCredentials(env,id).catch(()=>{});configs=await createWorkerTrojanConfigs(env,hostname,expiresAt,6,{ownerId:id});}
    else throw new Error("Both Worker-native protocol engines failed: "+String(vlessError?.message||"VLESS unavailable")+"; "+String(trojanError?.message||"Trojan failed"));
    configs=validateConfigs(configs.join("\n"),{expectedCount:6,allowNativeWorkerMix:true,allowNativeWorkerSingle:true});
    if(!env.BOT_STATE?.put) throw new Error("VPN config storage is not available");
    await env.BOT_STATE.put("ZERYNX_VPN_CONFIGS:"+id+":"+expiresAt,JSON.stringify({configs}),{expirationTtl:Math.max(60,expiresAt-now+300)});
    const { createSubscription } = await import("./nova-subscription.js");
    const subscriptionUrl = await createSubscription(env,id,expiresAt,configs);
    const saved = await env.DB.prepare("UPDATE zerynx_vpn_services SET expires_at=?,status='active',updated_at=? WHERE telegram_id=? AND request_key=? AND status='provisioning'").bind(expiresAt,Math.floor(Date.now()/1000),id,requestKey).run();
    if (!saved.meta?.changes) throw new Error("Could not persist internal VPN service");
    return { alreadyActive:false, configs, expiresAt, panelUserId:null, subscriptionUrl, validityHours:hours };
  } catch (error) {
    await env.DB.prepare("UPDATE zerynx_vpn_services SET status='failed',expires_at=0,updated_at=? WHERE telegram_id=? AND request_key=?").bind(Math.floor(Date.now()/1000),id,requestKey).run().catch(()=>{});
    const {revokeVlessCredentials}=await import("./vless-engine.js");
    const {revokeTrojanCredentials}=await import("./trojan-engine.js");
    await revokeVlessCredentials(env,id).catch(()=>{});
    await revokeTrojanCredentials(env,id).catch(()=>{});
    const {revokeSubscription}=await import("./nova-subscription.js");
    await revokeSubscription(env,id).catch(()=>{});
    await env.BOT_STATE?.delete("ZERYNX_VPN_CONFIGS:"+id+":"+expiresAt).catch(()=>{});
    throw error;
  }
}

export async function createAdminVlessService(env, telegramId, days=0, quotaGB=0, dailyGB=0, options={}) {
  const id=String(telegramId||"").trim();
  if(!/^\d{3,25}$/.test(id)) throw new Error("Telegram user ID is invalid");
  if(!Number.isInteger(days)||days<0||days>3650) throw new Error("Validity must be 0 (never expires) or 1–3650 days");
  const hasPanelBackend=Boolean(env.PANEL_API_URL&&env.PANEL_ADMIN_USERNAME&&env.PANEL_ADMIN_PASSWORD);
  if(hasPanelBackend){
    const service=await createVpnService(env,id,"admin",{days,quotaGB,dailyGB,configCount:10,name:options.name,adminOverride:true});
    if(service.alreadyActive) throw new Error("This user already has an active service; disable it before issuing another");
    return {...service,telegramId:id,days};
  }
  if(Number(quotaGB)!==0||Number(dailyGB)!==0) throw new Error("Byte quotas require the four-protocol panel backend; Worker-native mode supports unlimited traffic only (0).");
  const configCount=Number(options.configCount||10);
  if(!Number.isInteger(configCount)||configCount<6||configCount>10)throw new Error("Owner config count must be between 6 and 10");
  const now=Math.floor(Date.now()/1000);
  const expiresAt=days===0?0:now+days*86400;
  const existing=await getActiveService(env.DB,id);
  if(existing?.status==="active"&&(Number(existing.expires_at)===0||Number(existing.expires_at)>now)) {
    throw new Error("This user already has an active service; disable it before issuing another");
  }
  const host=String(env.VLESS_HOST||"").trim();
  if(!host) throw new Error("VLESS_HOST is required");
  const requestKey="admin-vpn:"+id+":"+crypto.randomUUID();
  const claim=await env.DB.prepare("INSERT INTO zerynx_vpn_services(telegram_id,panel_user_id,expires_at,status,request_key,updated_at) VALUES(?,NULL,?,'provisioning',?,?) ON CONFLICT(telegram_id) DO UPDATE SET panel_user_id=NULL,expires_at=?,status='provisioning',request_key=excluded.request_key,updated_at=excluded.updated_at WHERE zerynx_vpn_services.status NOT IN ('provisioning','reconcile') AND (zerynx_vpn_services.status!='active' OR (zerynx_vpn_services.expires_at>0 AND zerynx_vpn_services.expires_at<=?))")
    .bind(id,expiresAt,requestKey,now,expiresAt,now).run();
  if(!claim.meta?.changes) throw new Error("Could not reserve a dedicated service for this user");
  try {
    const {createWorkerVlessConfigs,revokeVlessCredentials}=await import("./vless-engine.js");
    const {createWorkerTrojanConfigs,revokeTrojanCredentials}=await import("./trojan-engine.js");
    let vlessConfigs=[],trojanConfigs=[];
    if(typeof env.VLESS_SECRET==="string"&&env.VLESS_SECRET.length>=32){
      try{vlessConfigs=await createWorkerVlessConfigs(env,host,expiresAt,Math.floor(configCount/2),{ownerId:id});}
      catch(error){await revokeVlessCredentials(env,id).catch(()=>{});}
    }
    try{trojanConfigs=await createWorkerTrojanConfigs(env,host,expiresAt,Math.floor(configCount/2),{ownerId:id});}
    catch(error){await revokeTrojanCredentials(env,id).catch(()=>{});}
    let configs;
    if(vlessConfigs.length===Math.floor(configCount/2)&&trojanConfigs.length===Math.floor(configCount/2))configs=[...vlessConfigs,...trojanConfigs];
    else if(vlessConfigs.length===Math.floor(configCount/2)){await revokeTrojanCredentials(env,id).catch(()=>{});await revokeVlessCredentials(env,id).catch(()=>{});configs=await createWorkerVlessConfigs(env,host,expiresAt,configCount,{ownerId:id});}
    else if(trojanConfigs.length===Math.floor(configCount/2)){await revokeVlessCredentials(env,id).catch(()=>{});await revokeTrojanCredentials(env,id).catch(()=>{});configs=await createWorkerTrojanConfigs(env,host,expiresAt,configCount,{ownerId:id});}
    else throw new Error("Both native protocol engines failed");
    if(options.name)configs=configs.map((line,i)=>line.split("#")[0]+"#"+encodeURIComponent(String(options.name)+"-"+(i+1)));
    if(!env.BOT_STATE?.put) throw new Error("VPN config storage is unavailable");
    if(configs.length!==configCount)throw new Error("Owner config generator did not return exactly "+configCount+" entries");
    const key="ZERYNX_VPN_CONFIGS:"+id+":"+expiresAt;
    const value=JSON.stringify({configs});
    if(expiresAt===0) await env.BOT_STATE.put(key,value);
    else await env.BOT_STATE.put(key,value,{expirationTtl:Math.max(60,expiresAt-now+300)});
    const {createSubscription}=await import("./nova-subscription.js");
    const subscriptionUrl=await createSubscription(env,id,expiresAt,configs);
    const saved=await env.DB.prepare("UPDATE zerynx_vpn_services SET expires_at=?,status='active',updated_at=? WHERE telegram_id=? AND request_key=? AND status='provisioning'")
      .bind(expiresAt,Math.floor(Date.now()/1000),id,requestKey).run();
    if(!saved.meta?.changes) throw new Error("Could not activate dedicated service");
    return {telegramId:id,configs,expiresAt,subscriptionUrl,days};
  } catch(error) {
    await env.DB.prepare("UPDATE zerynx_vpn_services SET status='failed',expires_at=0,updated_at=? WHERE telegram_id=? AND request_key=?")
      .bind(Math.floor(Date.now()/1000),id,requestKey).run().catch(()=>{});
    const {revokeVlessCredentials}=await import("./vless-engine.js");
    const {revokeTrojanCredentials}=await import("./trojan-engine.js");
    await revokeVlessCredentials(env,id).catch(()=>{});
    await revokeTrojanCredentials(env,id).catch(()=>{});
    const {revokeSubscription}=await import("./nova-subscription.js");
    await revokeSubscription(env,id).catch(()=>{});
    await env.BOT_STATE?.delete("ZERYNX_VPN_CONFIGS:"+id+":"+expiresAt).catch(()=>{});
    throw error;
  }
}

export async function createVpnService(env, telegramId, displayName, options = {}) {
  const id = String(telegramId);
  if (!/^\d{3,25}$/.test(id)) throw new Error("Invalid Telegram user ID");
  const hasPanelBackend = Boolean(env.PANEL_API_URL && env.PANEL_ADMIN_USERNAME && env.PANEL_ADMIN_PASSWORD);
  const explicitDays=options.days!==undefined;
  const configuredValidity=options.validityHours===undefined
    ? await env.DB.prepare("SELECT validity_hours FROM zerynx_config WHERE id=1").first().catch(()=>null)
    : null;
  const requestedHours=options.validityHours!==undefined
    ? Number(options.validityHours)
    : explicitDays ? Number(options.days)*24
    : Math.max(1,Math.min(720,Number(configuredValidity?.validity_hours)||SERVICE_DAYS*24));
  const requestedDays=explicitDays?Number(options.days):Math.ceil(requestedHours/24);
  const requestedQuotaGB = options.quotaGB === undefined ? SERVICE_QUOTA_GB : Number(options.quotaGB);
  const requestedDailyGB = options.dailyGB === undefined ? SERVICE_QUOTA_GB : Number(options.dailyGB);
  const requestedConfigCount=Number(options.configCount||CONFIG_COUNT);
  if(!Number.isInteger(requestedConfigCount)||requestedConfigCount<CONFIG_COUNT||requestedConfigCount>10)throw new Error("Config count must be between 6 and 10");
  const protocolMix=requestedConfigCount===10?{vless:3,vmess:2,shadowsocks:3,trojan:2}: {vless:2,vmess:1,shadowsocks:2,trojan:1};
  if (!Number.isInteger(requestedDays) || requestedDays < 0 || requestedDays > 3650) throw new Error("Validity must be 0 (never expires) or 1–3650 days");
  if (!explicitDays && (!Number.isInteger(requestedHours) || requestedHours < 1 || requestedHours > 720)) throw new Error("Validity must be between 1 and 720 hours");
  if (options.validityHours!==undefined && (!Number.isInteger(requestedHours) || requestedHours < 1 || requestedHours > 720)) throw new Error("Validity must be between 1 and 720 hours");
  if (!Number.isInteger(requestedQuotaGB) || requestedQuotaGB < 0 || requestedQuotaGB > 100000 || !Number.isInteger(requestedDailyGB) || requestedDailyGB < 0 || requestedDailyGB > 100000) throw new Error("Quota must be 0 (unlimited) or 1–100000 GB");
  if (!hasPanelBackend) {
    if (env.VLESS_HOST) return createWorkerVpnService(env,id,requestedHours);
    throw new Error("Set VLESS_SECRET for Worker-native VLESS, or configure PANEL_API_URL and panel admin credentials for the four-protocol mix");
  }
  const now = Math.floor(Date.now() / 1000);
  const existing = await getActiveService(env.DB, id);
  if (existing && existing.status === "active" && (Number(existing.expires_at) === 0 || Number(existing.expires_at) > now)) {
    return { alreadyActive: true, expiresAt: Number(existing.expires_at) };
  }
  if (existing && ["provisioning", "reconcile"].includes(existing.status)) {
    throw new Error("A previous VPN request is still being reconciled");
  }
  const requestKey = "vpn:" + id + ":" + crypto.randomUUID();
  const control = await env.DB.prepare("SELECT enabled,max_per_hour,paused_until,auto_paused_until FROM zerynx_vpn_control WHERE id=1").first();
  if (!options.adminOverride) {
    if (control && (Number(control.enabled) !== 1 || Number(control.paused_until || 0) > now)) throw new Error("VPN provisioning is paused by the administrator");
    const maxPerHour = Math.max(1, Math.min(500, Number(control?.max_per_hour || 30)));
    const rate = await env.DB.prepare("INSERT INTO zerynx_vpn_request_events(request_key,telegram_id,created_at) SELECT ?,?,? WHERE (SELECT COUNT(*) FROM zerynx_vpn_request_events WHERE created_at>?) < ?").bind(requestKey,id,now,now-3600,maxPerHour).run();
    if (!rate.meta?.changes) throw new Error("VPN provisioning capacity reached; retry later");
    await env.DB.prepare("DELETE FROM zerynx_vpn_request_events WHERE created_at<?").bind(now-86400).run().catch(()=>{});
  }
  const claim = await env.DB.prepare(
    "INSERT INTO zerynx_vpn_services(telegram_id,panel_user_id,expires_at,status,request_key,updated_at) VALUES(?,NULL,0,'provisioning',?,?) " +
    "ON CONFLICT(telegram_id) DO UPDATE SET panel_user_id=NULL,expires_at=0,status='provisioning',request_key=excluded.request_key,updated_at=excluded.updated_at " +
    "WHERE zerynx_vpn_services.status NOT IN ('provisioning','reconcile') AND (zerynx_vpn_services.status!='active' OR (zerynx_vpn_services.expires_at>0 AND zerynx_vpn_services.expires_at<=?))"
  ).bind(id, requestKey, now, now).run();
  if (!claim.meta?.changes) throw new Error("A VPN service is already active or being provisioned");
  const expiresAt = requestedDays===0?0:now + requestedHours * 3600;

  let remoteUser = null;
  let panelToken = null;
  let creationAttempted = false;
  try {
    panelToken = await panelLogin(env);
    const token = panelToken;
    creationAttempted = true;
    const result = await panelRequest(env, token, "/api/users", "POST", {
      name: ("TG-" + id).slice(0, 40),
      note: "Telegram service",
      days: requestedDays,
      startOnUse: false,
      quotaGB: requestedQuotaGB,
      dailyGB: requestedDailyGB,
      cfgCount: requestedConfigCount,
      protocolMix,
      ipLimit: 2
    });
    remoteUser = result?.user;
    if (!remoteUser?.id || !remoteUser?.sub_url) throw new Error("VPN backend did not return a valid service");
    const rawUrl = new URL(remoteUser.sub_url, panelOrigin(env.PANEL_API_URL));
    if (rawUrl.origin !== panelOrigin(env.PANEL_API_URL)) throw new Error("VPN subscription origin mismatch");
    rawUrl.searchParams.set("format", "raw");
    const response = await retryTransient(()=>fetch(rawUrl.toString(), {
      headers: { accept: "text/plain" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    }),{attempts:2,baseDelay:250});
    if (!response.ok) throw new Error("Could not retrieve VPN configurations");
    let configs = validateConfigs(await response.text(),{expectedCount:requestedConfigCount,protocolCounts:protocolMix});
    if(options.name)configs=configs.map((line,i)=>line.split("#")[0]+"#"+encodeURIComponent(String(options.name)+"-"+(i+1)));
    if(env.BOT_STATE?.put){
      const configKey="ZERYNX_VPN_CONFIGS:"+id+":"+expiresAt;
      const configValue=JSON.stringify({configs});
      if(expiresAt===0) await env.BOT_STATE.put(configKey,configValue);
      else await env.BOT_STATE.put(configKey,configValue,{expirationTtl:Math.max(60,expiresAt-now+300)});
    }
    const { createSubscription } = await import("./nova-subscription.js");
    const localSubscriptionUrl = await createSubscription(env,id,expiresAt,configs);
    const subscriptionUrl = localSubscriptionUrl || remoteUser.sub_url;
    if(!localSubscriptionUrl && env.BOT_STATE?.put){
      const ttl=expiresAt>0?Math.max(60,expiresAt-now+300):0;
      await env.BOT_STATE.put("ZERYNX_EXTERNAL_SUBSCRIPTION:"+id,remoteUser.sub_url,ttl>0?{expirationTtl:ttl}:undefined);
    }
    const saved = await env.DB.prepare(
      "UPDATE zerynx_vpn_services SET panel_user_id=?,expires_at=?,status='active',updated_at=? WHERE telegram_id=? AND request_key=? AND status='provisioning'"
    ).bind(String(remoteUser.id), expiresAt, Math.floor(Date.now()/1000), id, requestKey).run();
    if (!saved.meta?.changes) throw new Error("Could not persist VPN service ownership");
    return { alreadyActive: false, configs, expiresAt, panelUserId: String(remoteUser.id), subscriptionUrl, days:requestedDays, validityHours:requestedHours };
  } catch (error) {
    if (remoteUser?.id && panelToken) {
      let disabled = false;
      try {
        await panelRequest(env, panelToken, "/api/users/" + encodeURIComponent(remoteUser.id), "PATCH", { enabled: false });
        disabled = true;
      } catch {}
      await env.DB.prepare("UPDATE zerynx_vpn_services SET panel_user_id=?,expires_at=?,status=?,updated_at=? WHERE telegram_id=? AND request_key=?")
        .bind(String(remoteUser.id), disabled ? 0 : now + requestedHours * 3600, disabled ? "failed" : "reconcile", Math.floor(Date.now()/1000), id, requestKey).run().catch(()=>{});
    } else {
      await env.DB.prepare("UPDATE zerynx_vpn_services SET status=?,expires_at=0,updated_at=? WHERE telegram_id=? AND request_key=?")
        .bind(creationAttempted ? "reconcile" : "failed", Math.floor(Date.now()/1000), id, requestKey).run().catch(()=>{});
    }
    const {revokeSubscription}=await import("./nova-subscription.js");
    await revokeSubscription(env,id).catch(()=>{});
    await env.BOT_STATE?.delete("ZERYNX_VPN_CONFIGS:"+id+":"+expiresAt).catch(()=>{});
    throw error;
  }
}
export function validateRawConfigs(text) { return validateConfigs(text); }
