import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const indexFromFile = path => readFileSync(new URL("../"+path,import.meta.url),"utf8");

const migration=readFileSync(new URL("../migrations/0004_runtime_guard_and_engagement.sql",import.meta.url),"utf8");
const index=readFileSync(new URL("../src/index.js",import.meta.url),"utf8");
const vpn=readFileSync(new URL("../src/features/vpn-service.js",import.meta.url),"utf8");
const engagement=readFileSync(new URL("../src/features/engagement.js",import.meta.url),"utf8");
const features=readFileSync(new URL("../src/features/bot-features.js",import.meta.url),"utf8");
const extended=readFileSync(new URL("../src/features/extended-platform.js",import.meta.url),"utf8");
const docs=readFileSync(new URL("../docs/ERROR-1101.md",import.meta.url),"utf8");

test("Free-tier daily and minute request budgets have enforced hard ceilings",()=>{
  assert.match(migration,/\('daily_request_limit','100000'\)/); // legacy DB defaults are safely clamped at runtime
  assert.match(index,/DEFAULT_DAILY_REQUEST_LIMIT = 10000/);
  const capacity=indexFromFile("src/platform/config-capacity.js");
  assert.match(capacity,/DEFAULT_DAILY_CONFIG_LIMIT = 50/);
  assert.match(capacity,/MAX_DAILY_CONFIG_LIMIT = 50/);
  assert.match(index,/Math\.min\(DEFAULT_DAILY_REQUEST_LIMIT/);
  assert.match(index,/Math\.min\(20,Math\.max\(5/);
  assert.match(index,/Math\.min\(50,Math\.max\(20/);
  assert.match(index,/reserveDailyRequest/);
  assert.match(extended,/daily_request_limit/);
  assert.match(index,/handleVlessRequest/);
  assert.match(index,/url\.pathname === "\/vless"/);
  assert.match(index,/const emergency=adminActor&&emergencyControlUpdate\(update\)/);
  assert.match(index,/reserveMinuteRequest\(env\.DB,userId,minute,settings,adminActor,adminActor\)/);
  assert.match(extended,/pressure_off_blocked/);
  assert.match(extended,/n<1000\|\|n>10000/);
  assert.match(extended,/user>5\|\|global<5\|\|global>10/);
});

test("pressure warnings are informational; only explicit critical emergency pauses new VPN provisioning",()=>{
  assert.match(index,/daily_load_80_percent/);
  assert.match(index,/daily_load_moderate/);
  assert.match(index,/daily_request_emergency/);
  assert.match(index,/if\(level==="critical"\)/);
  assert.doesNotMatch(index,/d1_latency_emergency/);
  assert.doesNotMatch(index,/minute_load/);
  assert.match(index,/d1_latency/);
  assert.match(index,/auto_paused_until=MAX\(auto_paused_until,\?\)/);
  assert.match(vpn,/paused_until/);
  assert.doesNotMatch(vpn,/Number\(control\?\.auto_paused_until\|\|0\)>now/);
  assert.match(vpn,/SERVICE_QUOTA_GB = 0/);
  assert.match(vpn,/Both Worker-native protocol engines failed/);
  assert.match(vpn,/allowNativeWorkerSingle/);
  assert.match(vpn,/requestedConfigCount/);
});

test("feature flags cover the user-facing modules",()=>{
  for(const key of ["ai","wallet","daily_reward","shop","config","vpn","proxy","mines","ranking","articles","challenges","referral","qr","speed","support","missions","profile"])
    assert.match(migration,new RegExp("\\('"+key+"',1\\)"));
  assert.match(engagement,/feature_toggle/);
  assert.match(engagement,/feature_status/);
});

test("daily missions, weekly rankings and profile card are implemented",()=>{
  assert.match(engagement,/messages_3/);
  assert.match(engagement,/mines_1/);
  assert.match(engagement,/invite_1/);
  assert.match(engagement,/top_week/);
  assert.match(engagement,/کارت پروفایل ZERYNX/);
});

test("manual config wizard stores name and validity",()=>{
  assert.match(features,/config_wizard/);
  assert.match(features,/validity_hours/);
  assert.match(features,/config_daily_cap/);
  assert.match(features,/releaseDailyConfig/);
  assert.doesNotMatch(features,/لینک اشتراک خودکار/);
  assert.match(features,/display_name/);
});

test("1101 and 1102 recovery limits are documented honestly",()=>{
  assert.match(index,/UPDATE_LEASE_SECONDS = 90/);
  assert.match(index,/retry-after/);
  assert.match(docs,/cannot catch/);
  assert.match(docs,/1102/);
});

test("additive migration never changes or resets existing wallet balances",()=>{
  assert.doesNotMatch(migration,/UPDATE\s+users[\s\S]{0,300}zp_balance/i);
  assert.doesNotMatch(migration,/DELETE\s+FROM\s+users/i);
});

test("daily cap gives a dedicated tomorrow notice for config requests, including callbacks",()=>{
  assert.ok(index.includes("function isConfigRequest(update)"));
  assert.ok(index.includes('callback==="config:buy" || callback==="menu:config"'));
  assert.match(index,/سقف مجاز تولید کانفیگ امروز تکمیل شده است/);
  assert.match(index,/فردا دوباره تلاش کنید/);
  assert.match(index,/سرویس‌های فعال شما قطع نمی‌شوند/);
  assert.match(index,/answerCallbackQuery/);
});

test("minute rate limits use atomic D1 counters instead of non-atomic KV read/write",()=>{
  assert.doesNotMatch(index,/if\s*\(useKV\s*&&\s*state\)/);
  assert.match(index,/ON CONFLICT\(bucket_key,bucket_start\) DO UPDATE SET request_count=request_count\+1 WHERE request_count<\?/);
  assert.match(index,/reserveMinuteRequest\(env\.DB,userId,minute,settings,adminActor,adminActor\)/);
});

test("AI pause and missing binding are checked before consuming global or user quotas",()=>{
  const extendedAI=indexFromFile("src/features/extended-platform.js");
  const legacyAI=indexFromFile("src/legacy-bot.js");
  assert.ok(extendedAI.indexOf('setting(env,"runtime_paused",0)') < extendedAI.indexOf("INSERT INTO zerynx_ai_global_usage"));
  assert.ok(extendedAI.indexOf("if(mode===\"ai\" && !env.Cyber_AI)") < extendedAI.indexOf("INSERT INTO zerynx_ai_global_usage"));
  const reply=legacyAI.slice(legacyAI.indexOf("async function aiReply"),legacyAI.indexOf("\nasync function handleMessage"));
  assert.ok(reply.indexOf("if(!env.Cyber_AI)") < reply.indexOf("INSERT INTO z36_ai_usage"));
});

test("support staff can inspect, close and reopen tickets; closed tickets cannot be replied to",()=>{
  assert.match(features,/ticket_(close|reopen|show)/);
  assert.match(features,/ticket\.status===\"closed\"/);
  assert.match(features,/WHERE id=\? AND status!='closed'/);
  assert.match(features,/ticket\.chat_id\|\|ticket\.telegram_id/);
});


test("manual config publication is immediate and stop switches apply to both modes",()=>{
  assert.match(features,/VALUES\(1,\?,1,1,\?,\?,\?\)/);
  assert.match(features,/is_active=1,version=zerynx_config\.version\+1/);
  assert.match(features,/if\(Number\(vpnFeature\?\.enabled\?\?1\)===0\)/);
  assert.match(features,/if\(enabledRow\?\.value==="0"\)/);
  assert.match(features,/vpnEnabled\?\.value==="0"/);
  assert.match(features,/data==="config:buy"/);
});

test("Mines uses D1 as the authoritative game state and conditional updates",()=>{
  const legacy=indexFromFile("src/legacy-bot.js");
  assert.match(legacy,/SELECT status,state_json FROM zerynx_mines_wagers WHERE game_id=\? AND telegram_id=\?/);
  assert.match(legacy,/status='active' AND state_json=\?/);
  assert.match(legacy,/MINES_ACTIVE_STATE_READ_FAILED/);
  assert.match(legacy,/text === 'مین'.*بازی در گروه شروع نمی‌شود/);
  assert.match(legacy,/SET_ADMIN/);
});
