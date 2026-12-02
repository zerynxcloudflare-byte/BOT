-- ZERYNX STALKER: idempotent refund guard.
CREATE TABLE IF NOT EXISTS zerynx_stalker_refunds (
  refund_key TEXT PRIMARY KEY,
  telegram_id TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount > 0),
  reference_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- ZERYNX STALKER reports and source provenance.
CREATE TABLE IF NOT EXISTS zerynx_stalker_reports (
  report_id TEXT PRIMARY KEY,
  telegram_id TEXT NOT NULL,
  search_type TEXT NOT NULL CHECK(search_type IN ('handle','domain','ip')),
  query TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('running','completed','failed','expired')),
  summary_json TEXT NOT NULL DEFAULT '{}',
  details_json TEXT NOT NULL DEFAULT '{}',
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_zerynx_stalker_reports_user ON zerynx_stalker_reports(telegram_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_zerynx_stalker_reports_expiry ON zerynx_stalker_reports(expires_at);
INSERT OR IGNORE INTO zerynx_feature_flags(feature_key,enabled) VALUES ('stalker',1);
