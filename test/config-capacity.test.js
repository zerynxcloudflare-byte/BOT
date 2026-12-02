import test from "node:test";
import assert from "node:assert/strict";
import { reserveDailyConfig, DEFAULT_DAILY_CONFIG_LIMIT, MAX_DAILY_CONFIG_LIMIT } from "../src/platform/config-capacity.js";

function fakeDb(initial = []) {
  const events = new Map(initial.map(([key, day]) => [key, day]));
  return {
    events,
    prepare(sql) {
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async first() {
          if (sql.includes("INSERT INTO zerynx_config_daily_events")) {
            const [key, day, countDay, limit] = args;
            if (events.has(key)) return null;
            const used = [...events.values()].filter(value => value === countDay).length;
            if (used >= limit) return null;
            events.set(key, day);
            return { request_key: key };
          }
          if (sql.includes("SELECT request_key")) {
            return events.has(args[0]) ? { request_key: args[0] } : null;
          }
          if (sql.includes("COUNT(*) AS used")) {
            return { used: [...events.values()].filter(value => value === args[0]).length };
          }
          throw new Error("Unexpected SQL in fake DB");
        }
      };
    }
  };
}

test("daily config reservation enforces limit atomically", async () => {
  const db = fakeDb();
  assert.equal((await reserveDailyConfig(db, "2026-12-01", "a", 2)).allowed, true);
  assert.equal((await reserveDailyConfig(db, "2026-12-01", "b", 2)).allowed, true);
  const full = await reserveDailyConfig(db, "2026-12-01", "c", 2);
  assert.equal(full.allowed, false);
  assert.equal(full.used, 2);
});

test("retries are idempotent and do not consume another slot", async () => {
  const db = fakeDb();
  await reserveDailyConfig(db, "2026-12-01", "same", 1);
  const retry = await reserveDailyConfig(db, "2026-12-01", "same", 1);
  assert.equal(retry.allowed, true);
  assert.equal(retry.duplicate, true);
  assert.equal(db.events.size, 1);
});

test("limit is bounded by the Free-tier safety ceiling", async () => {
  assert.equal(DEFAULT_DAILY_CONFIG_LIMIT, 50);
  assert.equal(MAX_DAILY_CONFIG_LIMIT, 50);
  const db = fakeDb();
  const result = await reserveDailyConfig(db, "2026-12-01", "a", 5000);
  assert.equal(result.limit, 50);
});

test("invalid reservation keys fail closed", async () => {
  await assert.rejects(() => reserveDailyConfig(fakeDb(), "bad-date", "x", 1));
  await assert.rejects(() => reserveDailyConfig(fakeDb(), "2026-12-01", "", 1));
});
