-- ZERYNX MINES wager ledger. Additive; existing balances are preserved.
CREATE TABLE IF NOT EXISTS zerynx_mines_wagers (
  game_id TEXT PRIMARY KEY,
  telegram_id TEXT NOT NULL,
  stake INTEGER NOT NULL CHECK(stake >= 10000),
  payout INTEGER NOT NULL DEFAULT 0 CHECK(payout >= 0),
  safe_count INTEGER NOT NULL DEFAULT 0 CHECK(safe_count >= 0),
  state_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK(status IN ('active','cashed_out','lost','refunded')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_zerynx_mines_wagers_user ON zerynx_mines_wagers(telegram_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_zerynx_mines_wagers_status ON zerynx_mines_wagers(status,created_at);
