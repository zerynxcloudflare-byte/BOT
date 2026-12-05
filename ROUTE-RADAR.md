# Route Radar (Worker side)

This repository's scheduled GitHub Action performs all scanning outside the request-serving Cloudflare Worker.

- Four candidate feeds are combined; every candidate is filtered back to official Cloudflare IPv4 ranges.
- Up to 256 unique edge IPs are sampled and tested on the six TLS ports Cloudflare supports for proxied traffic: 443, 8443, 2053, 2083, 2087 and 2096.
- A bounded TCP sweep selects the 96 quickest IP/port pairs; each then receives three certificate-verified TLS + SNI + Worker-health probes.
- A route must pass at least two of three deep probes. The Worker independently validates Cloudflare CIDR, port, target hostname and success count.
- Only the best 64 verified IP/port routes are published; the host-bound pool expires after four hours.
- GitHub OIDC tokens are short-lived and restricted to this repository's `main` branch and exact workflow. No static publishing secret is stored.
- A failed or empty scan never replaces the last known-good pool.

The schedule runs every 15 minutes. Set the repository Actions variable `WORKER_HOST` to the exact deployed Worker hostname (without `https://`) before enabling the Radar schedule. The workflow deliberately has no hard-coded fallback target: if the variable is missing, the scan fails preflight and the watchdog does not dispatch recovery runs. Manual runs may supply a temporary `worker_host` override. Set `dry_run=true` to perform the full TCP/TLS/Worker-health scan while skipping OIDC issuance and pool publication.

Client-side URL-test groups then measure route latency from each user's own network and select a suitable route. GitHub runner latency is a global screening signal, not a promise of per-ISP latency.