// First-request D1 bootstrap. This deliberately does not depend on the old database.
// SQL text modules are bundled into the Worker; no runtime file/network access is used.

const loadMigrations = async () => {
  const modules = await Promise.all([
    import("../../migrations/0001_platform_bootstrap.sql"),
    import("../../migrations/0002_vpn_service_registry.sql"),
    import("../../migrations/0003_extended_operations.sql"),
    import("../../migrations/0004_runtime_guard_and_engagement.sql"),
    import("../../migrations/0005_admin_panel.sql"),
    import("../../migrations/0006_stalker.sql"),
    import("../../migrations/0007_mines_wager.sql"),
    import("../../migrations/0008_stalker_dork_reports.sql"),
    import("../../migrations/0009_config_capacity.sql"),
    import("../../migrations/0010_config_price_schema.sql"),
    import("../../migrations/0011_free_worker_capacity.sql")
  ]);
  return modules.map(module => module.default);
};

const FINAL_STALKER_SCHEMA = `CREATE TABLE IF NOT EXISTS zerynx_stalker_reports (
  report_id TEXT PRIMARY KEY,
  telegram_id TEXT NOT NULL,
  search_type TEXT NOT NULL CHECK(search_type IN ('handle','domain','ip','dork')),
  query TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('running','completed','failed','expired')),
  summary_json TEXT NOT NULL DEFAULT '{}',
  details_json TEXT NOT NULL DEFAULT '{}',
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);`;
const FINAL_DELIVERY_SCHEMA = `CREATE TABLE IF NOT EXISTS zerynx_config_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id TEXT NOT NULL,
  config_version INTEGER NOT NULL,
  config_snapshot TEXT NOT NULL DEFAULT '',
  amount INTEGER NOT NULL DEFAULT 20000 CHECK(amount > 0),
  request_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','delivered','refunded','failed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);`;


// D1 exec() can reject a large multi-statement script as "incomplete input".
// Split SQL safely (respecting quoted strings and comments), then send prepared
// statements through D1 batch. This keeps migrations compatible with D1's API.
function splitSqlStatements(sql) {
  const statements = [];
  let statement = "";
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  for (let i =  0; i < sql.length; i++) {
    const char = sql[i];
    const next = sql[i + 1];
    if (lineComment) {
      if (char === "\n") { lineComment = false; statement += char; }
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") { blockComment = false; i++; }
      continue;
    }
    if (quote) {
      statement += char;
      if (char === quote) {
        if (next === quote) { statement += next; i++; }
        else quote = null;
      } else if (char === "\\" && quote !== "'") {
        if (next !== undefined) statement += sql[++i];
      }
      continue;
    }
    if (char === "-" && next === "-") { lineComment = true; i++; continue; }
    if (char === "/" && next === "*") { blockComment = true; i++; continue; }
    if (char === "'" || char === '"' || char === "`") { quote = char; statement += char; continue; }
    if (char === ";") {
      if (statement.trim()) statements.push(statement.trim());
      statement = "";
      continue;
    }
    statement += char;
  }
  if (statement.trim()) statements.push(statement.trim());
  if (quote || blockComment) throw new Error("Invalid migration SQL: unterminated quoted string or comment");
  return statements;
}

async function executeMigrationSql(DB, sql) {
  const statements = splitSqlStatements(String(sql || ""));
  for (let offset = 0; offset < statements.length; offset += 50) {
    const chunk = statements.slice(offset, offset + 50);
    if (chunk.length) await DB.batch(chunk.map(statement => DB.prepare(statement)));
  }
}

// Use D1's prepared-statement API for every single statement. D1.exec is a
// script runner and can report multiline CREATE TABLE bodies as "incomplete
// input" in some Worker/runtime paths, even when the SQL itself is valid.
async function executeSingleSql(DB, sql) {
  return DB.prepare(String(sql).trim().replace(/;\\s*$/, "")).run();
}

let bootstrapPromise = null;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function tableSql(DB, name) {
  return DB.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").bind(name).first();
}
async function tableColumns(DB, name) {
  const result = await DB.prepare("PRAGMA table_info(" + name + ")").all();
  return new Set((result.results || []).map(column => column.name));
}
async function runMigrations(DB, suppliedMigrations) {
  const migrations = suppliedMigrations || await loadMigrations();
  const [m0001,m0002,m0003,m0004,m0005,m0006,m0007,m0008,m0009,m0010,m0011] = migrations;
  await executeSingleSql(DB, "CREATE TABLE IF NOT EXISTS zerynx_schema_bootstrap (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL DEFAULT 0, lock_until INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT (unixepoch()))");
  await executeSingleSql(DB, "INSERT OR IGNORE INTO zerynx_schema_bootstrap(id,version,lock_until) VALUES(1,0,0)");

  for (let attempt = 0; attempt < 24; attempt++) {
    const now = Math.floor(Date.now() / 1000);
    const state = await DB.prepare("SELECT version,lock_until FROM zerynx_schema_bootstrap WHERE id=1").first();
    if (Number(state?.version || 0) >= 11) return 11;
    const lease = await DB.prepare("UPDATE zerynx_schema_bootstrap SET lock_until=?,updated_at=? WHERE id=1 AND lock_until<=?")
      .bind(now + 120, now, now).run();
    if (!lease.meta?.changes) {
      await sleep(250);
      continue;
    }

    try {
      let version = Number((await DB.prepare("SELECT version FROM zerynx_schema_bootstrap WHERE id=1").first())?.version || 0);
      const apply = async (target, sql) => {
        if (version >= target) return;
        await executeMigrationSql(DB, sql);
        await DB.prepare("UPDATE zerynx_schema_bootstrap SET version=?,updated_at=?,lock_until=? WHERE id=1")
          .bind(target, Math.floor(Date.now() / 1000), Math.floor(Date.now() / 1000) + 120).run();
        version = target;
      };

      await apply(1, m0001);
      await apply(2, m0002);
      await apply(3, m0003);

      if (version < 4) {
        const vpnColumns = await tableColumns(DB, "zerynx_vpn_control");
        if (!vpnColumns.has("auto_paused_until")) await executeSingleSql(DB, "ALTER TABLE zerynx_vpn_control ADD COLUMN auto_paused_until INTEGER NOT NULL DEFAULT 0");
        const configColumns = await tableColumns(DB, "zerynx_config");
        if (!configColumns.has("display_name")) await executeSingleSql(DB, "ALTER TABLE zerynx_config ADD COLUMN display_name TEXT NOT NULL DEFAULT 'ZERYNX CONFIG'");
        if (!configColumns.has("validity_hours")) await executeSingleSql(DB, "ALTER TABLE zerynx_config ADD COLUMN validity_hours INTEGER NOT NULL DEFAULT 48");
        const safe004 = m0004.replace(/^\s*ALTER TABLE [^;]+;\s*$/gmi, "");
        await apply(4, safe004);
      }
      await apply(5, m0005);
      await apply(6, m0006);
      await apply(7, m0007);

      if (version < 8) {
        const current = await tableSql(DB, "zerynx_stalker_reports");
        const legacy = await tableSql(DB, "zerynx_stalker_reports_v7");
        if (current && !String(current.sql || "").includes("'dork'") && !legacy) {
          await executeSingleSql(DB, "ALTER TABLE zerynx_stalker_reports RENAME TO zerynx_stalker_reports_v7");
        }
        await executeSingleSql(DB, FINAL_STALKER_SCHEMA);
        const old = await tableSql(DB, "zerynx_stalker_reports_v7");
        if (old) {
          await executeSingleSql(DB, "INSERT OR IGNORE INTO zerynx_stalker_reports(report_id,telegram_id,search_type,query,status,summary_json,details_json,expires_at,created_at) SELECT report_id,telegram_id,search_type,query,status,summary_json,details_json,expires_at,created_at FROM zerynx_stalker_reports_v7");
          await executeSingleSql(DB, "DROP TABLE zerynx_stalker_reports_v7");
        }
        await executeMigrationSql(DB, "CREATE INDEX IF NOT EXISTS idx_zerynx_stalker_reports_user ON zerynx_stalker_reports(telegram_id,created_at DESC); CREATE INDEX IF NOT EXISTS idx_zerynx_stalker_reports_expiry ON zerynx_stalker_reports(expires_at)");
        await DB.prepare("UPDATE zerynx_schema_bootstrap SET version=8,updated_at=?,lock_until=? WHERE id=1")
          .bind(Math.floor(Date.now()/1000),Math.floor(Date.now()/1000)+120).run();
        version = 8;
      }

      await apply(9, m0009);
      if (version < 10) {
        const current = await tableSql(DB, "zerynx_config_deliveries");
        const legacy = await tableSql(DB, "zerynx_config_deliveries_v9");
        if (current && !String(current.sql || "").includes("amount > 0") && !legacy) {
          await executeSingleSql(DB, "ALTER TABLE zerynx_config_deliveries RENAME TO zerynx_config_deliveries_v9");
        }
        await executeSingleSql(DB, FINAL_DELIVERY_SCHEMA);
        const old = await tableSql(DB, "zerynx_config_deliveries_v9");
        if (old) {
          await executeSingleSql(DB, "INSERT OR IGNORE INTO zerynx_config_deliveries(id,telegram_id,config_version,config_snapshot,amount,request_key,status,created_at) SELECT id,telegram_id,config_version,config_snapshot,amount,request_key,status,created_at FROM zerynx_config_deliveries_v9");
          await executeSingleSql(DB, "DROP TABLE zerynx_config_deliveries_v9");
        }
        await DB.prepare("UPDATE zerynx_schema_bootstrap SET version=10,updated_at=?,lock_until=? WHERE id=1")
          .bind(Math.floor(Date.now()/1000),Math.floor(Date.now()/1000)+120).run();
        version = 10;
      }
      await apply(11,m0011);
      await DB.prepare("UPDATE zerynx_schema_bootstrap SET lock_until=0,updated_at=? WHERE id=1")
        .bind(Math.floor(Date.now()/1000)).run();
      return version;
    } catch (error) {
      await DB.prepare("UPDATE zerynx_schema_bootstrap SET lock_until=0,updated_at=? WHERE id=1")
        .bind(Math.floor(Date.now()/1000)).run().catch(() => {});
      throw error;
    }
  }
  throw Object.assign(new Error("Database schema is being initialized; retry shortly"), { status: 503 });
}

export async function ensureSchema(DB, suppliedMigrations) {
  if (!DB || typeof DB.prepare !== "function" || typeof DB.batch !== "function") throw new Error("D1 DB binding with prepare() and batch() is required for automatic schema setup");
  if (!bootstrapPromise) {
    bootstrapPromise = runMigrations(DB, suppliedMigrations).catch(error => {
      bootstrapPromise = null;
      throw error;
    });
  }
  return bootstrapPromise;
}
