const SAFE_RETRY_METHODS = new Set([
  "getMe","getChat","getChatMember","getWebhookInfo","getMyCommands",
  "getMyName","getMyDescription","getMyShortDescription"
]);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function retryTransient(operation, options = {}) {
  const attempts = Math.max(1, Math.min(4, Number(options.attempts || 2)));
  const baseDelay = Math.max(50, Math.min(1500, Number(options.baseDelay || 200)));
  const shouldRetry = options.shouldRetry || (error =>
    /timeout|temporar|overload|429|\b5\d\d\b|network|fetch failed|service unavailable|internal error/i
      .test(String(error?.message || error)));
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try { return await operation(attempt); }
    catch (error) {
      lastError = error;
      if (attempt === attempts || !shouldRetry(error, attempt)) throw error;
      await sleep(Math.min(1500, baseDelay * (2 ** (attempt - 1))));
    }
  }
  throw lastError;
}

export async function telegramApiRequest(token, method, payload = {}) {
  const url = "https://api.telegram.org/bot" + token + "/" + method;
  const safeRetry = SAFE_RETRY_METHODS.has(method);
  const maxAttempts = safeRetry ? 3 : 2;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let response, data;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000)
      });
      data = await response.json().catch(() => null);
    } catch (error) {
      if (!safeRetry || attempt === maxAttempts) throw error;
      await sleep(200 * attempt);
      continue;
    }
    if (response.ok && data?.ok) return data.result;
    if (response.status === 429 && attempt < maxAttempts) {
      const retryAfter = Math.max(1, Math.min(5, Number(data?.parameters?.retry_after || 1)));
      await sleep(retryAfter * 1000);
      continue;
    }
    if (safeRetry && response.status >= 500 && attempt < maxAttempts) {
      await sleep(200 * attempt);
      continue;
    }
    throw new Error("Telegram " + method + " failed: " + String(data?.description || response.status));
  }
  throw new Error("Telegram " + method + " retry limit reached");
}
