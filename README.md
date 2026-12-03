<div align="center">

<img src="./docs/assets/logo.svg" alt="FinalProxyCenter" width="128">

# FinalProxyCenter

**Live usage, analytics and limit forecasts for CLI Proxy API, plus the full management center.**

Final Factory's fork of [CLI Proxy API Management Center](https://github.com/router-for-me/Cli-Proxy-API-Management-Center) (CPAMC), the web panel for [CLI Proxy API](https://github.com/router-for-me/CLIProxyAPI).<br>
It keeps every CPAMC page and adds Live, Analytics and Limits & Forecast, backed by a small companion service. CLI Proxy API itself stays unchanged.<br>
Based on CPAMC **v1.29.4** ([how we follow CPAMC](docs/upstream.md)).

[![Backend: v8](https://img.shields.io/badge/Backend-v8-5865F2?style=flat-square)](https://github.com/router-for-me/CLIProxyAPI)
[![Releases](https://img.shields.io/github/v/release/FinalFactory/FinalProxyCenter?style=flat-square&label=Release&color=0F766E)](https://github.com/FinalFactory/FinalProxyCenter/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-64748B?style=flat-square)](LICENSE)

[How it works](#how-it-works) · [Screenshots](#screenshots) · [Get started](#get-started) · [Install and update](docs/insights.md#linux-server-or-lxc-container-install-script) · [Development](#development) · [Releases](https://github.com/FinalFactory/FinalProxyCenter/releases)

</div>

---

## How it works

A setup has three parts. The last two come from this repository.

| Part | What it is | Port |
| --- | --- | --- |
| **CLI Proxy API** (CPA) | The proxy itself, a separate project. Your AI clients send their requests to it, and it manages the provider accounts and keys. Unchanged. | 8317 |
| **Panel** | The web interface: every CPAMC page plus Live, Analytics and Limits & Forecast. A single HTML file. | served by the companion |
| **Companion** | A small service that serves the panel, records usage history in a database and passes all management calls on to CPA. | 8318 |

```
AI clients ──────────► CLI Proxy API :8317 ──────────► AI providers
                               ▲
                               │  management API (passed through),
                               │  live usage feed, quota checks
                               │
browser ─────────────► companion :8318
                         ├── serves the panel
                         └── /insights/api ──► SQLite history (Live, Analytics, Limits)
```

**Why the companion has its own port.** The original CPAMC has no server of its own: CPA downloads its `management.html` and serves it on port 8317, next to the API. That works because the CPAMC pages only show what CPA knows right now. CPA keeps no request history; it publishes each usage record once and then forgets it. The new pages need a service that is always listening and stores those records. That service is the companion. Because it runs anyway, it also serves the panel, on its own port.

Once you use the companion, you can turn off CPA's built-in panel. Port 8317 then only serves the API, and your AI clients keep using it as before.

> [!NOTE]
> Don't route AI traffic (`/v1/...`) through the companion. It only carries the panel and management calls.

## What it adds

- **Live**: real-time throughput, tokens, API value and the request stream.
- **Analytics**: trends from 1 hour to 1 year by model, provider, account, API key, client IP, client tool, session or endpoint, a heatmap, latency percentiles, failures, a request explorer and CSV export. See [who uses the limit](docs/insights.md#who-uses-the-limit), including usage per project.
- **Limits & Forecast**: Claude and Codex subscription windows with pace, a limit forecast, daily budgets and reset history, plus a combined forecast across all accounts of one provider.

All other pages are CPAMC's, unchanged (see [Management pages](#management-pages)).

### Screenshots

These show the [demo](#try-the-demo), with simulated accounts and traffic.

**Live**: requests as they arrive, with throughput, tokens and API value per second.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/live-dark.png">
  <img src="docs/screenshots/live-light.png" alt="Live page with throughput charts and the request stream">
</picture>

**Analytics**: a week of usage by model, with latency percentiles, failures and the request explorer.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/analytics-dark.png">
  <img src="docs/screenshots/analytics-light.png" alt="Analytics page showing a week of usage by model">
</picture>

**Who uses the limit**: the same week grouped by client IP, with the conversations (sessions) that used the most tokens. Group or filter by client IP, client tool, session or API key. With one API key per project, the API-key view shows usage per project ([how](docs/insights.md#usage-per-project)).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/clients-dark.png">
  <img src="docs/screenshots/clients-light.png" alt="Analytics grouped by client IP: tokens per hour stacked by four client addresses, and a breakdown of the sessions that used the most tokens">
</picture>

**Limits & Forecast**: subscription windows with pace, forecast, daily budget and reset history.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/limits-dark.png">
  <img src="docs/screenshots/limits-light.png" alt="Limits and Forecast page with Claude and Codex accounts">
</picture>

**Combined forecast**: with several subscriptions of one provider, one panel tells you whether this week is a problem. In the demo, two of three Claude Max 20x accounts run into their weekly limit and the third doesn't. Each account on its own looks alarming, but the combined pool still lasts until the next reset, with about 20% left at its lowest point. Shares follow the plans, and the forecast shows each reset freeing a third of the capacity.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/combined-dark.png">
  <img src="docs/screenshots/combined-light.png" width="560" alt="Combined weekly limit of three Claude accounts: two are at their limit, the pool still lasts until the next reset">
</picture>
</p>

### Try the demo

`bun run demo` starts the panel and the companion on simulated data. You need no CLI Proxy API and no accounts. It seeds five weeks of history for three Claude Max 20x and two Codex Pro subscriptions plus an API-key provider, then keeps producing live traffic. Open `http://127.0.0.1:18318/` and sign in with the management key `demo`. Only the Live, Analytics and Limits pages have data. The simulated CPA implements only what those pages need, so the other pages stay mostly empty. Details: [docs/insights.md](docs/insights.md#demo-with-simulated-data).

## Get started

You need **CLI Proxy API 8.0 or newer** and its **management key** (`management.secret-key` in CPA's `config.yaml`).

1. **Enable usage statistics** in CPA's `config.yaml`:

   ```yaml
   observability:
     usage:
       usage-statistics-enabled: true
   ```

   **Behind a reverse proxy**, also let CPA trust that proxy, or every request is recorded with the proxy's IP and the client-IP view shows only one address. Add the IP the proxy connects to CPA from (under **Config Panel → Access & Authentication → Trusted proxies**, or in `config.yaml`), make sure the proxy sends `X-Forwarded-For`, and restart CPA:

   ```yaml
   server:
     trusted-proxies:
       - 127.0.0.1   # the reverse proxy's own IP or CIDR, nothing broader
   ```

   Requests recorded before the change keep the proxy's IP. [Details](docs/insights.md#behind-a-reverse-proxy).

2. **Install the companion** on the same host as CPA. Any Debian or Ubuntu system with systemd works, such as an LXC container, a VM or bare metal. Run as root:

   ```sh
   curl -fsSLO https://github.com/FinalFactory/FinalProxyCenter/releases/latest/download/install.sh
   bash install.sh
   ```

3. **Configure and start it.** Put the management key into `/etc/finalproxycenter/insights.env` as `CPA_MANAGEMENT_KEY=…`. To open the panel from other machines, also set `HOST=0.0.0.0` and `ALLOW_REMOTE=true`. Then run `systemctl start finalproxycenter-insights`.

4. **Open `http://<host>:8318/`** and sign in with the management key.

5. **Optional, once you're happy:** turn off CPA's original panel with `management.disable-control-panel: true` in CPA's `config.yaml`. Both panels can run side by side until then, but don't save the configuration from both at once.

Update with `finalproxycenter-update`, and go back with `finalproxycenter-update --rollback`. Docker, building from source, all settings and security notes: [docs/insights.md](docs/insights.md).

> [!NOTE]
> The **management key** signs you into the panel. Client keys in `access.api-keys` authorize requests to the proxy. The two are not interchangeable.

<details>
<summary><strong>Other setups</strong></summary>

- **Docker:** run the companion in CPA's network namespace; see [docs/insights.md](docs/insights.md#docker) and `deploy/docker-compose.yml`.
- **The panel without the companion:** every release also contains `management.html`, a drop-in for CPA's built-in panel. CPA can serve it on port 8317 if you set `management.panel-github-repository` to this repository (not tested yet). The CPAMC pages then work as usual. Live, Analytics and Limits still need a companion and ask for its address once.

</details>

<details>
<summary><strong>Connection settings & remote access</strong></summary>

When the companion serves the panel, the panel connects through it automatically. Otherwise the panel accepts addresses such as `localhost:8317`, `https://example.com:8317`, or `http://example.com:8317/v8/management`; the management suffix is removed automatically.

Management requests use `Authorization: Bearer <MANAGEMENT_KEY>`. Remote access directly to CPA may require `management.allow-remote: true` on the server. See the [backend documentation](https://github.com/router-for-me/CLIProxyAPI) for authentication rules and server-side limits.

</details>

<details>
<summary><strong>Upgrading from v7</strong></summary>

Upgrade the backend first and back up `config.yaml`. The backend returns the v8 configuration layout on reads; a successful v8 configuration write migrates the stored file. The editor only writes v8 fields:

- `access.api-keys`: client keys for accessing the proxy.
- Top-level `api-keys`: upstream provider groups.

</details>

## Management pages

The pages that come from CPAMC, unchanged. The CPAMC release they come from is named at the top of this README and on the System page; if one of them misbehaves, see [Updating from CPAMC](docs/upstream.md). They use CPA's **v8 Management API** (`/v8/management`) and v8 configuration layout, with no v0 fallback.

| Area | What you can do |
| --- | --- |
| **Dashboard** | See connection status, server version, build date, and model availability at a glance. |
| **Configuration** | Edit common settings and client keys visually, or use the YAML editor with search, highlighting, and a save diff preview. |
| **AI providers** | Configure Gemini, Codex, Claude, Vertex, and OpenAI-compatible providers; manage keys, headers, proxies, and model mappings. |
| **Auth files & OAuth** | Upload, download, and organize credentials; connect supported providers with OAuth or device flows; manage model aliases and exclusions. |
| **Quotas** | Inspect quota and usage information for supported providers, including Claude, Antigravity, Codex, Kimi, and xAI/Grok. |
| **Logs** | Follow logs with auto-refresh, search, hide management traffic, and download request error logs. |
| **Plugins** | Access plugin management when the connected backend advertises support. |
| **System** | Check for updates, inspect available models, and clear local login data. |

Supports **English, 简体中文, 繁體中文, and Русский**, with browser-language detection and a manual language switch. Responsive layouts support desktop, tablet, and mobile use in modern Chrome, Firefox, Safari, and Edge.

## Building

Use **Bun 1.4.3**:

```bash
bun install --frozen-lockfile
bun run build          # the panel: dist/index.html, one file with everything inlined
bun run server:build   # the companion: dist-server/finalproxycenter-insights
```

`bun run package v1.2.3` builds the release assets into `release/`: `install.sh`, a package per architecture (companion, panel, systemd unit and settings template), `management.html` (the panel on its own) and `SHA256SUMS`.

<details>
<summary><strong>Release details</strong></summary>

- Development happens on Final Factory's own Git server; this GitHub repository is a mirror of it.
- A `vX.Y.Z` tag pushed there is mirrored here and triggers [the release workflow](.github/workflows/release.yml), which builds and publishes the release.
- The version is injected at build time from `VERSION`, then git tags, then the package version, with `dev` as the final fallback.
- FinalProxyCenter has its own version line, independent of CPAMC's. Release notes start with the CPAMC version the release is based on (`CPAMC_VERSION`).

</details>

## Development

```bash
bun install --frozen-lockfile
bun run dev
```

Open `http://localhost:5173` and connect to your backend instance. To work on the new pages without a real CPA, use `bun run demo`. To bring in a newer CPAMC release, follow [Updating from CPAMC](docs/upstream.md).

**Built with** React 19 · TypeScript 6 · Vite 8 · Zustand · Axios · React Router 7 · Motion · CodeMirror 6 · SCSS Modules · i18next. The companion runs on Bun with SQLite.

| Command | Purpose |
| --- | --- |
| `bun run dev` | Start the Vite dev server |
| `bun run build` | TypeScript compilation + production build of the panel |
| `bun run preview` | Serve the built panel locally |
| `bun run demo` | Run the panel and companion on simulated data ([details](docs/insights.md#demo-with-simulated-data)) |
| `bun run server:start` | Run the companion from source |
| `bun run test` | Run Bun tests |
| `bun run lint` | Run ESLint; warnings are not treated as failures |
| `bun run type-check` | Run `tsc --noEmit` |
| `bun run verify` | Run tests, lint, the companion typecheck, and build |
| `bun run format` | Format source files with Prettier |

Issues and pull requests are welcome. Include reproduction steps, backend and panel versions, screenshots for UI changes, and verification results. Pull requests are merged on Final Factory's Git server and then show up here as merged. See [AGENTS.md](AGENTS.md) for repository conventions.

## Security

- Treat the management key as a secret. It signs you into the panel and the companion.
- When **remember password** is enabled, the key is stored in browser storage with reversible obfuscation, **not encryption**. Use a trusted device or a dedicated browser profile.
- The companion only accepts connections from the same machine unless you set `ALLOW_REMOTE=true`. CPA treats management calls passed on by the companion as local, so open it to your network only behind a trusted network or reverse proxy.
- The companion never stores or shows API keys in clear text; client keys are kept only as fingerprints.

## Troubleshooting

<details>
<summary><strong>Connection or authentication problems</strong></summary>

- **Cannot connect / 401:** check the address and the management key. Remote connections may require remote management to be enabled.
- **Panel unreachable from another machine:** set `HOST=0.0.0.0` and `ALLOW_REMOTE=true` in `/etc/finalproxycenter/insights.env` and restart the companion.
- **Repeated authentication failures:** the server may temporarily block remote IPs.

</details>

<details>
<summary><strong>Live, Analytics or Limits stay empty</strong></summary>

- Check that `observability.usage.usage-statistics-enabled` is `true` in CPA's configuration.
- Only one tool can read CPA's usage feed. Stop any other tool that polls `/v8/management/observability/usage/queue`.
- Requests CPA rejects before routing (for example an unknown model) produce no usage record.
- Limits only covers Claude and Codex subscription (OAuth) accounts.
- Check the companion's log: `journalctl -u finalproxycenter-insights -f`.

</details>

<details>
<summary><strong>Analytics shows only the reverse proxy's IP</strong></summary>

- CPA ignores `X-Forwarded-For` unless the proxy is listed in `server.trusted-proxies`. Add the proxy's IP, restart CPA, and check that the proxy sends the header. See [behind a reverse proxy](docs/insights.md#behind-a-reverse-proxy).

</details>

<details>
<summary><strong>Missing pages, unsupported features, or failed tests</strong></summary>

- **Logs page missing:** enable “Logging to file” in Basic Settings.
- **Feature unsupported:** check the backend version and whether the relevant endpoint is enabled. Some capabilities depend on backend support.
- **Model list unavailable:** querying `/v1/models` requires at least one proxy API key.
- **OpenAI provider test fails:** this test runs in the browser and depends on the provider's network reachability and CORS policy. Failure does not necessarily mean the backend cannot reach it.

</details>

---

<div align="center">

[CLI Proxy API](https://github.com/router-for-me/CLIProxyAPI) · [Original CPAMC](https://github.com/router-for-me/Cli-Proxy-API-Management-Center) · [Report an issue](https://github.com/FinalFactory/FinalProxyCenter/issues) · [MIT License](LICENSE) · [Support on Ko-fi](https://ko-fi.com/finalfactory)

</div>
