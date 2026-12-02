# Free-tier safety and deployment notes

Last reviewed: 2026-12-01

## Cloudflare Free limits used for planning

The current Cloudflare documentation lists these Workers Free limits:

- 100,000 Worker requests per account per day.
- 10 ms CPU time per invocation.
- 50 subrequests per invocation.
- Six simultaneous outgoing connections per invocation.
- D1 Free: 5 million rows read/day, 100,000 rows written/day, and 500 MB per database.

These are account/platform limits, not guarantees of application capacity. See the official Cloudflare Workers and D1 limits pages.

## Application-side protective ceilings

The bot applies conservative limits below the platform ceilings:

- Telegram webhook budget: 10,000 updates/day maximum.
- Per Telegram user: at most 5 updates/minute.
- Shared webhook budget: at most 10 updates/minute.
- New config/service issuance: at most 50 successful reservations/day, adjustable by the owner to 20, 40, or 50.
- Failed issuance releases its daily reservation; retries with the same idempotency key do not consume a second slot.
- When the config ceiling is reached, new config delivery pauses until midnight UTC. Existing issued services are not revoked.

Pressure states:

- NORMAL: no active pressure state.
- MODERATE: 50% of the daily webhook budget used; monitoring only.
- HIGH: 65% of the daily webhook budget used, or a minute/D1 latency threshold is reached; new config provisioning and optional AI work are paused.
- WORKER DEATH / CRITICAL: 95% of the daily webhook budget used, D1 claim latency above one second, or the owner manually activates it. New VLESS/Trojan WebSocket sessions are rejected with HTTP 503 and Retry-After. Already established WebSocket sessions are not forcibly terminated. The owner can inspect and release the emergency state in the Telegram admin panel.

The counters are intentionally lightweight. The application does not maintain per-byte traffic accounting.

## Important limits of the protection

The application-level daily counter measures Telegram webhook updates; it is **not** a global counter for every HTTP request or every proxy session received by the Worker. Cloudflare does not expose a reliable synchronous in-Worker counter for the account-wide 100,000-request quota. D1 row usage and CPU time are also not synchronously metered by this application.

Therefore these controls reduce risk and fail closed for config issuance, but they cannot guarantee that a busy proxy workload will never hit a Cloudflare Free limit. In particular, 10,000 daily users is a design target, not a capacity guarantee on Workers Free. Watch Workers and D1 metrics in the Cloudflare dashboard and lower the config cap if the account's row metrics rise quickly.

A Cloudflare 1101 is a runtime failure after the Worker has failed. Code inside that failed invocation cannot catch the error, send a Telegram message, or restart itself. The emergency guard is designed to stop accepting new work before a hard limit is reached; it cannot guarantee prevention of every 1101.

## Protocol scope on a no-server Worker deployment

- Worker-native mode supports VLESS and Trojan over WebSocket.
- If VLESS_SECRET is not configured or VLESS generation fails, the generator can fall back to Trojan; if Trojan generation fails but VLESS is healthy, it can fall back to VLESS.
- VMess and Shadowsocks, plus enforceable byte-volume quotas, require a compatible external panel/backend. They are not falsely advertised as native Worker features.
- Ordinary users receive six config strings and no subscription URL. The main owner can create a private ten-config set and receive its subscription URL.

## Cloudflare dashboard deployment

For a Worker connected to GitHub through Workers Builds:

1. Worker name must match `name = "zerynx-bot-platform"` in `wrangler.toml`.
2. Connect repository `ZerynxIT/zerynx-bot-platform`, production branch `main`, root directory the repository root.
3. Build command: `npm install && npm run check && npm test`.
4. Deploy command: `npm run deploy` (it applies the numbered D1 migrations remotely, then deploys the Worker).
5. Do not set the deploy command to `npm run build`; that script is a dry-run validation build, not a production deploy.
6. On the first deployment, open `/health`. The Worker bootstraps the additive D1 migrations automatically and reports schema version 11.
7. Verify the Cloudflare Workers Builds run and the live `/health` response before setting the Telegram webhook.

Required bindings are already declared in `wrangler.toml`:

- D1: `DB`, database `zerynx_bot_db`.
- KV: `BOT_STATE`.
- Workers AI: `Cyber_AI`.

Required secrets:

- `BOT_TOKEN`: Telegram bot token.
- `ADMIN_SETUP_TOKEN`: one-time strong setup token used with `/setadmin <token>`.

Recommended/optional values:

- `TELEGRAM_WEBHOOK_SECRET`: optional webhook secret. If configured, the Telegram webhook must also be registered with the same `secret_token`, otherwise Telegram receives HTTP 401.
- `VLESS_HOST`: required hostname only (no `https://`, path, or trailing slash); use the deployed `workers.dev` hostname or a routed custom hostname.
- `VLESS_SECRET`: optional random secret of at least 32 characters; enables the VLESS engine. Without it, native delivery falls back to Trojan when available.
- `SUBSCRIPTION_HOST`: optional hostname for subscription links; defaults to `VLESS_HOST`.

For the free Worker-native-only setup, leave `PANEL_API_URL`, `PANEL_ADMIN_USERNAME`, and `PANEL_ADMIN_PASSWORD` unset. Configure them only if a compatible external panel is intentionally added.
