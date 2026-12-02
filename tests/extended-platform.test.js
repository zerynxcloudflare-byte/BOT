import test from "node:test";
import assert from "node:assert/strict";
import { calculateDiscount, parseAIJson } from "../src/features/extended-platform.js";

test("percentage discounts are calculated and capped below the full price", () => {
  assert.equal(calculateDiscount("percent", 25, 10000), 2500);
  assert.equal(calculateDiscount("percent", 100, 10000), 9999);
});

test("fixed discounts are capped below the full price", () => {
  assert.equal(calculateDiscount("fixed", 1500, 10000), 1500);
  assert.equal(calculateDiscount("fixed", 50000, 10000), 9999);
});

test("AI JSON parser accepts plain and fenced JSON", () => {
  assert.deepEqual(parseAIJson('{"title":"عنوان","body":"متن"}'), { title: "عنوان", body: "متن" });
  assert.deepEqual(parseAIJson('```json\n{"title":"عنوان"}\n```'), { title: "عنوان" });
});

test("AI JSON parser extracts a JSON object from a short wrapper", () => {
  assert.deepEqual(parseAIJson('نتیجه:\n{"ok":true}\nپایان'), { ok: true });
});

test("AI JSON parser rejects malformed output", () => {
  assert.throws(() => parseAIJson("not-json"), /valid JSON/);
});
