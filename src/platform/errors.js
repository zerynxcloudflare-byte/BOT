const MAX_MESSAGE = 1200;
const MAX_STACK = 5000;
const SECRET_ASSIGNMENT = /\b(BOT_TOKEN|ADMIN_SETUP_TOKEN|TELEGRAM_WEBHOOK_SECRET|VLESS_SECRET|PANEL_ADMIN_PASSWORD)\b["']?(\s*[:=]\s*)(?!\[REDACTED_BOT_TOKEN\])(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;

function redactSensitiveText(value) {
  return String(value ?? "")
    .replace(/(?:bot)\d{5,}:[A-Za-z0-9_-]+/gi, "[REDACTED_BOT_TOKEN]")
    .replace(SECRET_ASSIGNMENT, "$1$2[REDACTED]")
    .replace(/(authorization\s*:\s*bearer\s+)[^\s,;]+/gi, "$1[REDACTED]");
}

export function makeRequestId() {
  return crypto.randomUUID();
}

function safeError(error) {
  const value = error instanceof Error ? error : new Error(String(error ?? "Unknown error"));
  return {
    name: String(value.name || "Error").slice(0, 120),
    message: redactSensitiveText(value.message || "Unknown error").slice(0, MAX_MESSAGE),
    stack: redactSensitiveText(value.stack || "").slice(0, MAX_STACK)
  };
}

export async function reportError(env, record) {
  const clean = {
    request_id: String(record.requestId || "unknown").slice(0, 80),
    source: String(record.source || "unknown").slice(0, 100),
    error_name: String(record.error?.name || "Error").slice(0, 120),
    error_message: redactSensitiveText(record.error?.message || "Unknown error").slice(0, MAX_MESSAGE),
    stack: redactSensitiveText(record.error?.stack || "").slice(0, MAX_STACK),
    details: redactSensitiveText(JSON.stringify(record.details || {})).slice(0, 3000)
  };

  // Runtime logs are the primary source. Never allow a logging error to escape.
  try {
    console.error("ZERYNX_ERROR", JSON.stringify(clean));
  } catch {}

  // D1 is a best-effort secondary store. This code intentionally tolerates
  // missing bindings and a missing/unmigrated log table.
  try {
    if (env?.DB) {
      await env.DB.prepare(
        "INSERT INTO z36_error_logs(source,error_message,details) VALUES(?,?,?)"
      ).bind(
        clean.source,
        clean.error_message,
        JSON.stringify({
          request_id: clean.request_id,
          error_name: clean.error_name,
          stack: clean.stack,
          details: clean.details
        }).slice(0, 5000)
      ).run();
    }
  } catch (logError) {
    try {
      console.error("ZERYNX_ERROR_LOG_WRITE_FAILED", redactSensitiveText(logError?.message || logError).slice(0, 500));
    } catch {}
  }
}

export function normalizeError(error) {
  return safeError(error);
}
