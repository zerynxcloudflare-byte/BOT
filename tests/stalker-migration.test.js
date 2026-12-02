import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("stalker migration creates report storage and enables feature flag", async () => {
  const sql = await readFile(new URL("../migrations/0006_stalker.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS zerynx_stalker_reports/);
  assert.match(sql, /feature_key,enabled\) VALUES \('stalker',1\)/);
});

test("STALKER follow-up migration supports Dork reports and retains existing report rows", async () => {
  const sql = await readFile(new URL("../migrations/0008_stalker_dork_reports.sql", import.meta.url), "utf8");
  assert.match(sql, /'handle','domain','ip','dork'/);
  assert.match(sql, /INSERT INTO zerynx_stalker_reports/);
  assert.match(sql, /FROM zerynx_stalker_reports_v7/);
});
