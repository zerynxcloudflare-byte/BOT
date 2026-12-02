import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { ensureSchema } from "../src/platform/schema-bootstrap.js";

test("all D1 migrations apply cleanly to a fresh SQLite database",()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const directory=new URL("../migrations/",import.meta.url);
    const files=readdirSync(directory).filter(name=>/^\d+.*\.sql$/.test(name)).sort();
    for(const file of files)db.exec(readFileSync(new URL(file,directory),"utf8"));
    const setting=db.prepare("SELECT value FROM z36_settings WHERE key='daily_request_limit'").get();
    assert.equal(setting?.value,"10000");
    const vpnColumns=db.prepare("PRAGMA table_info(zerynx_vpn_control)").all().map(x=>x.name);
    assert.ok(vpnColumns.includes("auto_paused_until"));
    const configColumns=db.prepare("PRAGMA table_info(zerynx_config)").all().map(x=>x.name);
    assert.ok(configColumns.includes("display_name"));
    assert.ok(configColumns.includes("validity_hours"));
    const flags=db.prepare("SELECT COUNT(*) n FROM zerynx_feature_flags").get();
    assert.equal(Number(flags.n),18);
    const delivery=db.prepare("SELECT dflt_value FROM pragma_table_info('zerynx_config_deliveries') WHERE name='amount'").get();
    assert.equal(Number(delivery.dflt_value),20000);
    db.prepare("INSERT INTO zerynx_config_deliveries(telegram_id,config_version,amount,request_key) VALUES('123',1,20000,'fresh-price-test')").run();
    const storedAmount=db.prepare("SELECT amount FROM zerynx_config_deliveries WHERE request_key='fresh-price-test'").get();
    assert.equal(Number(storedAmount.amount),20000);
    const userCount=db.prepare("SELECT COUNT(*) n FROM users").get();
    assert.equal(Number(userCount.n),0);
  }finally{db.close();}
});

test("STALKER Dork migration preserves prior reports and accepts Dork report type",()=>{
  const db=new DatabaseSync(":memory:");
  try{
    const directory=new URL("../migrations/",import.meta.url);
    const files=readdirSync(directory).filter(name=>name.startsWith("000")).sort();
    for(const file of files.filter(name=>/^000[1-7]_/.test(name)))db.exec(readFileSync(new URL(file,directory),"utf8"));
    db.prepare("INSERT INTO zerynx_stalker_reports(report_id,telegram_id,search_type,query,expires_at) VALUES(?,?,?,?,?)").run("legacy-report","123","domain","example.com",9999999999);
    db.exec(readFileSync(new URL("0008_stalker_dork_reports.sql",directory),"utf8"));
    const old=db.prepare("SELECT search_type,query FROM zerynx_stalker_reports WHERE report_id='legacy-report'").get();
    assert.equal(old?.search_type,"domain");
    assert.equal(old?.query,"example.com");
    db.prepare("INSERT INTO zerynx_stalker_reports(report_id,telegram_id,search_type,query,expires_at) VALUES(?,?,?,?,?)").run("dork-report","123","dork","example.com",9999999999);
    const dork=db.prepare("SELECT search_type FROM zerynx_stalker_reports WHERE report_id='dork-report'").get();
    assert.equal(dork?.search_type,"dork");
  }finally{db.close();}
});

test("all migrations preserve an existing user's non-zero wallet balance",()=>{
  const db=new DatabaseSync(":memory:");
  try{
    db.exec("CREATE TABLE users (telegram_id TEXT PRIMARY KEY, username TEXT, first_name TEXT, points INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, losses INTEGER NOT NULL DEFAULT 0, draws INTEGER NOT NULL DEFAULT 0, games_played INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), zp_balance INTEGER NOT NULL DEFAULT 50000, last_daily_claim_at TEXT)");
    db.prepare("INSERT INTO users(telegram_id,first_name,zp_balance) VALUES(?,?,?)").run("123456789","legacy-user",987654321);
    const directory=new URL("../migrations/",import.meta.url);
    const files=readdirSync(directory).filter(name=>/^\d+.*\.sql$/.test(name)).sort();
    assert.ok(files.length >= 7, "the full numbered migration set must be exercised");
    for(const file of files)db.exec(readFileSync(new URL(file,directory),"utf8"));
    const user=db.prepare("SELECT zp_balance FROM users WHERE telegram_id=?").get("123456789");
    assert.equal(Number(user?.zp_balance),987654321);
  }finally{db.close();}
});


test("first Worker request bootstraps a completely empty D1 database and is idempotent", async () => {
  const db=new DatabaseSync(":memory:");
  try {
    const directory=new URL("../migrations/",import.meta.url);
    const files=readdirSync(directory).filter(name=>/^\d+.*\.sql$/.test(name)).sort();
    const migrations=files.map(file=>readFileSync(new URL(file,directory),"utf8"));
    const DB={
      exec(sql){db.exec(sql);return Promise.resolve();},
      async batch(statements){
        return statements.map(statement=>{
          const result=statement.run();
          return {meta:{changes:Number(result.changes||0)}};
        });
      },
      prepare(sql){
        let statement=null,args=[];
        const getStatement=()=>statement||(statement=db.prepare(sql));
        return {
          bind(...values){args=values;return this;},
          async first(){return getStatement().get(...args)||null;},
          async all(){return {results:getStatement().all(...args)};},
          async run(){const result=getStatement().run(...args);return {meta:{changes:Number(result.changes||0)}};}
        };
      }
    };
    assert.equal(await ensureSchema(DB,migrations),11);
    const users=db.prepare("SELECT COUNT(*) n FROM users").get();
    assert.equal(Number(users.n),0);
    const schema=db.prepare("SELECT version FROM zerynx_schema_bootstrap WHERE id=1").get();
    assert.equal(Number(schema.version),11);
    const delivery=db.prepare("SELECT dflt_value FROM pragma_table_info('zerynx_config_deliveries') WHERE name='amount'").get();
    assert.equal(Number(delivery.dflt_value),20000);
    assert.equal(await ensureSchema(DB,migrations),11);
    assert.equal(Number(db.prepare("SELECT version FROM zerynx_schema_bootstrap WHERE id=1").get().version),11);
  } finally { db.close(); }
});
