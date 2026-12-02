-- ZERYNX extended operations: additive only; never touches wallet balances or admin rows.
CREATE TABLE IF NOT EXISTS zerynx_runtime_buckets (
  bucket_key TEXT NOT NULL,
  bucket_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK(request_count >= 0),
  PRIMARY KEY(bucket_key,bucket_start)
);
CREATE INDEX IF NOT EXISTS idx_zerynx_runtime_buckets_start ON zerynx_runtime_buckets(bucket_start);
CREATE TABLE IF NOT EXISTS zerynx_daily_content_runs (
  run_date TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK(status IN ('running','done','failed')),
  articles_created INTEGER NOT NULL DEFAULT 0,
  challenge_id INTEGER,
  last_error TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS zerynx_ai_global_usage (
  usage_date TEXT PRIMARY KEY,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK(request_count >= 0)
);
CREATE TABLE IF NOT EXISTS zerynx_free_proxy_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  delivered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(telegram_id,product_id)
);
CREATE INDEX IF NOT EXISTS idx_zerynx_free_proxy_product ON zerynx_free_proxy_deliveries(product_id);
INSERT OR IGNORE INTO z36_settings(key,value) VALUES
 ('ai_daily_limit','20'),
 ('runtime_user_per_minute','20'),
 ('runtime_global_per_minute','300'),
 ('runtime_paused','0'),
 ('ai_global_daily_limit','5000');
INSERT OR IGNORE INTO zerynx_app_settings(key,value) VALUES ('referral_reward','5000000');
