# Error 1101 resilience and incident handling

## What 1101 means
Cloudflare Error 1101 means the Worker threw a JavaScript exception. It is not the same as 1102 (resource limits). A request-level try/catch prevents many application exceptions from escaping, but it cannot guarantee that 1101 never occurs.

## Defense layers
1. Keep module initialization side-effect free. Do not query D1, KV, Telegram, or Workers AI at import time.
2. Validate method, route, content type, body size, JSON shape, and Telegram update shape before dispatch.
3. Wrap each update dispatch in a request boundary and each external integration in a narrow error boundary.
4. Never leave floating promises. Await required work; use ctx.waitUntil only for non-critical bounded work.
5. Bound external calls with AbortController timeouts and bounded retries with jitter only for safe/idempotent operations.
6. Treat Telegram, D1, KV, and AI responses as untrusted; validate response status and shape before use.
7. Make webhook updates idempotent and make financial/accounting writes transactional and keyed. Never blindly retry non-idempotent writes.
8. Keep error logging best-effort: logging failure must not throw a second exception.
9. Redact bot tokens, authorization headers, user message bodies, private config payloads, and other secrets from logs.
10. Attach a random request ID and record route, update ID, stage, error name/message, and a bounded stack trace.
11. Configure Workers Observability and inspect invocation outcomes/exceptions. D1 logs are supplementary, not a replacement for Cloudflare runtime logs.
12. Add static checks and tests before deployment; do not deploy on failed checks.

## What application code cannot catch
- JavaScript syntax/module parse failures before handlers run.
- Isolate termination, memory exhaustion, CPU/resource limit failures (typically 1102).
- Runtime/platform failures outside the handler.
- Deployment/configuration failures that prevent the Worker from starting.

## ZERYNX webhook recovery currently implemented
- Each Telegram update is claimed in D1 with a 90-second lease and an attempt counter.
- Normal application exceptions are caught, logged with a request ID, and returned as HTTP 5xx so Telegram can retry the webhook.
- If the isolate is terminated by a platform-level 1101/1102 before the handler can mark the update complete, the D1 lease expires; a later Telegram webhook retry can reclaim the same update ID rather than process it concurrently.
- Completed update IDs are acknowledged without re-running their handlers. Wallet, purchase, referral, and VPN provisioning flows retain their own idempotency or reconciliation guards.
- The Worker cannot force Cloudflare to restart an isolate or catch a hard CPU/memory termination. Recovery is therefore retry-and-reclaim, not in-process exception handling. Inspect Workers Observability for the actual 1101/1102 cause.

## Operational response
- Use Cloudflare Workers Logs and filter for errors / exception outcomes.
- Correlate the request ID with the D1 application log when available.
- Reproduce against a staging Worker and a staging D1 database.
- Fix the root cause; do not hide errors by returning HTTP 200 for failed web requests.
- Telegram webhook requests should return a controlled response only after deciding whether the update was accepted/recorded; retry semantics must be designed around update idempotency.
