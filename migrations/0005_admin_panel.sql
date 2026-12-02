CREATE TABLE IF NOT EXISTS zerynx_admin_user_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id TEXT NOT NULL,
  note TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_zerynx_admin_user_notes_user
  ON zerynx_admin_user_notes(telegram_id,id DESC);

CREATE TABLE IF NOT EXISTS zerynx_broadcast_campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running','paused','completed','cancelled','failed')),
  audience_count INTEGER NOT NULL DEFAULT 0 CHECK(audience_count >= 0),
  success_count INTEGER NOT NULL DEFAULT 0 CHECK(success_count >= 0),
  failed_count INTEGER NOT NULL DEFAULT 0 CHECK(failed_count >= 0),
  source_chat_id TEXT NOT NULL DEFAULT '',
  source_message_id INTEGER,
  content_type TEXT NOT NULL DEFAULT 'text',
  button_json TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at TEXT,
  last_error TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_zerynx_broadcast_campaigns_started
  ON zerynx_broadcast_campaigns(started_at DESC);
