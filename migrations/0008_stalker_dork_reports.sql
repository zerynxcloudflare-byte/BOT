-- Expand STALKER report types to include Google Dorking without losing existing reports.
ALTER TABLE zerynx_stalker_reports RENAME TO zerynx_stalker_reports_v7;

CREATE TABLE zerynx_stalker_reports (
  report_id TEXT PRIMARY KEY,
  telegram_id TEXT NOT NULL,
  search_type TEXT NOT NULL CHECK(search_type IN ('handle','domain','ip','dork')),
  query TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('running','completed','failed','expired')),
  summary_json TEXT NOT NULL DEFAULT '{}',
  details_json TEXT NOT NULL DEFAULT '{}',
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT INTO zerynx_stalker_reports(report_id,telegram_id,search_type,query,status,summary_json,details_json,expires_at,created_at)
SELECT report_id,telegram_id,search_type,query,status,summary_json,details_json,expires_at,created_at
FROM zerynx_stalker_reports_v7;

DROP TABLE zerynx_stalker_reports_v7;

CREATE INDEX IF NOT EXISTS idx_zerynx_stalker_reports_user
ON zerynx_stalker_reports(telegram_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_zerynx_stalker_reports_expiry
ON zerynx_stalker_reports(expires_at);
