import test from "node:test";
import assert from "node:assert/strict";
import { makeRequestId, normalizeError } from "../src/platform/errors.js";

test("request IDs are unique UUIDs", () => {
  const a = makeRequestId();
  const b = makeRequestId();
  assert.match(a, /^[0-9a-f-]{36}$/i);
  assert.notEqual(a, b);
});

test("error normalization is bounded and redacts bot tokens", () => {
  const error = normalizeError(new Error("failed https://api.telegram.org/bot123456:ABC_def-123/sendMessage"));
  assert.equal(error.name, "Error");
  assert.ok(error.message.includes("[REDACTED_BOT_TOKEN]"));
  assert.ok(error.message.length <= 1200);
});
