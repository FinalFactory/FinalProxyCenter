# Insights: Live, Analytics and Limits

FinalProxyCenter is CPAMC plus three pages that need history CLIProxyAPI does not keep:

| Page | What it shows |
| --- | --- |
| **Live** | Every request as it happens (SSE): requests, tokens and API value today, tokens/s, requests/min, latency, a rolling 1/5/15-minute throughput chart, the request stream and the model mix. |
| **Analytics** | Any range from 1 hour to 1 year: totals with change against the previous period, a stacked series by model / provider / account / API key / client IP / client / session / endpoint, a breakdown you can click to filter, a weekday × hour heatmap, token mix, latency and TTFT percentiles, failures, a paged request explorer and CSV export. |
| **Limits & Forecast** | Claude and Codex subscription windows per account: used %, pace against an even spread, when the limit is hit at the current pace, a recent-rate forecast, typical use at reset, a daily budget for today and later days, the burn-up chart against the previous window, use per day, and reset history with API value per window and per 1 %. With two or more accounts of one provider, a combined forecast per weekly window answers whether all accounts together last: each account's share follows its plan (same plans count equally; Claude Pro, Max 5x and Max 20x count 1, 5 and 20), demand is how fast the accounts' use rises weighted by those shares, and the forecast drains the account that resets first. Without known plan ratios (an unknown plan, an undifferentiated Claude Max, or mixed Codex plans) no combined forecast is shown. |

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

## Who uses the limit

Every usage record says who sent the request, so Analytics can group and filter by it. Pick the grouping under **Group by** (chart) or **Breakdown** (list), and click a breakdown row to filter everything else to it. Combine it with an account filter to see who used up that account.

| Grouping | Where it comes from | Keep in mind |
| --- | --- | --- |
| **Client IP** | The client address CPA resolved for the request. | Behind a reverse proxy this is only the real client if CPA trusts that proxy ([see below](#behind-a-reverse-proxy)). Several machines behind one NAT show as one IP. |
| **Client** | The tool name from the User-Agent, without its version: `claude-cli`, `codex_cli_rs`, `opencode`… | Updates of one tool stay one group. The request explorer shows the full User-Agent on hover. |
| **Session** | The conversation id CPA derives from the request (Claude Code and Codex session metadata, `X-Session-ID` headers, `prompt_cache_key` and similar). Shown by its first 8 characters. | Requests without one are grouped as *Unknown*. Sorting by tokens shows which conversations carry the largest context. |
| **API key** | The client API key the request used, shown by the name you gave it (see below) or masked. | Only a fingerprint of the key is stored. |

### Usage per project

The project a request belongs to isn't part of the usage record. To see it anyway, give every project its own client API key:

1. Add one key per project under **Config Panel → Client API Keys** and give each a name, for example the project name. Names are kept in your browser only, separately for each server, so name the keys in every browser you use. Analytics, the request explorer and the API-key breakdown then show the name instead of the masked key.
2. Use that key in the project. Claude Code reads `env` from the project's `.claude/settings.local.json`: set the variable your setup already uses for the CPA key (`ANTHROPIC_AUTH_TOKEN` or `ANTHROPIC_API_KEY`) there. For Codex, use one profile per project whose provider reads a different `env_key`, or set the variable per directory (for example with direnv).
3. In Analytics, group or break down by **API key**.

Keep these keys out of version control: `.claude/settings.local.json` is meant to stay local.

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

### Behind a reverse proxy

When clients reach CPA through a reverse proxy (nginx, Caddy, Traefik…), CPA sees the proxy as the client. It only uses the forwarded address from `X-Forwarded-For` if the proxy is listed in `server.trusted-proxies`, which is empty by default. Without it, every proxied request is recorded with the proxy's IP, and the **Client IP** view shows one address for all of them.

```yaml
server:
  trusted-proxies:
    - 127.0.0.1        # the address the proxy connects to CPA from (IP or CIDR)
```

- Set it under **Config Panel → Access & Authentication → Trusted proxies** or in `config.yaml`, then **restart CPA**; it reads the list only at startup.
- The proxy must send `X-Forwarded-For`. Caddy and Traefik do by default; nginx needs `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`.
- List only the proxy itself. A broad range lets any client fake its IP with that header.
- Records from before the change keep the proxy's IP; the companion doesn't store the forwarded header, so they can't be corrected afterwards.

## Running it

Open the panel through the companion (`http://host:8318/`). It discovers the companion on its own origin. When the panel is served elsewhere (for example by CPA itself), open **Live** and enter the companion address once.

### Docker

```sh
docker build -t finalproxycenter .
docker run -d --name finalproxycenter --network container:cli-proxy-api \
  -e CPA_MANAGEMENT_KEY=… -e ALLOW_REMOTE=true -v finalproxycenter-data:/data finalproxycenter
```

`deploy/docker-compose.yml` shows the same next to a CPA service. Sharing CPA's network namespace keeps CPA's management API local-only.

### Linux server or LXC container (install script)

For a Debian or Ubuntu host with systemd (an LXC container, a VM or bare metal; x86_64 or aarch64), ideally the same one CPA runs on. Every release ships `install.sh` and a package per architecture (compiled companion, panel, systemd unit, settings template) with `SHA256SUMS`.

```sh
# First install (as root), from the GitHub releases:
curl -fsSLO https://github.com/FinalFactory/FinalProxyCenter/releases/latest/download/install.sh
bash install.sh

# Or from a package you copied over (checked against SHA256SUMS in the same folder):
bash install.sh --file finalproxycenter-1.2.3-linux-x64.tar.gz
```

The first run installs and enables the service but does not start it. Put the management key into `/etc/finalproxycenter/insights.env` (and `HOST=0.0.0.0` plus `ALLOW_REMOTE=true` to open the panel from your LAN), then `systemctl start finalproxycenter-insights`.

| Task | Command |
| --- | --- |
| Update to the latest release | `finalproxycenter-update` |
| Update to a specific release | `finalproxycenter-update --version v1.2.3` |
| Install a copied package | `finalproxycenter-update --file <package>.tar.gz` |
| Go back to the previous release | `finalproxycenter-update --rollback` |
| Status and log | `systemctl status finalproxycenter-insights`, `journalctl -u finalproxycenter-insights -f` |

An update verifies the checksum, checks that the new binary runs on this host, switches `/opt/finalproxycenter/current`, restarts the service and waits until it reports the new version as healthy. If it does not, it switches back to the release that was running and exits with an error. Settings in `/etc/finalproxycenter/insights.env` and the database in `/var/lib/finalproxycenter` are never touched; the newest three releases stay in `/opt/finalproxycenter/releases`.

The unit runs as an unprivileged dynamic user with a read-only system. In an unprivileged Proxmox container that needs the container feature `nesting=1` (the default for new containers); without it the service fails with `226/NAMESPACE`.

To remove it: `systemctl disable --now finalproxycenter-insights`, then delete `/etc/systemd/system/finalproxycenter-insights.service`, `/usr/local/sbin/finalproxycenter-update` and `/opt/finalproxycenter` (and `/etc/finalproxycenter` and `/var/lib/private/finalproxycenter` to drop the settings and history).

### From source

```sh
bun install --frozen-lockfile
bun run build && bun run server:build      # dist/index.html + dist-server/finalproxycenter-insights
CPA_MANAGEMENT_KEY=… STATIC_DIR=dist ./dist-server/finalproxycenter-insights
```

`bun run package v1.2.3` builds the release assets into `release/` (the release workflow runs the same command on a `v*` tag).

### Demo with simulated data

```sh
bun install --frozen-lockfile
bun run demo        # panel: http://127.0.0.1:18318/, management key: demo
```

The demo runs the real companion against a simulated CLI Proxy API (`scripts/demo/`). No CPA, accounts or keys are involved.

- **History:** it seeds a fresh database with 35 days of history:
  - three Claude Max 20x and two Codex Pro subscriptions, with 5-hour and weekly limits. Two of the Claude accounts reach their weekly limit every week and the third doesn't, so the combined forecast shows a pool that still lasts;
  - an API-key provider and four client keys;
  - a working-hours rhythm and occasional failures.

  The data is deterministic for a given start time, so screenshots can be reproduced. The exact percentages depend on where the current time falls in each account's weekly window.
- **Live traffic:** the simulated CPA keeps publishing traffic on its RESP usage feed. It also answers the Claude and Codex usage calls that the limit sampler makes, including the Claude profile call that provides the plan.
- **Pages:** only Live, Analytics and Limits have data. The simulated CPA implements only what those pages need, so the other pages stay mostly empty or show errors.
- **Options:**
  - `--port 18318`: the panel.
  - `--cpa-port 18317`: the simulated CPA.
  - `--host 127.0.0.1`.
  - `--days 35`.
  - `--data <dir>`: the data directory.
- **Data directory:** it defaults to `finalproxycenter-demo` in the system temp folder and is recreated on every start. The demo only deletes a directory that it created itself.
- **Build:** it builds `dist/` first if that folder is missing.

## Running next to the original panel

The companion does not replace anything in CPA, so you can try it while CPA keeps serving the original panel at `http://<cpa-host>:8317/management.html`:

1. Install the companion on CPA's host (see above) and open `http://<host>:8318/`. Both panels use the same management key and edit the same CPA configuration; avoid saving the configuration from both at once.
2. The original panel does not read CPA's usage queue, so it does not take records away from the companion. Stop any other tool that polls `/v8/management/observability/usage/queue`.
3. When you are happy, turn the original panel off in CPA's configuration: `management.disable-control-panel: true`. CPA's API port stays as it is (clients keep using it); only the panel moves to the companion's port. Point bookmarks or the reverse-proxy host for the panel at port 8318.

Do not route the API traffic (`/v1/...`) through the companion: it would sit in the request path and CPA would see every client as local.

Alternatively (not tested yet), CPA can serve this panel itself from its own port: set `management.panel-github-repository` to the GitHub repository with the FinalProxyCenter releases. The Live, Analytics and Limits pages then ask once for the companion address.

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
