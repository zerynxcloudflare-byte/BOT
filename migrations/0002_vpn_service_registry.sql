-- Additive VPN registry. Does not modify users, balances, roles or existing service records.
CREATE TABLE IF NOT EXISTS zerynx_vpn_services (
  telegram_id TEXT PRIMARY KEY,
  panel_user_id TEXT,
  expires_at INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'failed' CHECK(status IN ('provisioning','active','reconcile','failed')),
  request_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_zerynx_vpn_services_status_expiry
  ON zerynx_vpn_services(status, expires_at);

CREATE TABLE IF NOT EXISTS zerynx_vpn_control (id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)), max_per_hour INTEGER NOT NULL DEFAULT 30 CHECK(max_per_hour BETWEEN 1 AND 500), paused_until INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);
INSERT OR IGNORE INTO zerynx_vpn_control(id,enabled,max_per_hour,paused_until,updated_at) VALUES(1,1,30,0,unixepoch());
CREATE TABLE IF NOT EXISTS zerynx_vpn_request_events (request_key TEXT PRIMARY KEY, telegram_id TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_zerynx_vpn_request_events_created ON zerynx_vpn_request_events(created_at);
