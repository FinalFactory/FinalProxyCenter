# Insights: Live, Analytics and Limits

FinalProxyCenter is CPAMC plus three pages that need history CLIProxyAPI does not keep:

| Page | What it shows |
| --- | --- |
| **Live** | Every request as it happens (SSE): requests, tokens and API value today, tokens/s, requests/min, latency, a rolling 1/5/15-minute throughput chart, the request stream and the model mix. |
| **Analytics** | Any range from 1 hour to 1 year: totals with change against the previous period, a stacked series by model / provider / account / API key / endpoint, a breakdown you can click to filter, a weekday × hour heatmap, token mix, latency and TTFT percentiles, failures, a paged request explorer and CSV export. |
| **Limits & Forecast** | Claude and Codex subscription windows per account: used %, pace against an even spread, when the limit is hit at the current pace, a recent-rate forecast, typical use at reset, a daily budget for today and later days, the burn-up chart against the previous window, use per day, and reset history with API value per window and per 1 %. |

These pages are served by the **insights companion** (`server/`), a small Bun service that runs next to CLIProxyAPI. Every other CPAMC page works unchanged with or without it.

## How it works

```
browser ──► companion :8318 ──┬─► /insights/api/*   (its own API, SQLite)
                              ├─► everything else   (proxied to CPA, incl. /v8/management)
                              └─► /, /management.html (the panel)
companion ──RESP SUBSCRIBE usage──► CPA :8317   (live usage records)
companion ──/v8/management/api-call─► CPA       (quota sampling, same code as the Quota page)
```

- **Usage feed.** The companion authenticates to CPA's RESP endpoint on the API port with the management key and subscribes to the `usage` channel. After every (re)connect it drains `/v8/management/observability/usage/queue`, so records produced while it was down are not lost if they are still within CPA's retention. Records are de-duplicated by id.
- **Limit sampling.** Every `QUOTA_INTERVAL_SECONDS` it loads the auth files and reads each Claude and Codex OAuth account's quota windows using CPAMC's own provider code. A sample is stored when it changes, and at least hourly otherwise. Forecasts and budgets use the FinalToken algorithms (`src/features/insights/model/`).
- **Cost** is an *API-equivalent value* at list prices (`src/features/insights/model/pricing.ts`), computed at query time, so price changes apply to history. A model without a price is shown as unpriced, never as free.

## Requirements in CLIProxyAPI

```yaml
management:
  secret-key: "…"                # the companion needs the management key
observability:
  usage:
    usage-statistics-enabled: true
    redis-usage-queue-retention-seconds: 600   # optional: longer catch-up window after restarts (max 3600)
```

- CLIProxyAPI ≥ 8.0, not in Home mode (Home mode has no local usage output).
- **Only one consumer can own the usage queue.** While the companion is subscribed, CPA publishes to it instead of queueing; its catch-up drain pops the queue. Other tools that poll `/usage/queue` (or LPOP over RESP) will see nothing. Run one consumer.
- Requests CPA rejects before routing (for example an unknown model) produce no usage record.

## Running it

Open the panel through the companion (`http://host:8318/`). It discovers the companion on its own origin. When the panel is served elsewhere (for example by CPA itself), open **Live** and enter the companion address once.

### Docker

```sh
docker build -t finalproxycenter .
docker run -d --name finalproxycenter --network container:cli-proxy-api \
  -e CPA_MANAGEMENT_KEY=… -e ALLOW_REMOTE=true -v finalproxycenter-data:/data finalproxycenter
```

`deploy/docker-compose.yml` shows the same next to a CPA service. Sharing CPA's network namespace keeps CPA's management API local-only.

### Binary / systemd

```sh
bun install --frozen-lockfile
bun run build && bun run server:build      # dist/index.html + dist-server/finalproxycenter-insights
CPA_MANAGEMENT_KEY=… STATIC_DIR=dist ./dist-server/finalproxycenter-insights
```

`deploy/finalproxycenter-insights.service` is a hardened systemd unit for the binary.

### Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `CPA_MANAGEMENT_KEY` | — (required) | CLIProxyAPI management key. Also the key the panel uses for the companion API. |
| `CPA_URL` | `http://127.0.0.1:8317` | CLIProxyAPI base URL (HTTP API and RESP feed). |
| `HOST` / `PORT` | `0.0.0.0` / `8318` | Listen address. |
| `ALLOW_REMOTE` | `false` | Allow non-loopback clients. Off by default because CPA trusts proxied management calls as local. |
| `DATA_DIR` | `./data` | SQLite database directory. |
| `STATIC_DIR` | — | Directory with the built `index.html` to serve as the panel. |
| `QUOTA_INTERVAL_SECONDS` | `300` | Limit sampling interval; `0` turns sampling off, otherwise ≥ 60. |
| `RETENTION_DAYS` | `400` | Request history kept. Limit samples are kept as long as their account. |
| `PRICES_FILE` | — | JSON `{ "model": { "input": 3, "output": 15, "cacheRead": 0.3, "cacheWrite": 3.75 } }` in USD per million tokens, merged over the defaults. |

## Security

- Every companion API call needs the management key (bearer, compared in constant time). Repeated failures from one address are throttled.
- With `ALLOW_REMOTE=false`, non-loopback clients get 403 for both the companion API and the proxied CPA paths. Enable it only with the management key set to a strong value, and put TLS in front for anything beyond a trusted LAN. The CSV export is fetched with the key in a header, never in the URL.
- Client API keys are stored only as a fingerprint and a masked label. CPA reports the upstream provider key as the request *source* for API-key credentials; the companion masks it before storing.
- The database holds request metadata (models, accounts, client IPs, user agents, token counts), never prompts or responses. Protect `DATA_DIR` accordingly.
