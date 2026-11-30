<div align="center">

<img src="./docs/assets/logo.svg" alt="FinalProxyCenter" width="128">

# FinalProxyCenter

**Live usage, analytics and limit forecasts for CLI Proxy API, plus the full management center.**

Final Factory's fork of [CLI Proxy API Management Center](https://github.com/router-for-me/Cli-Proxy-API-Management-Center).<br>
It keeps everything CPAMC does and adds Live, Analytics and Limits & Forecast pages, backed by a small companion service.

[![Backend: v8](https://img.shields.io/badge/Backend-v8-5865F2?style=flat-square)](https://github.com/router-for-me/CLIProxyAPI)
[![Releases](https://img.shields.io/github/v/release/FinalFactory/FinalProxyCenter?style=flat-square&label=Release&color=0F766E)](https://github.com/FinalFactory/FinalProxyCenter/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-64748B?style=flat-square)](LICENSE)

[What it adds](#finalproxycenter-additions) · [Screenshots](#screenshots) · [Install and update](docs/insights.md#linux-server-or-lxc-container-install-script) · [Get started](#quick-start) · [Development](#development) · [Releases](https://github.com/FinalFactory/FinalProxyCenter/releases)

</div>

---

## One place to manage your instance

From everyday configuration to troubleshooting, keep the essentials close at hand.

| Configure | Connect | Observe |
| --- | --- | --- |
| Edit settings visually or in YAML, with a diff before saving. | Manage provider keys, auth files, and OAuth flows. | Check instance status, provider quotas, and request logs. |

**Single-file deployment** · **Responsive layout** · **Four UI languages**

> [!IMPORTANT]
> Requires **CLI Proxy API ≥ 8.0.0**; the latest v8 release is recommended. This repository is the management UI, not the proxy — it does not forward traffic. It uses the **v8 Management API** (`/v8/management`) and v8 configuration layout, with no v0 fallback. Plugin resources and custom extensions retain their backend-declared paths.

## FinalProxyCenter additions

This fork adds three pages backed by a small companion service that stores CLI Proxy API usage and limit history:

- **Live**: real-time throughput, tokens, API value and the request stream.
- **Analytics**: trends from 1 hour to 1 year by model, provider, account, API key or endpoint, a heatmap, latency percentiles, failures, a request explorer and CSV export.
- **Limits & Forecast**: Claude and Codex subscription windows with pace, a limit forecast, daily budgets and reset history.

Everything else is CPAMC unchanged. Install and update on a Linux server or LXC container with the release `install.sh` (checksum-verified, health-checked, automatic rollback), or run the Docker image. Setup, configuration and security notes: [docs/insights.md](docs/insights.md).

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

**Limits & Forecast**: subscription windows with pace, forecast, daily budget and reset history.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/limits-dark.png">
  <img src="docs/screenshots/limits-light.png" alt="Limits and Forecast page with Claude and Codex accounts">
</picture>

### Try the demo

`bun run demo` starts the panel and the companion on simulated data. You need no CLI Proxy API and no accounts. It seeds five weeks of history for two Claude and two Codex subscriptions plus an API-key provider, then keeps producing live traffic. Open `http://127.0.0.1:18318/` and sign in with the management key `demo`. Only the Live, Analytics and Limits pages have data. The simulated CPA implements only what those pages need, so the other pages stay mostly empty. Details: [docs/insights.md](docs/insights.md#demo-with-simulated-data).

## Quick start

The UI is bundled with [CLI Proxy API](https://github.com/router-for-me/CLIProxyAPI). No separate frontend deployment is needed for the standard setup.

1. Start your CLI Proxy API service.
2. Open `http://<host>:<api_port>/management.html`.
3. Enter your **management key** and connect.

The API address is detected from the page URL and can be changed manually.

> [!NOTE]
> The **management key** signs you into this UI. Client keys in `access.api-keys` authorize requests to the proxy — they are not interchangeable.

<details>
<summary><strong>Connection settings & remote access</strong></summary>

The UI accepts addresses such as `localhost:8317`, `https://example.com:8317`, or `http://example.com:8317/v8/management`; the management suffix is removed automatically.

Management requests use `Authorization: Bearer <MANAGEMENT_KEY>`. Remote access may require `management.allow-remote: true` on the server. See the [backend documentation](https://github.com/router-for-me/CLIProxyAPI) for authentication rules and server-side limits.

</details>

<details>
<summary><strong>Upgrading from v7</strong></summary>

Upgrade the backend first and back up `config.yaml`. The backend returns the v8 configuration layout on reads; a successful v8 configuration write migrates the stored file. The editor only writes v8 fields:

- `access.api-keys`: client keys for accessing the proxy.
- Top-level `api-keys`: upstream provider groups.

</details>

## Features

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

## Deployment

To build your own single-file UI, use **Bun 1.4.3**:

```bash
bun install --frozen-lockfile
bun run build
```

The output is **`dist/index.html`**, with JavaScript, CSS, and bundled assets inlined. The release workflow renames it to `management.html` for backend hosting.

Use `bun run preview` to preview locally. Prefer an HTTP server over opening the file via `file://`, which can encounter browser CORS restrictions.

<details>
<summary><strong>Release details</strong></summary>

- Tags matching `vX.Y.Z` trigger [the release workflow](.github/workflows/release.yml).
- The UI version is injected at build time from `VERSION`, then git tags, then the package version, with `dev` as the final fallback.
- Hash routing and an ES2020 build target keep deployment simple.

</details>

## Development

```bash
bun install --frozen-lockfile
bun run dev
```

Open `http://localhost:5173` and connect to your backend instance.

**Built with** React 19 · TypeScript 6 · Vite 8 · Zustand · Axios · React Router 7 · Motion · CodeMirror 6 · SCSS Modules · i18next.

| Command | Purpose |
| --- | --- |
| `bun run dev` | Start the Vite dev server |
| `bun run build` | TypeScript compilation + production build |
| `bun run preview` | Serve the build locally |
| `bun run demo` | Run the panel and companion on simulated data ([details](docs/insights.md#demo-with-simulated-data)) |
| `bun run test` | Run Bun tests |
| `bun run lint` | Run ESLint; warnings are not treated as failures |
| `bun run type-check` | Run `tsc --noEmit` |
| `bun run verify` | Run tests, lint, and build |
| `bun run format` | Format source files with Prettier |

Issues and PRs are welcome. Include reproduction steps, backend and UI versions, screenshots for UI changes, and verification results. See [AGENTS.md](AGENTS.md) for repository conventions.

## Security

Treat the management key as a secret. When **remember password** is enabled, it is persisted in browser storage using reversible obfuscation — **not encryption**.

Use a trusted device or dedicated browser profile. Enable remote management only after evaluating the exposure of your server.

## Troubleshooting

<details>
<summary><strong>Connection or authentication problems</strong></summary>

- **Cannot connect / 401:** check the API address and management key. Remote connections may require remote management to be enabled.
- **Repeated authentication failures:** the server may temporarily block remote IPs.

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

[CLI Proxy API](https://github.com/router-for-me/CLIProxyAPI) · [Report an issue](https://github.com/router-for-me/Cli-Proxy-API-Management-Center/issues) · [MIT License](LICENSE)

</div>
