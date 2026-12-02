-- ZERYNX Bot Platform: additive, balance-preserving bootstrap.
-- Existing rows are never reset, deleted, or rewritten by this migration.
-- In particular, users.zp_balance is never updated here. Existing wallet balances survive.
-- If users is absent, the legacy-compatible default balance for new accounts is 50000 ZP.
CREATE TABLE IF NOT EXISTS game_history ( id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_id TEXT NOT NULL, player_choice TEXT NOT NULL CHECK (player_choice IN ('rock', 'paper', 'scissors')), bot_choice TEXT NOT NULL CHECK (bot_choice IN ('rock', 'paper', 'scissors')), result TEXT NOT NULL CHECK (result IN ('win', 'loss', 'draw')), points_awarded INTEGER NOT NULL DEFAULT 0 CHECK (points_awarded IN (0, 1)), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), FOREIGN KEY (telegram_id) REFERENCES users(telegram_id) );

CREATE TABLE IF NOT EXISTS group_reward_cooldowns ( telegram_id TEXT PRIMARY KEY, last_claim_at INTEGER NOT NULL );

CREATE TABLE IF NOT EXISTS rps_history_v35 (id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_id TEXT NOT NULL, player_choice TEXT NOT NULL, bot_choice TEXT NOT NULL, result TEXT NOT NULL CHECK(result IN ('win','loss','draw')), points_earned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS shop_products ( id TEXT PRIMARY KEY, name TEXT NOT NULL, price INTEGER NOT NULL CHECK(price > 0), description TEXT NOT NULL DEFAULT '', delivery_text TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS shop_products_v34 ( id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 120), price INTEGER NOT NULL CHECK(price > 0), description TEXT NOT NULL DEFAULT '', delivery_file_id TEXT, delivery_file_type TEXT CHECK(delivery_file_type IS NULL OR delivery_file_type IN ('photo','document')), is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)), created_by TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), delivery_text TEXT NOT NULL DEFAULT '', CHECK ((delivery_file_id IS NULL AND delivery_file_type IS NULL) OR (delivery_file_id IS NOT NULL AND delivery_file_type IS NOT NULL)) );

CREATE TABLE IF NOT EXISTS shop_purchases ( purchase_id TEXT PRIMARY KEY, telegram_id TEXT NOT NULL, product_id TEXT NOT NULL, product_name TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount > 0), status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','completed','failed')), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS shop_purchases_v34 ( id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_id TEXT NOT NULL, product_id TEXT NOT NULL, product_name TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount > 0), status TEXT NOT NULL DEFAULT 'paid' CHECK(status IN ('paid','delivered','delivery_issue')), request_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS tickets ( id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_id TEXT NOT NULL, chat_id TEXT NOT NULL, category TEXT NOT NULL CHECK (category IN ('support', 'website_order')), details TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'closed')), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) );

CREATE TABLE IF NOT EXISTS users ( telegram_id TEXT PRIMARY KEY, username TEXT, first_name TEXT, points INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, losses INTEGER NOT NULL DEFAULT 0, draws INTEGER NOT NULL DEFAULT 0, games_played INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) , zp_balance INTEGER NOT NULL DEFAULT 50000, last_daily_claim_at TEXT);

CREATE TABLE IF NOT EXISTS z36_ai_usage ( id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_id TEXT NOT NULL, usage_date TEXT NOT NULL, request_count INTEGER NOT NULL DEFAULT 0 CHECK(request_count >= 0), UNIQUE(telegram_id, usage_date) );

CREATE TABLE IF NOT EXISTS z36_articles ( id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')), created_by TEXT, updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS z36_audit_logs ( id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id TEXT NOT NULL, action TEXT NOT NULL, target_id TEXT, details TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS z36_black_pass ( telegram_id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL DEFAULT 0, granted_by TEXT, updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS z36_black_pass_sales ( id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_id TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount >= 0), days INTEGER NOT NULL CHECK(days > 0), idempotency_key TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS z36_challenge_entries ( id INTEGER PRIMARY KEY AUTOINCREMENT, challenge_id INTEGER NOT NULL, telegram_id TEXT NOT NULL, started_at INTEGER NOT NULL, deadline_at INTEGER, allow_resubmit INTEGER NOT NULL DEFAULT 0 CHECK(allow_resubmit IN (0,1)), status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','submitted','approved','rejected','expired')), UNIQUE(challenge_id, telegram_id), FOREIGN KEY(challenge_id) REFERENCES z36_challenges(id) );

CREATE TABLE IF NOT EXISTS z36_challenge_media ( id INTEGER PRIMARY KEY AUTOINCREMENT, challenge_id INTEGER NOT NULL, media_type TEXT NOT NULL CHECK(media_type IN ('photo','document','video')), file_id TEXT NOT NULL, caption TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), FOREIGN KEY(challenge_id) REFERENCES z36_challenges(id) );

CREATE TABLE IF NOT EXISTS z36_challenge_submissions ( id INTEGER PRIMARY KEY AUTOINCREMENT, entry_id INTEGER NOT NULL, telegram_id TEXT NOT NULL, answer_text TEXT NOT NULL DEFAULT '', media_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')), admin_note TEXT NOT NULL DEFAULT '', reviewed_by TEXT, submitted_at INTEGER NOT NULL, reviewed_at INTEGER, FOREIGN KEY(entry_id) REFERENCES z36_challenge_entries(id) );

CREATE TABLE IF NOT EXISTS z36_challenges ( id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', rules TEXT NOT NULL DEFAULT '', hints TEXT NOT NULL DEFAULT '', evaluation_criteria TEXT NOT NULL DEFAULT '', deadline_at INTEGER, status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','closed','archived')), created_by TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS z36_course_sections ( id INTEGER PRIMARY KEY AUTOINCREMENT, course_id INTEGER NOT NULL, title TEXT NOT NULL, content_type TEXT NOT NULL DEFAULT 'text' CHECK(content_type IN ('text','video','photo','file','mixed')), text_content TEXT NOT NULL DEFAULT '', media_json TEXT NOT NULL DEFAULT '[]', sort_order INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('draft','published','archived')), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), FOREIGN KEY(course_id) REFERENCES z36_courses(id) );

CREATE TABLE IF NOT EXISTS z36_courses ( id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')), sort_order INTEGER NOT NULL DEFAULT 0, created_by TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS z36_delivery_attempts ( id INTEGER PRIMARY KEY AUTOINCREMENT, purchase_type TEXT NOT NULL CHECK(purchase_type IN ('shop','proxy')), purchase_id INTEGER NOT NULL, attempt_number INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','success','failed')), error_message TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS z36_discount_codes ( id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE COLLATE NOCASE, discount_amount INTEGER NOT NULL CHECK(discount_amount > 0), product_id TEXT, max_uses INTEGER NOT NULL DEFAULT 0 CHECK(max_uses >= 0), used_count INTEGER NOT NULL DEFAULT 0 CHECK(used_count >= 0), expires_at INTEGER, status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')), created_by TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS z36_discount_redemptions ( id INTEGER PRIMARY KEY AUTOINCREMENT, code_id INTEGER NOT NULL, telegram_id TEXT NOT NULL, purchase_key TEXT NOT NULL UNIQUE, discount_amount INTEGER NOT NULL CHECK(discount_amount > 0), created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS z36_error_logs ( id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL DEFAULT '', error_message TEXT NOT NULL, details TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS z36_ledger ( id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_id TEXT NOT NULL, direction TEXT NOT NULL CHECK(direction IN ('credit','debit')), amount INTEGER NOT NULL CHECK(amount > 0), category TEXT NOT NULL, reference_id TEXT, idempotency_key TEXT NOT NULL UNIQUE, actor_id TEXT, balance_after INTEGER, details TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS z36_proxy_products ( id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', price INTEGER NOT NULL CHECK(price > 0), delivery_text TEXT NOT NULL DEFAULT '', delivery_file_id TEXT, delivery_file_type TEXT, stock INTEGER NOT NULL DEFAULT -1 CHECK(stock >= -1), status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')), created_by TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS z36_proxy_purchases ( id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_id TEXT NOT NULL, product_id TEXT NOT NULL, product_name TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount > 0), status TEXT NOT NULL DEFAULT 'paid' CHECK(status IN ('paid','delivered','delivery_issue')), delivery_text TEXT NOT NULL DEFAULT '', idempotency_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), UNIQUE(telegram_id, product_id) );

CREATE TABLE IF NOT EXISTS z36_settings ( key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS zp_transactions ( id INTEGER PRIMARY KEY AUTOINCREMENT, sender_id TEXT NOT NULL, receiver_id TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount > 0), type TEXT NOT NULL CHECK (type IN ('transfer', 'bet', 'payout', 'refund')), reference_id TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) );

CREATE TABLE IF NOT EXISTS zp_transactions_v34 ( id INTEGER PRIMARY KEY AUTOINCREMENT, sender_id TEXT NOT NULL, receiver_id TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount > 0), type TEXT NOT NULL, reference_id TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) );

CREATE TABLE IF NOT EXISTS zerynx_kv_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at INTEGER,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS zerynx_telegram_updates (
  update_id INTEGER PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'processing' CHECK(status IN ('processing','done','failed')),
  lease_until INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 1,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS zerynx_config (
  id INTEGER PRIMARY KEY CHECK(id=1),
  config_text TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 0 CHECK(is_active IN (0,1)),
  version INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS zerynx_config_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id TEXT NOT NULL,
  config_version INTEGER NOT NULL,
  config_snapshot TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL DEFAULT 10000 CHECK(amount=10000),
  request_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','delivered','refunded','failed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS zerynx_referrals (
  invitee_id TEXT PRIMARY KEY,
  inviter_id TEXT NOT NULL,
  reward_amount INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','qualified','rewarded','rejected')),
  qualified_at TEXT,
  rewarded_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK(invitee_id <> inviter_id)
);

CREATE TABLE IF NOT EXISTS zerynx_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  invite_url TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS zerynx_admin_roles (
  telegram_id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK(role IN ('superadmin','admin','support','content')),
  permissions_json TEXT NOT NULL DEFAULT '[]',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS zerynx_bans (
  telegram_id TEXT PRIMARY KEY,
  reason TEXT NOT NULL DEFAULT '',
  banned_by TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS zerynx_discount_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  discount_type TEXT NOT NULL CHECK(discount_type IN ('fixed','percent')),
  discount_value INTEGER NOT NULL CHECK(discount_value > 0),
  product_id TEXT,
  max_uses INTEGER NOT NULL DEFAULT 0 CHECK(max_uses >= 0),
  per_user_limit INTEGER NOT NULL DEFAULT 1 CHECK(per_user_limit >= 0),
  used_count INTEGER NOT NULL DEFAULT 0 CHECK(used_count >= 0),
  expires_at INTEGER,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS zerynx_discount_uses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id INTEGER NOT NULL,
  telegram_id TEXT NOT NULL,
  purchase_key TEXT NOT NULL UNIQUE,
  discount_amount INTEGER NOT NULL CHECK(discount_amount > 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(rule_id, telegram_id, purchase_key)
);

CREATE TABLE IF NOT EXISTS zerynx_news_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  feed_url TEXT NOT NULL UNIQUE,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS zerynx_news_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER,
  external_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','published','rejected')),
  published_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(source_id) REFERENCES zerynx_news_sources(id)
);

CREATE TABLE IF NOT EXISTS zerynx_update_notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  is_critical INTEGER NOT NULL DEFAULT 0 CHECK(is_critical IN (0,1)),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')),
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS zerynx_user_notice_prefs (
  telegram_id TEXT PRIMARY KEY,
  updates_enabled INTEGER NOT NULL DEFAULT 1 CHECK(updates_enabled IN (0,1))
);

CREATE INDEX IF NOT EXISTS idx_zerynx_updates_lease ON zerynx_telegram_updates(status, lease_until);

CREATE INDEX IF NOT EXISTS idx_zerynx_referrals_inviter ON zerynx_referrals(inviter_id, status);

CREATE INDEX IF NOT EXISTS idx_zerynx_news_status ON zerynx_news_items(status, published_at);

CREATE TABLE IF NOT EXISTS zerynx_app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT OR IGNORE INTO zerynx_channels(chat_id,title,invite_url,sort_order,is_active)
VALUES
('@ZerynxITComputer','ZERYNX Academy','https://t.me/ZerynxITComputer',0,1),
('@ZerynxITGap','ZERYNX Gap','https://t.me/ZerynxITGap',1,1),
('@archiveCourseZerynx','ZERYNX Archive','https://t.me/archiveCourseZerynx',2,1);
