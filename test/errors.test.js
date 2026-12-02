import test from "node:test";
import assert from "node:assert/strict";
import { normalizeError, reportError } from "../src/platform/errors.js";

test("normalizeError redacts Telegram tokens and named secrets", () => {
  const result = normalizeError(new Error(
    "BOT_TOKEN=bot123456:telegramSecret ADMIN_SETUP_TOKEN='setupSecret' Authorization: Bearer bearerSecret"
  ));
  assert.match(result.message, /REDACTED_BOT_TOKEN/);
  assert.match(result.message, /ADMIN_SETUP_TOKEN=\[REDACTED\]/);
  assert.match(result.message, /Bearer \[REDACTED\]/i);
  for (const secret of ["telegramSecret", "setupSecret", "bearerSecret"]) {
    assert.equal(result.message.includes(secret), false);
  }
});

test("reportError redacts secrets from D1 error records and details", async () => {
  let inserted;
  const originalError = console.error;
  console.error = () => {};
  try {
    const env = {
      DB: {
        prepare() {
          return {
            bind(...values) {
              inserted = values;
              return { run: async () => ({ success: true }) };
            }
          };
        }
      }
    };
    await reportError(env, {
      requestId: "request-1",
      source: "test",
      error: {
        name: "Error",
        message: "VLESS_SECRET=engineSecret",
        stack: "Error: ADMIN_SETUP_TOKEN=adminSecret"
      },
      details: {
        TELEGRAM_WEBHOOK_SECRET: "webhookSecret",
        note: "PANEL_ADMIN_PASSWORD=panelSecret"
      }
    });
  } finally {
    console.error = originalError;
  }

  const serialized = JSON.stringify(inserted);
  for (const secret of ["engineSecret", "adminSecret", "webhookSecret", "panelSecret"]) {
    assert.equal(serialized.includes(secret), false, `leaked ${secret}`);
  }
  assert.match(serialized, /REDACTED/);
});
