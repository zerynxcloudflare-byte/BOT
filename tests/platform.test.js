import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migration = readFileSync(new URL("../migrations/0001_platform_bootstrap.sql", import.meta.url), "utf8");
const legacy = readFileSync(new URL("../src/legacy-bot.js", import.meta.url), "utf8");
const index = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
const features = readFileSync(new URL("../src/features/bot-features.js", import.meta.url), "utf8");

test("migration creates the wallet table only when absent with legacy default", () => {
  assert.match(migration, /CREATE TABLE IF NOT EXISTS users\s*\(/i);
  assert.match(migration, /zp_balance INTEGER NOT NULL DEFAULT 50000/i);
});

test("migration never resets, zeroes, or deletes wallet balances", () => {
  assert.doesNotMatch(migration, /UPDATE\s+users[\s\S]{0,500}zp_balance/i);
  assert.doesNotMatch(migration, /DELETE\s+FROM\s+users/i);
  assert.doesNotMatch(migration, /UPDATE\s+users\s+SET\s+zp_balance\s*=\s*0/i);
});

test("migration includes platform tables needed by runtime", () => {
  for (const table of [
    "zerynx_kv_state", "zerynx_telegram_updates", "zerynx_config",
    "zerynx_config_deliveries", "zerynx_referrals", "zerynx_channels",
    "zerynx_admin_roles", "zerynx_bans", "zerynx_discount_rules",
    "zerynx_news_sources", "zerynx_news_items", "zerynx_update_notices",
    "zerynx_app_settings"
  ]) {
    assert.match(migration, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`));
  }
});

test("Mines supports paid wagers, safe-cell multiplier, confirmation and cashout", () => {
  assert.match(legacy, /callback_data:\s*'menu:mines'/);
  assert.match(legacy, /MINES_GAME:/);
  assert.match(legacy, /MIN_MINES_BET = 10000/);
  assert.match(legacy, /MINES_MULTIPLIER = 1\.6/);
  assert.match(legacy, /mine:confirm:/);
  assert.match(legacy, /mine:cancel:/);
  assert.match(legacy, /mine:cashout:/);
  assert.match(legacy, /zerynx_mines_wagers/);
  assert.match(legacy, /crypto\.getRandomValues/);
  assert.match(legacy, /mines:payout:/);
  assert.doesNotMatch(legacy, /این بازی رایگان است؛ هیچ ZP یا موجودی‌ای شرط‌بندی نمی‌شود/);
});

test("Black Pass and Courses are removed from active navigation", () => {
  assert.match(legacy, /Black Pass به‌طور کامل از قابلیت‌های ربات حذف شده است/);
  assert.doesNotMatch(legacy, /callback_data:\s*'z36admin:courses'/);
  assert.doesNotMatch(legacy, /callback_data:\s*'menu:courses'/);
});

test("worker uses legacy dispatcher, update idempotency and feature routes", () => {
  assert.match(index, /dispatchLegacyUpdate/);
  assert.match(index, /claimUpdate/);
  assert.match(index, /handleFeatureUpdate/);
  assert.match(index, /handleSpeedTestRequest/);
});

test("config fee is fixed at 20000 ZP and referrals are one-invitee-only", () => {
  assert.match(features, /const CONFIG_PRICE = 20000/);
  assert.match(migration, /invitee_id TEXT PRIMARY KEY/);
});
