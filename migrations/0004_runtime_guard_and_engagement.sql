-- Additive runtime safety, feature controls, activity, and daily missions.
-- Existing balances, users, VPN services and config records are preserved.
CREATE TABLE IF NOT EXISTS z36_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
ALTER TABLE zerynx_vpn_control ADD COLUMN auto_paused_until INTEGER NOT NULL DEFAULT 0;
ALTER TABLE zerynx_config ADD COLUMN display_name TEXT NOT NULL DEFAULT 'ZERYNX CONFIG';
ALTER TABLE zerynx_config ADD COLUMN validity_hours INTEGER NOT NULL DEFAULT 48;

CREATE TABLE IF NOT EXISTS zerynx_daily_request_usage (
  usage_date TEXT PRIMARY KEY,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK(request_count >= 0),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS zerynx_feature_flags (
  feature_key TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS zerynx_user_activity (
  telegram_id TEXT NOT NULL,
  activity_date TEXT NOT NULL,
  messages INTEGER NOT NULL DEFAULT 0,
  ai_requests INTEGER NOT NULL DEFAULT 0,
  mines_games INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(telegram_id,activity_date)
);
CREATE INDEX IF NOT EXISTS idx_zerynx_user_activity_date ON zerynx_user_activity(activity_date,telegram_id);

CREATE TABLE IF NOT EXISTS zerynx_mission_progress (
  telegram_id TEXT NOT NULL,
  mission_date TEXT NOT NULL,
  mission_key TEXT NOT NULL,
  progress INTEGER NOT NULL DEFAULT 0 CHECK(progress >= 0),
  claimed_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(telegram_id,mission_date,mission_key)
);
CREATE INDEX IF NOT EXISTS idx_zerynx_mission_date ON zerynx_mission_progress(mission_date,telegram_id);

CREATE TABLE IF NOT EXISTS zerynx_mines_results_v36 (
  game_id TEXT PRIMARY KEY,
  telegram_id TEXT NOT NULL,
  safe_count INTEGER NOT NULL DEFAULT 0,
  result TEXT NOT NULL CHECK(result IN ('win','loss')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT OR IGNORE INTO zerynx_feature_flags(feature_key,enabled) VALUES
 ('ai',1),('wallet',1),('daily_reward',1),('shop',1),('config',1),('vpn',1),
 ('proxy',1),('mines',1),('ranking',1),('articles',1),('challenges',1),
 ('referral',1),('qr',1),('speed',1),('support',1),('missions',1),('profile',1);

INSERT OR IGNORE INTO z36_settings(key,value) VALUES
 ('daily_request_limit','100000'),
 ('pressure_control_enabled','1'),
 ('pressure_minute_percent','80'),
 ('pressure_db_latency_ms','500'),
 ('runtime_user_per_minute','20'),
 ('runtime_global_per_minute','300');
