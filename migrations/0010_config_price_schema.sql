-- Align fresh and upgraded databases with the 20,000 ZP config price.
-- Historical delivery amounts are preserved; the schema only enforces positive amounts.
ALTER TABLE zerynx_config_deliveries RENAME TO zerynx_config_deliveries_v9;

CREATE TABLE zerynx_config_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id TEXT NOT NULL,
  config_version INTEGER NOT NULL,
  config_snapshot TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL DEFAULT 20000 CHECK(amount > 0),
  request_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','delivered','refunded','failed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT INTO zerynx_config_deliveries
  (id,telegram_id,config_version,config_snapshot,amount,request_key,status,created_at)
SELECT id,telegram_id,config_version,config_snapshot,amount,request_key,status,created_at
FROM zerynx_config_deliveries_v9;

DROP TABLE zerynx_config_deliveries_v9;
