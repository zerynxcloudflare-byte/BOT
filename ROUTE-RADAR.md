# Route Radar (Worker side)

This repository's scheduled GitHub Action performs all scanning outside the request-serving Cloudflare Worker.

- Bounded TCP reachability sweep across sampled official Cloudflare IPv4 ranges.
- Three TLS + Worker health probes for each shortlisted edge IP.
- At least two successful deep probes are required.
- Results are ranked by median latency, jitter and probe success rate.
- Only the best 64 verified candidates are sent to the Worker.
- The Worker stores the pool in KV for four hours; an empty scan never overwrites a working pool.

Set the repository Actions variable `WORKER_HOST` if the hostname in `wrangler.toml` is not the deployed Worker hostname. The scheduled job runs every 30 minutes. Manual runs accept a hostname override.
