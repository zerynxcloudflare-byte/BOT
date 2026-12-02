import test from "node:test";
import assert from "node:assert/strict";
import { hasPermission, permissionForAdminAction } from "../src/features/admin-panel.js";
import { hasAdminPermission } from "../src/legacy-bot.js";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/features/admin-panel.js", import.meta.url), "utf8");
const index = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
const legacy = readFileSync(new URL("../src/legacy-bot.js", import.meta.url), "utf8");
const featureSource = readFileSync(new URL("../src/features/bot-features.js", import.meta.url), "utf8");
const extendedSource = readFileSync(new URL("../src/features/extended-platform.js", import.meta.url), "utf8");
const migration = readFileSync(new URL("../migrations/0005_admin_panel.sql", import.meta.url), "utf8");

test("admin panel is routed before existing feature handlers", () => {
  assert.match(index, /handleAdminPanelUpdate\(update, runtimeEnv\)/);
  assert.ok(index.indexOf("handleAdminPanelUpdate(update, runtimeEnv)") < index.indexOf("handleEngagementUpdate(update, runtimeEnv)"));
  assert.match(index, /if \(!handledByEngagement\)\s*\{\s*try \{ handledByEngagement=await handleEngagementUpdate/);
});

test("admin callbacks are namespaced and server-authorized", () => {
  assert.match(source, /startsWith\("zadmin:"\)/);
  assert.match(source, /roleFor\(env,id\)/);
  assert.match(source, /canManage\(env,id\)/);
});

test("wallet adjustments require a confirmation and use an atomic D1 batch", () => {
  assert.match(source, /step = "confirm"/);
  assert.match(source, /env\.DB\.batch\(\[update,insert\]\)/);
  assert.match(source, /INSERT INTO z36_ledger/);
  assert.match(source, /idempotency_key/);
});

test("admin panel contains no destructive schema or user reset operations", () => {
  assert.doesNotMatch(source, /DROP TABLE|DELETE\s+FROM\s+users/i);
});

test("admin permission checks enforce least privilege and explicit grants", () => {
  assert.equal(hasPermission({ role: "superadmin", permissions_json: "[]", is_owner:true }, "wallet"), true);
  assert.equal(hasPermission({ role: "superadmin", permissions_json: "[]" }, "wallet"), false);
  assert.equal(hasPermission({ role: "admin", permissions_json: JSON.stringify(["*"]) }, "wallet"), true);
  assert.equal(hasPermission({ role: "support", permissions_json: JSON.stringify(["users","support"]) }, "support"), true);
  assert.equal(hasPermission({ role: "support", permissions_json: JSON.stringify(["users","support"]) }, "wallet"), false);
  assert.equal(hasPermission({ role: "content", permissions_json: JSON.stringify(["articles","challenges"]) }, "channels"), false);
  assert.equal(hasPermission(null, "dashboard"), false);
});

test("admin home exposes the full button menu and a role-aware root entry", () => {
  const start=source.indexOf("function mainMenu()");
  const end=source.indexOf("async function controlCenterMenu",start);
  const menu=source.slice(start,end);
  assert.equal((menu.match(/"(?:zadmin|admin):[^"]+"/g)||[]).length,19);
  for (const callback of [
    "zadmin:dashboard", "zadmin:users:0", "zadmin:wallet", "zadmin:admins",
    "admin:broadcast", "zadmin:ai", "zadmin:content", "zadmin:settings",
    "zadmin:channels", "zadmin:qr", "zadmin:logs",
    "zadmin:capacity", "zadmin:ranking", "zadmin:support", "zadmin:commerce",
    "zadmin:direct", "zadmin:vpnusers:0", "zadmin:vpn"
  ]) assert.ok(menu.includes(callback), "missing admin menu callback: " + callback);
  assert.ok(!menu.includes("سایر ابزارها"), "legacy other-tools submenu must not appear on the main menu");
  assert.ok(source.includes('["menu:admin", "admin:home", "admin:extended"].includes(callbackData)'));
  assert.ok(source.includes('if (!entryRole || (entryRole.is_active !== undefined && Number(entryRole.is_active) !== 1) || !(await canManage(env,id)))'));
});

test("channel, support, content and role-management callbacks have real handlers", () => {
  for (const action of [
    'action === "channels"', 'action === "channeladd"', 'action === "channeltoggle"',
    'action === "channelurl"', 'action === "channelremoveconfirm"', 'action === "support"',
    'action === "supportticket"', 'action === "supportreply"', 'action === "articlelist"',
    'action === "articlecreate"', 'action === "articlepublish"', 'action === "challengelist"',
    'action === "challengepublish"', 'action === "adminadd"', 'action === "adminrole"',
    'action === "adminperm"', 'action === "adminremoveconfirm"'
  ]) assert.ok(source.includes(action), "missing handler: " + action);
  assert.doesNotMatch(source, /افزودن\/ویرایش نقش در مرحله بعدی/);
});

test("AI controls and allowlisted settings are wired to persistent D1 state", () => {
  assert.ok(source.includes('action === "ai"'));
  assert.ok(source.includes('action === "settings"'));
  assert.ok(source.includes('action === "setting"'));
  assert.ok(source.includes('action === "settingtoggle"'));
  assert.ok(source.includes('INSERT INTO z36_settings(key,value)'));
  assert.ok(source.includes('ZADMIN_SETTING_TARGET:'));
  assert.ok(source.includes('const EDITABLE_SETTINGS = ['));
  assert.match(source, /runtime_paused/);
  assert.match(source, /pressure_control_enabled/);
});

test("support and content roles are permission-limited but have working button workflows", () => {
  assert.equal(hasPermission({ role: "support", permissions_json: JSON.stringify(["users","support"]) }, "support"), true);
  assert.equal(hasPermission({ role: "support", permissions_json: JSON.stringify(["users","support"]) }, "admins"), false);
  assert.equal(hasPermission({ role: "content", permissions_json: JSON.stringify(["articles","challenges"]) }, "articles"), true);
  assert.equal(hasPermission({ role: "content", permissions_json: JSON.stringify(["articles","challenges"]) }, "wallet"), false);
  assert.ok(source.includes('action === "direct"'));
  assert.ok(source.includes('action === "supportreply"'));
  assert.ok(source.includes('action === "articlecreate"'));
  assert.ok(source.includes('action === "challengepublish"'));
});

test("free offer can be configured in the admin panel and delivered with a 15-second progress flow", () => {
  assert.ok(source.includes('action === "freeoffer"'));
  assert.ok(source.includes('action === "freeofferedit"'));
  assert.ok(source.includes('action === "freeoffertoggle"'));
  assert.ok(source.includes("free_offer_text"));
  assert.ok(source.includes("free_offer_enabled"));
  assert.ok(source.includes("zadmin:freeoffer"));
  assert.ok(featureSource.includes('data==="menu:free_offer"'));
  assert.ok(featureSource.includes("setTimeout(resolve,3000)"));
  assert.ok(featureSource.includes("FREE_OFFER_COOLDOWN:"));
});

test("admin notes and wallet reset are persisted and protected", () => {
  assert.ok(migration.includes("CREATE TABLE IF NOT EXISTS zerynx_admin_user_notes"));
  assert.ok(source.includes("INSERT INTO zerynx_admin_user_notes"));
  assert.ok(source.includes("zadmin:notes:"));
  assert.ok(source.includes("zadmin:balance:resetconfirm"));
  assert.ok(source.includes("wallet_reset"));
  assert.match(source, /action === "balance" && data\[2\] === "resetconfirm"/);
  assert.doesNotMatch(migration, /DROP TABLE|DELETE FROM users|UPDATE users/i);
});

test("broadcast campaigns persist progress and support pause, resume and cancellation", () => {
  assert.ok(migration.includes("CREATE TABLE IF NOT EXISTS zerynx_broadcast_campaigns"));
  assert.ok(legacy.includes("INSERT INTO zerynx_broadcast_campaigns"));
  assert.ok(legacy.includes("admin:broadcast_pause"));
  assert.ok(legacy.includes("admin:broadcast_resume"));
  assert.ok(legacy.includes("admin:broadcast_cancel"));
  assert.ok(legacy.includes("reply_markup:replyMarkup"));
  assert.ok(source.includes("zerynx_broadcast_campaigns"));
});

test("Worker pressure automatically pauses expensive AI work and resumes after TTL", () => {
  assert.ok(index.includes('AUTO_AI_PAUSE_UNTIL'));
  assert.ok(extendedSource.includes('autoAiPauseUntil>Math.floor(Date.now()/1000)'));
  assert.ok(extendedSource.includes('delete("AUTO_AI_PAUSE_UNTIL")'));
});

test("support, order and static help details are editable from settings and used in user menus", () => {
  assert.ok(source.includes('APP_SETTINGS_FIELDS'));
  assert.ok(source.includes('action === "appsetting"'));
  assert.ok(source.includes('mode === "app_setting_value"'));
  assert.ok(legacy.includes("key='support_username'"));
  assert.ok(legacy.includes("key='order_url'"));
  assert.ok(legacy.includes("key='help_static_text'"));
});

test("user bans collect a reason and require confirmation before changing status", () => {
  assert.ok(source.includes('mode === "ban_reason"'));
  assert.ok(source.includes('zadmin:banconfirm'));
  assert.ok(source.includes('pending.reason||"بدون توضیح"'));
  assert.ok(source.includes('hasPermission(role,"users")'));
});

test("admin inline keyboard sends Telegram native blue, green and red button styles", () => {
  assert.match(source, /function buttonStyle\(text,data\)/);
  assert.match(source, /return "danger"/);
  assert.match(source, /return "success"/);
  assert.match(source, /return "primary"/);
  assert.match(source, /style: buttonStyle\(text,data\)/);
  assert.match(source, /zadmin:ownerconfig/);
  assert.match(source, /pressureEnabled\?\s*"🔴 خاموش‌کردن کنترل فشار":"🟢 روشن‌کردن کنترل فشار"/);
  assert.match(source, /x\.is_active\?"🟢 ":"🔴 "/);
});


test("legacy admin callbacks and active wizards enforce granular permissions", async () => {
  const makeEnv = (root, role) => ({
    BOT_STATE: { get: async key => key === "ADMIN_ID" ? root : null },
    DB: { prepare: () => ({ bind: () => ({ first: async () => role }) }) }
  });
  assert.equal(await hasAdminPermission(makeEnv("100", null), "100", "wallet"), true);
  assert.equal(await hasAdminPermission(makeEnv(null, {role:"support",permissions_json:'["users","support"]',is_active:1}), "200", "support"), true);
  assert.equal(await hasAdminPermission(makeEnv(null, {role:"support",permissions_json:'["users","support"]',is_active:1}), "200", "broadcast"), false);
  assert.equal(await hasAdminPermission(makeEnv(null, {role:"content",permissions_json:'["articles","challenges"]',is_active:1}), "300", "articles"), true);
  assert.equal(await hasAdminPermission(makeEnv(null, {role:"content",permissions_json:'["articles","challenges"]',is_active:1}), "300", "wallet"), false);
  assert.equal(await hasAdminPermission(makeEnv(null, {role:"support",permissions_json:'["support"]',is_active:0}), "400", "support"), false);
  assert.match(legacy, /legacyCallbackPermission\(env,q\.from\.id,data\)/);
  assert.match(legacy, /hasAdminPermission\(env,u\.id,permission\)/);
});


test("admin callback routing uses explicit permissions and rejects unknown actions", () => {
  assert.equal(permissionForAdminAction("content"), "articles");
  assert.equal(permissionForAdminAction("ban"), "users");
  assert.equal(permissionForAdminAction("banconfirm"), "users");
  assert.equal(permissionForAdminAction("balance"), "wallet");
  assert.equal(permissionForAdminAction("adminrole"), "admins");
  assert.equal(permissionForAdminAction("supportreply"), "support");
  assert.equal(permissionForAdminAction("home"), null);
  assert.equal(permissionForAdminAction("control"), null);
  assert.equal(permissionForAdminAction("bancancel"), null);
  assert.equal(permissionForAdminAction("unregistered-route"), undefined);
  assert.match(source, /requiredPermission===undefined/);
});

test("primary owner alone manages roles while scoped admins use granted features", () => {
  assert.match(source, /const root = await rootId\(env\);\s*return Boolean\(root && String\(root\) === String\(id\)\);/);
  assert.match(source, /role\.role === "superadmin" && role\.is_owner === true/);
  assert.match(legacy, /return role\?\.role === 'admin';/);
  assert.match(index, /return role\?\.role==="admin";/);
  assert.match(source, /admin_add_id.*canManage/);
  assert.match(source, /pendingRaw&&!hasPermission\(role,"wallet"\)/);
  assert.match(source, /if \(!hasPermission\(role,"wallet"\)\)/);
  assert.match(legacy, /async function hasAdminPanelAccess/);
  assert.match(legacy, /keyboard\(await hasAdminPanelAccess\(env, user.id\)\)/);
});

test("primary owner alone can operate every admin panel section and issue dedicated VPN", () => {
  assert.match(source, /if \(!role \|\| \(role\.is_active !== undefined && Number\(role\.is_active\) !== 1\) \|\| !\(await canManage\(env,id\)\)\)/);
  assert.match(source, /if \(!\(await canManage\(env,id\)\)\) return false;/);
  assert.match(source, /owner_config_target/);
  assert.match(source, /mode === "owner_config_days"/);
  assert.match(source, /days<0\|\|days>3650/);
  assert.match(source, /createAdminVlessService\(env,String\(target\),days,0,0,\{configCount:10,name:"ZERYNX-OWNER"\}\)/);
  assert.doesNotMatch(source, /if\(existing\?\.status==="active"\) await disableVpnService\(env,target\)/);
  assert.match(featureSource, /if\(await rootAdmin\(env,userId\)\) return true;/);
  assert.equal((featureSource.match(/adminBuyer=await rootAdmin\(env,userId\)/g)||[]).length,2);
  assert.match(source, /action === "ownerconfig"/);
  assert.match(source, /"قطع دسترسی کانفیگ"/);
  assert.match(source, /"وصل‌کردن کانفیگ"/);
  assert.match(source, /"حذف کانفیگ فعال"/);
  assert.doesNotMatch(source, /"⛔ قطع دسترسی کانفیگ"|"🟢 وصل‌کردن کانفیگ"|"🗑 حذف کانفیگ فعال"/);
});
