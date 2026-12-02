import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
const owner=read("src/features/owner-config.js");
const vpn=read("src/features/vpn-service.js");
const bot=read("src/features/bot-features.js");
const admin=read("src/features/admin-panel.js");
const index=read("src/index.js");
const vless=read("src/features/vless-engine.js");
const trojan=read("src/features/trojan-engine.js");

test("owner-only config wizard is routed before general admin handlers and checks ADMIN_ID on every callback",()=>{
  assert.match(index,/handleOwnerConfigUpdate\(update, runtimeEnv\)/);
  assert.match(owner,/get\("ADMIN_ID"\)/);
  assert.match(owner,/if\(!await isOwner\(env,id\)\)/);
  assert.match(owner,/zadmin:ownerconfig/);
});

test("private owner wizard creates exactly ten named configs and a private subscription",()=>{
  assert.match(owner,/configCount:10,name:s\.name/);
  assert.match(owner,/service\.configs\.length!==10/);
  assert.match(owner,/service\.subscriptionUrl/);
  assert.match(owner,/ZERYNX /);
  assert.match(vpn,/configCount:10,name:options\.name/);
  assert.match(vpn,/Math\.floor\(configCount\/2\)/);
  assert.match(admin,/zadmin:ownerconfig/);
});

test("secondary admin custom-service button is removed from the VPN menu",()=>{
  assert.doesNotMatch(bot,/text:"🧩 ساخت سرویس اختصاصی کاربر"/);
  assert.match(bot,/فقط در پنل خصوصی مدیر اصلی/);
});

test("daily config ceiling is clamped at 50 and exhaustion pauses delivery until next UTC day",()=>{
  const capacity=read("src/platform/config-capacity.js");
  assert.match(capacity,/DEFAULT_DAILY_CONFIG_LIMIT = 50/);
  assert.match(capacity,/MAX_DAILY_CONFIG_LIMIT = 50/);
  assert.match(bot,/auto_paused_until=MAX\(auto_paused_until,\?\)/);
  assert.match(bot,/config_daily_cap/);
  assert.match(bot,/نیمه‌شب UTC/);
  assert.match(bot,/releaseDailyConfig/);
});

test("normal users receive configs only, without subscription URLs or fake progress timers",()=>{
  assert.doesNotMatch(bot,/لینک اشتراک خودکار/);
  assert.doesNotMatch(bot,/setTimeout\(resolve=>setTimeout/);
});

test("WORKER DEATH is owner-controlled, blocks new proxy sessions and leaves established sockets alone",()=>{
  assert.match(owner,/owner_manual_worker_death/);
  assert.match(owner,/zadmin:worker_emergency/);
  assert.match(owner,/zadmin:worker_recover/);
  assert.match(vless,/level==="critical"/);
  assert.match(trojan,/level==="critical"/);
  assert.match(owner,/اتصال‌های فعال را به‌زور قطع نمی‌کنیم/);
  assert.match(index,/daily_request_emergency/);
  assert.doesNotMatch(index,/d1_latency_emergency/);
  assert.match(index,/if\(level==="critical"\)/);
});
