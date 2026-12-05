# ZERYNX Bot Worker deployment

## Cloudflare Workers Builds

The Radar endpoint is part of `src/features/radar.js`. The source repository contains it, but the currently deployed Workers returned HTTP 405 for `GET /api/radar/status`. That means the live Worker does not yet expose the repository's Radar status/ingest handler.

In Cloudflare Dashboard, open the matching Worker and verify **Settings → Builds & Deployments**:

- Production branch: `main`
- Build command: `npm run build` (syntax checks and Wrangler dry-run)
- Deploy command: `npm run deploy`

Important: `npm run build` is a dry-run bundle check (`wrangler deploy --dry-run`); it does not deploy the Worker. The `deploy` script applies D1 migrations and then runs `wrangler deploy`.

After deployment, verify:

```sh
curl -i https://<VLESS_HOST>/api/radar/status
```

Expected: HTTP 200 with a JSON status payload. HTTP 405 means the currently deployed Worker is still running code that does not expose the Radar handler; do not enable pool ingestion until this check passes.

## Radar safety

- The scheduled workflow checks the status endpoint before probing or publishing.
- The watchdog pauses recovery dispatch while the status endpoint is unhealthy.
- The hardening-branch live probes are non-publishing; production ingestion only runs from the default branch schedule after the Worker exposes the endpoint.
