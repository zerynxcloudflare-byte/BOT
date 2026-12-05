import { dispatchLegacyUpdate } from "./legacy-bot.js";
import { handleRadarRequest } from "./features/radar.js";
import { handleFeatureUpdate, afterLegacyDispatch } from "./features/bot-features.js";
import { handleSpeedTestRequest } from "./web/speed-test.js";
import { makeRequestId, normalizeError, reportError } from "./platform/errors.js";
import { handleExtendedUpdate, runScheduledContent } from "./features/extended-platform.js";
import { retryTransient } from "./platform/retry.js";
import { handleEngagementUpdate } from "./features/engagement.js";
import { handleAdminPanelUpdate } from "./features/admin-panel.js";
import { handleOwnerConfigUpdate } from "./features/owner-config.js";
import { handleVlessRequest } from "./features/vless-engine.js";
import { handleTrojanRequest } from "./features/trojan-engine.js";
import { handleSubscriptionRequest } from "./features/nova-subscription.js";
import { ensureSchema } from "./platform/schema-bootstrap.js";
import { handleRadarRequest } from "./platform/route-radar.js";

const VERSION = "4.0.0";
const MAX_BODY_BYTES = 256 * 1024;
const UPDATE_LEASE_SECONDS = 90;
const DEFAULT_DAILY_REQUEST_LIMIT = 10000;
let runtimeSettingsCache = null;
let runtimeSettingsCacheUntil = 0;

function response(body, status = 200, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
      ...headers
    }
  });
}

async function readJsonLimited(request) {
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    throw Object.assign(new Error("Content-Type must be application/json"), { status: 415 });
  }
  const length = Number(request.headers.get("content-length") || 0);
  if (length > MAX_BODY_BYTES) throw Object.assign(new Error("Request body too large"), { status: 413 });
  const reader = request.body?.getReader();
  const chunks = [];
  let totalBytes = 0;
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        throw Object.assign(new Error("Request body too large"), { status: 413 });
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const body = new TextDecoder().decode(bytes);
  try {
    return JSON.parse(body);
  } catch {
    throw Object.assign(new Error("Invalid JSON body"), { status: 400 });
  }
}

function constantTimeEqual(expected, supplied) {
  if (typeof expected !== "string" || typeof supplied !== "string" || expected.length !== supplied.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ supplied.charCodeAt(i);
  return diff === 0;
}

function d1StateBinding(DB) {
  return {
    async get(key, type) {
      const row = await DB.prepare(
        "SELECT value, expires_at FROM zerynx_kv_state WHERE key=?"
      ).bind(String(key)).first();
      if (!row) return null;
      if (row.expires_at && Number(row.expires_at) <= Math.floor(Date.now() / 1000)) {
        await DB.prepare("DELETE FROM zerynx_kv_state WHERE key=? AND expires_at<=?")
          .bind(String(key), Math.floor(Date.now() / 1000)).run();
        return null;
      }
      if (type === "json") {
        try { return JSON.parse(row.value); } catch { return null; }
      }
      return row.value;
    },
    async put(key, value, options = {}) {
      const now = Math.floor(Date.now() / 1000);
      const expiresAt = Number.isFinite(options.expiration)
        ? Math.floor(options.expiration)
        : Number.isFinite(options.expirationTtl) && options.expirationTtl > 0
          ? now + Math.floor(options.expirationTtl)
          : null;
      const stored = typeof value === "string" ? value : JSON.stringify(value);
      await retryTransient(()=>DB.prepare(
        "INSERT INTO zerynx_kv_state(key,value,expires_at,updated_at) VALUES(?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')) " +
        "ON CONFLICT(key) DO UPDATE SET value=excluded.value,expires_at=excluded.expires_at,updated_at=excluded.updated_at"
      ).bind(String(key), stored, expiresAt).run(),{attempts:2});
    },
    async delete(key) {
      await retryTransient(()=>DB.prepare("DELETE FROM zerynx_kv_state WHERE key=?").bind(String(key)).run(),{attempts:2});
    }
  };
}

async function claimUpdate(DB, updateId) {
  const now = Math.floor(Date.now() / 1000);
  const leaseUntil = now + UPDATE_LEASE_SECONDS;
  const result = await DB.prepare(
    "INSERT INTO zerynx_telegram_updates(update_id,status,lease_until,attempts) VALUES(?,'processing',?,1) " +
    "ON CONFLICT(update_id) DO UPDATE SET status='processing',lease_until=excluded.lease_until," +
    "attempts=zerynx_telegram_updates.attempts+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') " +
    "WHERE zerynx_telegram_updates.status!='done' AND zerynx_telegram_updates.lease_until<?"
  ).bind(updateId, leaseUntil, now).run();

  if (result.meta?.changes) return { claimed: true };
  const row = await DB.prepare(
    "SELECT status,lease_until FROM zerynx_telegram_updates WHERE update_id=?"
  ).bind(updateId).first();
  if (row?.status === "done") return { claimed: false, done: true };
  return { claimed: false, busy: true };
}

const D1_RAW = Symbol("zerynx-d1-raw");
function resilientD1(database) {
  const wrapStatement=(statement,sql)=>{
    const readOnly=/^\s*(SELECT|PRAGMA|EXPLAIN)\b/i.test(String(sql||""));
    return new Proxy(statement,{get(target,property){
      if(property===D1_RAW)return target;
      const value=Reflect.get(target,property,target);
      if(property==="bind")return (...args)=>wrapStatement(value.apply(target,args),sql);
      if(readOnly&&["first","all","raw"].includes(String(property)))return (...args)=>retryTransient(()=>value.apply(target,args),{attempts:2,baseDelay:150});
      return typeof value==="function"?value.bind(target):value;
    }});
  };
  return new Proxy(database,{get(target,property){
    const value=Reflect.get(target,property,target);
    if(property==="prepare")return sql=>wrapStatement(value.call(target,sql),sql);
    if(property==="batch")return statements=>value.call(target,statements.map(item=>item?.[D1_RAW]||item));
    return typeof value==="function"?value.bind(target):value;
  }});
}
function updateActor(update) {
  return update?.message?.from || update?.edited_message?.from || update?.callback_query?.from || null;
}
function updateMessage(update) {
  return update?.message || update?.edited_message || update?.callback_query?.message || null;
}
function emergencyControlUpdate(update) {
  const text=String(update?.message?.text || update?.edited_message?.text || "").trim();
  const callback=String(update?.callback_query?.data||"");
  return /^\/(?:admin_extended|system_status|system_resume|system_pause|system_limits|daily_request_limit|pressure_config|pressure_on|pressure_off|feature_toggle|feature_status|vpn_resume|vpn_status|vpn_enable|vpn_disable)(?:\s|$)/.test(text)
    || callback==="feature:panel" || callback.startsWith("feature:toggle:")
    || ["zerynx:status","zerynx:helpadmin","zerynx:admins"].includes(callback)
    || callback.startsWith("vpnadmin:") || callback.startsWith("adminui:");
}
async function isAdminUpdate(runtimeEnv,update) {
  const actor=updateActor(update);if(!actor?.id)return false;
  const root=await runtimeEnv.BOT_STATE?.get("ADMIN_ID").catch(()=>null);
  if(root&&String(root)===String(actor.id))return true;
  const role=await runtimeEnv.DB.prepare("SELECT role FROM zerynx_admin_roles WHERE telegram_id=? AND is_active=1").bind(String(actor.id)).first().catch(()=>null);
  return role?.role==="admin";
}
async function runtimeSettings(DB) {
  if(runtimeSettingsCache&&runtimeSettingsCacheUntil>Date.now())return runtimeSettingsCache;
  const defaults={daily_request_limit:DEFAULT_DAILY_REQUEST_LIMIT,runtime_user_per_minute:15,runtime_global_per_minute:40,pressure_control_enabled:1,pressure_minute_percent:90,pressure_db_latency_ms:700};
  const rows=await retryTransient(()=>DB.prepare("SELECT key,value FROM z36_settings WHERE key IN ('daily_request_limit','runtime_user_per_minute','runtime_global_per_minute','pressure_control_enabled','pressure_minute_percent','pressure_db_latency_ms')").all(),{attempts:2});
  for(const row of rows.results||[]) if(Object.hasOwn(defaults,row.key)) defaults[row.key]=Number(row.value);
  // Hard ceilings protect the shared Free-tier D1/Worker budget even if an admin
  // previously configured higher paid-tier values. Zero cannot disable the safety cap.
  defaults.daily_request_limit=Number.isFinite(defaults.daily_request_limit)&&defaults.daily_request_limit>0
    ?Math.min(DEFAULT_DAILY_REQUEST_LIMIT,Math.max(1000,Math.floor(defaults.daily_request_limit)))
    :DEFAULT_DAILY_REQUEST_LIMIT;
  defaults.runtime_user_per_minute=Number.isFinite(defaults.runtime_user_per_minute)&&defaults.runtime_user_per_minute>0
    ?Math.min(20,Math.max(5,Math.floor(defaults.runtime_user_per_minute))):15;
  defaults.runtime_global_per_minute=Number.isFinite(defaults.runtime_global_per_minute)&&defaults.runtime_global_per_minute>0
    ?Math.min(50,Math.max(20,Math.floor(defaults.runtime_global_per_minute))):40;
  defaults.pressure_control_enabled=1; // Free-tier safety guard cannot be disabled from settings.
  defaults.pressure_minute_percent=Math.max(50,Math.min(80,Number(defaults.pressure_minute_percent)||65));
  defaults.pressure_db_latency_ms=Math.max(200,Math.min(1000,Number(defaults.pressure_db_latency_ms)||350));
  runtimeSettingsCache=defaults;runtimeSettingsCacheUntil=Date.now()+30000;
  return defaults;
}
async function reserveDailyRequest(DB,day,limit) {
  if(!Number.isFinite(limit)||limit<=0) return {allowed:true,count:null};
  const row=await DB.prepare("INSERT INTO zerynx_daily_request_usage(usage_date,request_count) VALUES(?,1) ON CONFLICT(usage_date) DO UPDATE SET request_count=request_count+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE request_count<? RETURNING request_count").bind(day,Math.floor(limit)).first();
  if(row) return {allowed:true,count:Number(row.request_count)};
  const current=await DB.prepare("SELECT request_count FROM zerynx_daily_request_usage WHERE usage_date=?").bind(day).first();
  return {allowed:false,count:Number(current?.request_count||limit)};
}
async function reserveMinuteRequest(DB,userId,minute,settings,skipUser=false,skipGlobal=false) {
  // D1 conditional UPSERTs are atomic across concurrent Worker isolates.
  // KV read/modify/write counters can lose increments and bypass limits under load.
  const userLimit=Math.max(5,Math.min(20,Number(settings.runtime_user_per_minute)||15));
  const globalLimit=Math.max(20,Math.min(50,Number(settings.runtime_global_per_minute)||40));
  if(!skipUser){
    const user=await DB.prepare("INSERT INTO zerynx_runtime_buckets(bucket_key,bucket_start,request_count) VALUES(?,?,1) ON CONFLICT(bucket_key,bucket_start) DO UPDATE SET request_count=request_count+1 WHERE request_count<? RETURNING request_count").bind("user:"+String(userId),minute,userLimit).first();
    if(!user) return {allowed:false,scope:"user",limit:userLimit,count:userLimit,globalLimit};
  }
  if(skipGlobal){
    const current=await DB.prepare("SELECT request_count FROM zerynx_runtime_buckets WHERE bucket_key='global' AND bucket_start=?").bind(minute).first();
    return {allowed:true,count:Number(current?.request_count||0),globalLimit};
  }
  const global=await DB.prepare("INSERT INTO zerynx_runtime_buckets(bucket_key,bucket_start,request_count) VALUES('global',?,1) ON CONFLICT(bucket_key,bucket_start) DO UPDATE SET request_count=request_count+1 WHERE request_count<? RETURNING request_count").bind(minute,globalLimit).first();
  if(!global) return {allowed:false,scope:"global",limit:globalLimit,count:globalLimit,globalLimit};
  return {allowed:true,count:Number(global.request_count),globalLimit};
}
async function markUpdateDone(DB,updateId,note="") {
  await retryTransient(()=>DB.prepare("UPDATE zerynx_telegram_updates SET status='done',lease_until=0,last_error=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE update_id=?").bind(String(note).slice(0,500),updateId).run(),{attempts:2});
}
async function notePressure(runtimeEnv,reason,until,details={}) {
  const now=Math.floor(Date.now()/1000);
  const level=String(reason).includes("emergency")?"critical":reason==="daily_load_moderate"?"moderate":"high";
  const state={level,reason,until,at:now,details};
  await runtimeEnv.BOT_STATE?.put("SYSTEM_PRESSURE",JSON.stringify(state),{expirationTtl:Math.max(60,until-now)}).catch(()=>{});
  // Informational pressure states must not stop provisioning. Only an explicit
  // critical/emergency state may set the automatic pause; daily config quotas
  // are enforced independently by the atomic reservation table.
  if(level==="critical"){
    await runtimeEnv.BOT_STATE?.put("AUTO_AI_PAUSE_UNTIL",String(until),{expirationTtl:Math.max(60,until-now)}).catch(()=>{});
    await runtimeEnv.DB.prepare("UPDATE zerynx_vpn_control SET auto_paused_until=MAX(auto_paused_until,?),updated_at=? WHERE id=1").bind(until,now).run().catch(()=>{});
  }
  console.warn("ZERYNX_PRESSURE",JSON.stringify(state));
}
async function recordUserActivity(DB,userId,day) {
  if(!userId) return;
  await DB.prepare("INSERT INTO zerynx_user_activity(telegram_id,activity_date,messages) VALUES(?,?,1) ON CONFLICT(telegram_id,activity_date) DO UPDATE SET messages=messages+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(String(userId),day).run();
}
function isConfigRequest(update) {
  const callback=String(update?.callback_query?.data||"");
  const text=String(update?.message?.text||update?.edited_message?.text||"").trim();
  return callback==="config:buy" || callback==="menu:config" || /^\/(?:config|vpn|buy_config)(?:\s|$)/i.test(text);
}
async function notifyLimit(runtimeEnv,update,text) {
  const message=updateMessage(update),actor=updateActor(update);
  if(!message?.chat?.id||!actor?.id)return;
  if(update?.callback_query?.id){
    try{
      await fetch("https://api.telegram.org/bot"+runtimeEnv.BOT_TOKEN+"/answerCallbackQuery",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({callback_query_id:update.callback_query.id,text:text.slice(0,190),show_alert:true}),signal:AbortSignal.timeout(5000)});
    }catch{}
  }
  try{
    await fetch("https://api.telegram.org/bot"+runtimeEnv.BOT_TOKEN+"/sendMessage",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:message.chat.id,text}),signal:AbortSignal.timeout(5000)});
  }catch{}
}

async function handleRequest(request, env, ctx, requestId) {
  const url = new URL(request.url);
  const radarResponse = await handleRadarRequest(request, env, url);
  if (radarResponse) return radarResponse;

  // Isolated diagnostic route: bypass tunnel handlers and schema migrations.
  if (request.method === "GET" && url.pathname === "/__diag") {
    const result = { ok: true, service: "zerynx-bot-platform", version: VERSION,
      bindings: { db: Boolean(env?.DB), kv: Boolean(env?.BOT_STATE), ai: Boolean(env?.Cyber_AI) },
      request_id: requestId };
    try {
      if (env?.DB?.prepare) {
        const probe = await env.DB.prepare("SELECT 1 AS ok").first();
        result.d1_probe = probe?.ok === 1 ? "ok" : "unexpected";
      } else result.d1_probe = "missing";
    } catch (error) {
      result.ok = false;
      result.d1_probe = String(error?.message || error).slice(0, 240);
    }
    try {
      if (env?.BOT_STATE?.get) {
        await env.BOT_STATE.get("__zerynx_diag_probe__");
        result.kv_probe = "ok";
      } else result.kv_probe = "missing";
    } catch (error) {
      result.ok = false;
      result.kv_probe = String(error?.message || error).slice(0, 240);
    }
    return response(JSON.stringify(result), result.ok ? 200 : 503,
      { "content-type": "application/json; charset=utf-8" });
  }

  const radarResponse = await handleRadarRequest(request, env, { repo: "zerynxcloudflare-byte/BOT", audience: "zerynx-bot-radar" });
  if (radarResponse) return radarResponse;

  const trojanResponse = await handleTrojanRequest(request, env);
  if (trojanResponse) return trojanResponse;

  const subscriptionResponse = await handleSubscriptionRequest(request, env);
  if (subscriptionResponse) return subscriptionResponse;

  // Keep the tunnel data plane isolated from Telegram dispatch. The engine
  // authenticates short-lived credentials before opening an outbound TCP socket.
  if (url.pathname === "/vless") {
    return await handleVlessRequest(request, env) || response("Not Found", 404);
  }

  const speedResponse = await handleSpeedTestRequest(request);
  if (speedResponse) return speedResponse;

  if (request.method === "GET" && url.pathname === "/health") {
    try {
      const schemaVersion = env?.DB && typeof env.DB.exec === "function" ? await ensureSchema(env.DB) : null;
      return response(JSON.stringify({
        ok: true, service: "zerynx-bot-platform", version: VERSION,
        database: Boolean(env?.DB), schema_version: schemaVersion,
        ai: Boolean(env?.Cyber_AI), state: Boolean(env?.BOT_STATE || env?.DB)
      }), 200, { "content-type": "application/json; charset=utf-8" });
    } catch (error) {
      console.error("ZERYNX_HEALTH_SCHEMA_FAILURE", JSON.stringify({
        request_id: requestId, error: normalizeError(error)
      }));
      return response(JSON.stringify({
        ok: false, stage: "schema_bootstrap",
        error: String(error?.message || error).slice(0, 300),
        request_id: requestId
      }), 503, { "content-type": "application/json; charset=utf-8" });
    }
  }

  if (request.method === "GET" && url.pathname === "/") {
    // Keep the public root probe independent from D1 migrations. Schema setup
    // runs on /health and before Telegram updates, not on a simple browser visit.
    return response(JSON.stringify({ ok: true, service: "zerynx-bot-platform", version: VERSION }), 200,
      { "content-type": "application/json; charset=utf-8" });
  }

  if (request.method !== "POST") return response("Method Not Allowed", 405, { allow: "GET, POST" });
  if (url.pathname !== "/telegram/webhook") return response("Not Found", 404);

  const expectedSecret = env?.TELEGRAM_WEBHOOK_SECRET;
  if (expectedSecret) {
    const supplied = request.headers.get("x-telegram-bot-api-secret-token") || "";
    if (!constantTimeEqual(expectedSecret, supplied)) return response("Unauthorized", 401);
  }

  if (!env?.DB) throw new Error("D1 binding DB is missing");
  const update = await readJsonLimited(request);
  if (!update || typeof update !== "object" || Array.isArray(update) ||
      !Number.isSafeInteger(update.update_id) || update.update_id < 0) {
    return response("Invalid Telegram update", 400);
  }
  await ensureSchema(env.DB);

  const claimStarted=Date.now();
  const database=resilientD1(env.DB);
  let claim;
  try {
    claim = await claimUpdate(database, update.update_id);
  } catch (error) {
    const normalized = normalizeError(error);
    console.error("ZERYNX_WEBHOOK_STAGE_FAILURE", JSON.stringify({
      stage: "claim_update", update_id: update.update_id, request_id: requestId,
      error: normalized
    }));
    // A missing idempotency table must not take the entire bot offline.
    // Process this update in degraded mode; normal D1 errors still fail closed.
    if (/no such table:\s*zerynx_telegram_updates/i.test(normalized.message)) {
      console.error("ZERYNX_WEBHOOK_DEGRADED", JSON.stringify({
        stage: "claim_update", reason: "idempotency_table_missing", update_id: update.update_id
      }));
      claim = { claimed: true, degraded: true };
    } else {
      throw error;
    }
  }
  const claimLatency=Date.now()-claimStarted;
  if (claim.done) return response("OK");
  if (!claim.claimed) return response("Update is already being processed", 503, { "retry-after": "5" });

  const runtimeEnv = {
    ...env,
    DB: database,
    BOT_STATE: env.BOT_STATE || d1StateBinding(database)
  };

  let stage = "runtime_settings";
  try {
    const actor=updateActor(update), message=updateMessage(update);
    const userId=actor?.id?String(actor.id):null;
    const day=new Date().toISOString().slice(0,10);
    const minute=Math.floor(Date.now()/60000)*60;
    let settings;
    try {
      settings=await runtimeSettings(env.DB);
    } catch (error) {
      // Runtime guard settings are operational safeguards, not a reason to block /start.
      console.error("ZERYNX_WEBHOOK_DEGRADED", JSON.stringify({
        stage: "runtime_settings", update_id: update.update_id, error: normalizeError(error)
      }));
      settings={daily_request_limit:DEFAULT_DAILY_REQUEST_LIMIT,runtime_user_per_minute:15,runtime_global_per_minute:40,pressure_control_enabled:1,pressure_minute_percent:90,pressure_db_latency_ms:700};
    }
    stage = "admin_authorization";
    const adminActor=await isAdminUpdate(runtimeEnv,update);
    const emergency=adminActor&&emergencyControlUpdate(update);
    stage = "daily_rate_limit";
    let daily;
    try {
      daily=adminActor?{allowed:true,count:null,admin:true}:await reserveDailyRequest(env.DB,day,settings.daily_request_limit);
    } catch (error) {
      // If the optional daily-usage table has not migrated yet, keep the bot responsive.
      console.error("ZERYNX_WEBHOOK_DEGRADED", JSON.stringify({
        stage: "daily_rate_limit", update_id: update.update_id, error: normalizeError(error)
      }));
      daily={allowed:true,count:null,degraded:true};
    }
    if(settings.pressure_control_enabled!==0 && settings.daily_request_limit>0 && daily.allowed){
      const nextMidnight=Math.floor(Date.now()/86400000+1)*86400;
      const moderateThreshold=Math.ceil(settings.daily_request_limit*0.50);
      const pressureThreshold=Math.ceil(settings.daily_request_limit*Math.max(50,Math.min(95,settings.pressure_minute_percent||65))/100);
      const emergencyThreshold=Math.ceil(settings.daily_request_limit*0.95);
      const pressureRaw=await runtimeEnv.BOT_STATE?.get("SYSTEM_PRESSURE").catch(()=>null);
      let pressureState=null;try{pressureState=JSON.parse(pressureRaw||"null");}catch{}
      if(daily.count>=emergencyThreshold){
        await notePressure(runtimeEnv,"daily_request_emergency",nextMidnight,{used:daily.count,limit:settings.daily_request_limit});
      }else if(daily.count>=pressureThreshold){
        if(!pressureState||pressureState.level==="moderate")await notePressure(runtimeEnv,"daily_load_80_percent",nextMidnight,{used:daily.count,limit:settings.daily_request_limit});
      }else if(daily.count>=moderateThreshold&&!pressureState){
        await notePressure(runtimeEnv,"daily_load_moderate",nextMidnight,{used:daily.count,limit:settings.daily_request_limit});
      }
    }
    if(!daily.allowed&&!emergency){
      const nextMidnight=Math.floor(Date.now()/86400000+1)*86400;
      await notePressure(runtimeEnv,"daily_request_cap",nextMidnight,{used:daily.count,limit:settings.daily_request_limit});
      await markUpdateDone(env.DB,update.update_id,"daily request cap reached");
      await notifyLimit(runtimeEnv,update,isConfigRequest(update)
        ?"⛔ سقف مجاز تولید کانفیگ امروز تکمیل شده است.\n\n🕒 لطفاً فردا دوباره تلاش کنید.\nسرویس‌های فعال شما قطع نمی‌شوند."
        :"⛔ سقف روزانه درخواست‌های ربات تکمیل شده است. سرویس پس از بازنشانی روزانه دوباره فعال می‌شود.");
      return response("OK",200,{"x-request-id":requestId,"x-zerynx-limit":"daily"});
    }
    if(userId){
      stage = "minute_rate_limit";
      let budget;
      try {
        budget=await reserveMinuteRequest(env.DB,userId,minute,settings,adminActor,adminActor);
      } catch (error) {
        console.error("ZERYNX_WEBHOOK_DEGRADED", JSON.stringify({
          stage: "minute_rate_limit", update_id: update.update_id, error: normalizeError(error)
        }));
        budget={allowed:true,count:null,globalLimit:settings.runtime_global_per_minute,degraded:true};
      }
      if(!budget.allowed&&!emergency){
        await markUpdateDone(env.DB,update.update_id,"minute request limit reached");
        await notifyLimit(runtimeEnv,update,budget.scope==="user"?"⏳ سقف درخواست شما در این دقیقه تکمیل شده؛ کمی بعد دوباره تلاش کن.":"⏳ ظرفیت لحظه‌ای ربات تکمیل شده؛ کمی بعد دوباره تلاش کن.");
        return response("OK",200,{"x-request-id":requestId,"x-zerynx-limit":"minute"});
      }
      if(message?.text && message.chat?.type==="private") {
        stage = "record_user_activity";
        try { await recordUserActivity(env.DB,userId,day); }
        catch (error) {
          console.error("ZERYNX_WEBHOOK_DEGRADED", JSON.stringify({
            stage: "record_user_activity", update_id: update.update_id, error: normalizeError(error)
          }));
        }
      }
    }
    if(settings.pressure_control_enabled!==0 && claimLatency>Math.max(500,settings.pressure_db_latency_ms||700)){
      await notePressure(runtimeEnv,"d1_latency",Math.floor(Date.now()/1000)+90,{latency_ms:claimLatency});
    }
    stage = "owner_config_dispatch";
    let handledByOwnerConfig = false;
    try { handledByOwnerConfig = await handleOwnerConfigUpdate(update, runtimeEnv); }
    catch (error) { console.error("ZERYNX_OWNER_CONFIG_HANDLER_FAILURE",JSON.stringify({update_id:update.update_id,error:normalizeError(error)})); }
    stage = "admin_panel_dispatch";
    let handledByAdminPanel = handledByOwnerConfig;
    try { if(!handledByAdminPanel) handledByAdminPanel = await handleAdminPanelUpdate(update, runtimeEnv); }
    catch (error) {
      console.error("ZERYNX_FEATURE_HANDLER_FAILURE", JSON.stringify({ handler:"admin_panel", update_id:update.update_id, error:normalizeError(error) }));
    }
    stage = "feature_dispatch";
    let handledByEngagement = handledByAdminPanel;
    if (!handledByEngagement) {
      try { handledByEngagement=await handleEngagementUpdate(update, runtimeEnv); }
      catch(error) {
        console.error("ZERYNX_FEATURE_HANDLER_FAILURE", JSON.stringify({
          handler:"engagement",update_id:update.update_id,error:normalizeError(error)
        }));
      }
    }
    let handledByExtended=handledByEngagement;
    if(!handledByExtended) {
      try { handledByExtended=await handleExtendedUpdate(update, runtimeEnv); }
      catch(error) {
        console.error("ZERYNX_FEATURE_HANDLER_FAILURE", JSON.stringify({
          handler:"extended",update_id:update.update_id,error:normalizeError(error)
        }));
      }
    }
    let handledByFeature=handledByExtended;
    if(!handledByFeature) {
      try { handledByFeature=await handleFeatureUpdate(update, runtimeEnv, request.url); }
      catch(error) {
        console.error("ZERYNX_FEATURE_HANDLER_FAILURE", JSON.stringify({
          handler:"features",update_id:update.update_id,error:normalizeError(error)
        }));
      }
    }
    if (!handledByFeature) { stage = "legacy_dispatch"; await dispatchLegacyUpdate(update, runtimeEnv, ctx); }
    stage = "after_legacy_dispatch";
    try { await afterLegacyDispatch(update, runtimeEnv); }
    catch(error) {
      console.error("ZERYNX_WEBHOOK_DEGRADED", JSON.stringify({
        stage:"after_legacy_dispatch",update_id:update.update_id,error:normalizeError(error)
      }));
    }
    stage = "mark_update_done";
    try { await markUpdateDone(env.DB,update.update_id,""); }
    catch(error) {
      console.error("ZERYNX_WEBHOOK_DEGRADED", JSON.stringify({
        stage:"mark_update_done",update_id:update.update_id,error:normalizeError(error)
      }));
    }
    return response("OK", 200, { "x-request-id": requestId });
  } catch (error) {
    const normalized = normalizeError(error);
    console.error("ZERYNX_WEBHOOK_STAGE_FAILURE", JSON.stringify({
      stage, update_id: update.update_id, request_id: requestId, error: normalized
    }));
    const messageText=String(normalized.message||"Update failed").slice(0,1000);
    const pressureSettings=await runtimeSettings(env.DB).catch(()=>({pressure_control_enabled:1}));
    const transientInfrastructureFailure=/database|\bD1\b|\bSQL\b|timeout|overload|\b429\b|fetch failed|service unavailable|workers ai.*(?:5\d\d|timeout|overload|internal error)|telegram .*?(?:5\d\d|\b429\b|timeout|network|temporar)/i.test(messageText);
    if(pressureSettings.pressure_control_enabled!==0 && transientInfrastructureFailure){
      await notePressure(runtimeEnv,"integration_failure",Math.floor(Date.now()/1000)+180,{error:messageText.slice(0,180)});
    }
    await retryTransient(()=>env.DB.prepare(
      "UPDATE zerynx_telegram_updates SET status='failed',lease_until=0,last_error=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE update_id=?"
    ).bind(messageText, update.update_id).run(),{attempts:2}).catch(() => {});
    throw error;
  }
}

export default {
  async fetch(request, env, ctx) {
    const requestId = makeRequestId();
    try {
      return await handleRequest(request, env, ctx, requestId);
    } catch (error) {
      const normalized = normalizeError(error);
      try {
        const logTask = reportError(env, {
          requestId,
          source: "fetch",
          error: normalized,
          details: { method: request.method, path: new URL(request.url).pathname }
        });
        if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(logTask);
        else await logTask;
      } catch {}
      const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
      return response(status === 500 ? "Internal Server Error" : normalized.message, status, {
        "x-request-id": requestId,
        ...(status === 500 ? { "retry-after": "15" } : {})
      });
    }
  },

  async scheduled(controller, env) {
    const requestId = makeRequestId();
    try {
      console.log("ZERYNX_CRON_TICK", JSON.stringify({
        request_id: requestId,
        cron: controller?.cron || null,
        scheduled_time: controller?.scheduledTime || null
      }));
      await runScheduledContent(env, controller);
      await env.DB?.prepare("DELETE FROM zerynx_runtime_buckets WHERE bucket_start<?").bind(Math.floor(Date.now()/60000)*60-86400).run().catch(()=>{});
      // Keep webhook idempotency records for 7 days, then prune in bounded batches.
      // Expired leases are eligible too; active processing leases are never removed.
      await env.DB?.prepare("DELETE FROM zerynx_telegram_updates WHERE update_id IN (SELECT update_id FROM zerynx_telegram_updates WHERE (status!='processing' OR lease_until<?) AND updated_at<? LIMIT 10000)").bind(Math.floor(Date.now()/1000),new Date(Date.now()-7*86400000).toISOString()).run().catch(()=>{});
      // D1-backed BOT_STATE is only a fallback when a real KV binding is absent.
      // Remove expired temporary state without touching permanent keys (expires_at IS NULL).
      await env.DB?.prepare("DELETE FROM zerynx_kv_state WHERE key IN (SELECT key FROM zerynx_kv_state WHERE expires_at IS NOT NULL AND expires_at>0 AND expires_at<=? LIMIT 10000)").bind(Math.floor(Date.now()/1000)).run().catch(()=>{});
      await env.DB?.prepare("DELETE FROM zerynx_vpn_request_events WHERE created_at<?").bind(Math.floor(Date.now()/1000)-86400).run().catch(()=>{});
      await env.DB?.prepare("DELETE FROM zerynx_daily_request_usage WHERE usage_date<date('now','-90 days')").run().catch(()=>{});
      await env.DB?.prepare("DELETE FROM zerynx_user_activity WHERE activity_date<date('now','-90 days')").run().catch(()=>{});
      await env.DB?.prepare("DELETE FROM zerynx_mission_progress WHERE mission_date<date('now','-30 days')").run().catch(()=>{});
      await env.DB?.prepare("DELETE FROM zerynx_ai_global_usage WHERE usage_date<date('now','-30 days')").run().catch(()=>{});
      await env.DB?.prepare("DELETE FROM z36_ai_usage WHERE usage_date<date('now','-90 days')").run().catch(()=>{});
      await env.DB?.prepare("DELETE FROM zerynx_daily_content_runs WHERE run_date<date('now','-90 days')").run().catch(()=>{});
    } catch (error) {
      await reportError(env, { requestId, source: "scheduled", error: normalizeError(error) });
    }
  }
};
