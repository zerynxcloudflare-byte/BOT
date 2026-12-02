-- Independent, atomic daily cap for newly issued VPN/config deliveries.
-- This counter is intentionally separate from Telegram webhook request limits.
CREATE TABLE IF NOT EXISTS zerynx_config_daily_events (
  request_key TEXT PRIMARY KEY,
  usage_date TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_zerynx_config_daily_events_date
  ON zerynx_config_daily_events(usage_date);

-- Admin-adjustable daily issuance ceiling, hard-clamped in application code.
CREATE TABLE IF NOT EXISTS zerynx_config_capacity (
  id INTEGER PRIMARY KEY CHECK(id=1),
  daily_limit INTEGER NOT NULL DEFAULT 1000 CHECK(daily_limit BETWEEN 1 AND 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
INSERT OR IGNORE INTO zerynx_config_capacity(id,daily_limit,updated_at)
VALUES(1,1000,unixepoch());
