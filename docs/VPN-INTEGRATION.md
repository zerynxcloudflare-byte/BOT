# ZERYNX VPN data plane and bot integration

## Worker-native mode (no external panel)

The Worker-native data plane uses signed VLESS and Trojan-over-WebSocket TCP relays in `src/features/vless-engine.js` and `src/features/trojan-engine.js`, mounted at `/vless` and `/trojan`. Without an external panel, the bot provisions six independent credentials per normal 48-hour service: three VLESS plus three Trojan when both engines are configured and healthy; if one engine fails generation, it attempts six from the remaining engine. These are generated credentials, not a claim of successful real-world client connectivity; validate with a compatible client and an external TCP destination.

Required Worker bindings/secrets:

- D1 binding `DB` with all numbered migrations applied.
- KV binding `BOT_STATE` (recommended; D1 fallback is for small control-plane state only).
- Secret `BOT_TOKEN`.
- Secret `ADMIN_SETUP_TOKEN` for one-time owner registration through `/setadmin <token>`.
- Secret `VLESS_SECRET`: at least 32 random characters; enables VLESS generation. Without it, the generator can use Trojan as the six-config fallback.
- Variable `VLESS_HOST`: required exact public hostname serving this Worker, without scheme or path (for example `your-worker.your-subdomain.workers.dev` or a custom domain).

Use a custom domain for production users where possible. Do not put `VLESS_SECRET` in `wrangler.toml`, GitHub, client links, or logs.

Native mode supports VLESS and Trojan TCP links over WebSocket on port 443. It does not provide native VMess, Shadowsocks, UDP, or byte-volume accounting. Cloudflare Workers do not expose arbitrary inbound TCP/UDP listeners; the Worker accepts HTTPS/WebSocket and opens outbound TCP sockets.

## Four-protocol mode (external Xray-compatible panel)

For the six-link mix (2 VLESS, 1 VMess, 2 Shadowsocks, 1 Trojan), configure:

- Variable `PANEL_API_URL`: HTTPS origin of a compatible panel.
- Secret `PANEL_ADMIN_USERNAME`.
- Secret `PANEL_ADMIN_PASSWORD`.

The panel must implement the documented API endpoints `POST /api/login`, `POST /api/users`, `PATCH /api/users/:id`, and subscription retrieval with `?format=raw`. It must enforce the 48-hour lifetime and unlimited traffic quota requested by the bot. The bot validates the returned six-line mix before activating a service. VMess and UDP-capable features require a real backend/core; they cannot be emulated by simply generating a URI on a Worker.

## Provisioning behavior

The bot charges 20,000 ZP per config order. New provisioning is limited by the admin-configurable daily ceiling (hard maximum 1,000/day) and the hourly VPN safety limit. Active subscriptions are not invalidated when new orders are paused. Failed panel provisioning is reconciled or disabled where possible.

## Deployment

Apply all D1 migrations before deploying:

```bash
npm ci
npx wrangler d1 migrations apply DB --remote
npx wrangler deploy
```

Set secrets through the Cloudflare dashboard or Wrangler secret prompts. Never commit secret values.

## 1101 / capacity protections

- Keep tunnel handling isolated from Telegram webhook dispatch.
- Handshake, TCP-connect, write, idle, queue-size, and WebSocket buffered-output bounds are enforced by the VLESS engine.
- Socket-close rejections are explicitly caught to avoid unhandled promise rejections.
- Use the Worker Free plan for low/moderate concurrent TCP sessions only; the plan's CPU, subrequest, memory, and connection limits still apply. A Worker cannot guarantee unlimited concurrent users or immunity from Cloudflare 1101.
- Monitor Worker logs and Cloudflare analytics; do not raise request caps blindly. Keep Telegram bot/control-plane and tunnel traffic within their respective budgets.

## Administrator commands

- `/vpn_mode auto|manual` — choose delivery mode.
- `/vpn_enable` / `/vpn_disable` — allow or stop new VPN orders.
- `/vpn_pause [minutes]` / `/vpn_resume` — pause or resume provisioning.
- `/vpn_limit 1..500` — set hourly provisioning ceiling.
- `/vpn_admin` — open interactive VPN controls.
- `/vpn_status` — show mode and active-service count.
- `/vpn_reconcile` — inspect uncertain panel provisioning records.


## Automatic fresh-database setup

The Worker now bundles migrations 0001–0011 and initializes a fresh D1 database on the first request to `/`, `/health`, or the Telegram webhook. It does not read or connect to the previous account's database. Keep the `DB` D1 binding pointed at the new database. Initialization is versioned and guarded by a short D1 lease so concurrent first requests do not run the schema at the same time. You do not need to run a separate SQL command for a new deployment.

## Private subscription links

Worker-issued VPN services also receive a private, unguessable subscription URL at `/sub/{token}`. Supported formats are:

- `?format=raw` (default), `?format=xray`, or `?format=auto`
- `?format=base64`
- `?format=clash` or `?format=mihomo`
- `?format=sing-box`

The token is stored in the configured KV namespace and expires with the service. Disabling a Worker-native service revokes its subscription token. Panel-backed services retain the subscription URL returned by the panel.

## Clean Cloudflare IP candidates

Optionally set the Worker variable `CLEAN_IP_POOL` to a JSON array such as:

```json
[
  {"ip":"203.0.113.10","isp":"ISP-A","latencyMs":42},
  {"ip":"198.51.100.20","isp":"ISP-B","latencyMs":67}
]
```

A compact comma-separated form is also accepted: `203.0.113.10|ISP-A|42,198.51.100.20|ISP-B|67`. Only syntactically valid IPv4/IPv6 candidates are used; the lowest-latency candidates are rotated across generated VLESS links. The Worker hostname remains the TLS SNI and WebSocket Host. If the pool is empty, the Worker hostname is used directly. Candidate quality is not verified by the Worker; supply IPs already tested from the target networks.


## Admin-issued dedicated services

The Telegram VPN admin menu includes **ساخت سرویس اختصاصی کاربر**. The wizard asks for a Telegram numeric ID and a validity period in days. Entering `0` means no expiry; entering `1`–`3650` sets that many days. With the four-protocol panel backend configured, the wizard issues the complete VLESS/VMess/Shadowsocks/Trojan mix with unlimited traffic; otherwise the general VPN admin wizard provisions the Worker-native VLESS/Trojan TCP mix. Separately, the main-owner-only private wizard creates ten configs for the owner himself and returns a private subscription URL. A validity of 0 means no expiry. The revoke flow disables the service, invalidates native credentials, and removes its stored config snapshot. Native mode requires `VLESS_HOST`; `VLESS_SECRET` enables VLESS, while Trojan can be used as fallback.


The IP import accepts Nova Radar-style `IP:PORT#NAME` candidates as well as the structured JSON/pipe format. The supplied port is treated as scan metadata; generated VLESS links use port 443. Set `VPN_NODE_TEMPLATE` to customize names, for example `{ISP}-{CITY}-{INDEX}`; supported placeholders are `{INDEX}`, `{ISP}`, `{CITY}`, `{COUNTRY}`, `{IP}`, and `{HOST}`.


The Telegram-imported IP list in KV takes precedence over `CLEAN_IP_POOL` / `CLEAN_IPS` Worker variables. Clearing the imported list restores the environment-variable list, or the Worker hostname if neither is configured.


Nova Radar itself is a client-side TCP/TLS scanner. This Worker does not pretend to run that scanner from the Cloudflare edge: import its tested `IP:PORT#NAME` results using the Telegram admin menu. The imported candidates are sorted by the supplied latency value when one is provided; without latency metadata they are kept as a round-robin pool.


## Admin service limits and Cloudflare-native boundaries

The Telegram admin wizard accepts validity days, total quota in GB, and daily quota in GB. Zero means no expiry, unlimited total quota, or unlimited daily quota respectively. When `PANEL_API_URL` plus its admin credentials are configured, the backend receives those quota/expiry values and issues the configured six-entry mix (2 VLESS, 1 VMess, 2 Shadowsocks, 1 Trojan). When running Worker-native mode, the native VLESS + Trojan-over-WebSocket/TCP mix is enabled; it is unlimited-only. A non-zero byte quota is rejected in native mode rather than silently pretending to enforce it.

Cloudflare Workers' Socket API is TCP, not a general UDP/WireGuard/WARP data plane. Voice/video UDP relay and WARP call support therefore need a separate WARP-capable node or a backend. The Worker does not host a full Xray/sing-box core, so VMess and Shadowsocks are provided through the configured backend rather than advertised as native Worker protocols.

Nova Radar performs client-side TCP/TLS measurements against the user's current ISP. A Worker edge request cannot reproduce that client-side per-ISP measurement reliably. The admin menu therefore imports the Radar's exported candidate IPs and applies the supplied latency order; it does not claim to scan or verify IPs itself. The Worker also does not currently mirror subscriptions to GitHub or implement client-side fragmentation/resistance policies; those require a separate client, GitHub credentials, or transport features outside this Worker tunnel.


For domain failover, set `VLESS_HOST_FALLBACKS` to comma-separated custom hostnames that are also routed to this same Worker. Native VLESS configs spread their SNI/Host values across the primary and fallback hostnames while keeping the clean-IP pool. Set `SUBSCRIPTION_HOST` to a stable hostname for subscription URLs if it differs from `VLESS_HOST`; that hostname must also route `/sub/*` to this Worker.


The native Worker route set is `/vless` and `/trojan`. Trojan supports TCP CONNECT over WebSocket and per-user credentials; UDP ASSOCIATE is intentionally rejected. Admin revoke marks each issued VLESS/Trojan credential disabled in KV, including permanent credentials.
