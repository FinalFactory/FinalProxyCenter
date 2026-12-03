# Architecture

- [2026-11-18] Companion (`server/`, Bun) subscribes to CPA's RESP `usage` channel on the API port, drains `/v8/management/observability/usage/queue` after every (re)subscribe, dedupes by execution/request id (INSERT OR IGNORE).
- [2026-11-18] Limit sampling reuses CPAMC's quota code (`apiCallApi`, `build*QuotaWindows`) with `t` = identity so labels stay i18n keys; samples stored on change or hourly (FinalToken policy).
- [2026-11-18] SQLite (bun:sqlite, WAL): `requests`, `limit_samples`, `accounts`, `meta`. Cost is computed at query time from the price table so price edits apply to history.
- [2026-11-18] The companion serves the SPA and proxies all non-`/insights` paths to CPA, so one origin works for CPAMC and insights; the UI also probes a stored custom base.
- [2026-11-18] Live page: SSE snapshot + request events folded immutably (`applyEvents`), flushed every 250 ms; 16 minutes of per-second buckets client-side.
- [2026-11-18] Insights number/date formatting uses the UI language (`displayLocale()`), not the browser locale, to avoid mixed separators.

- [2026-11-30] Our deployment is an LXC container, not Docker: release packages (`scripts/packageRelease.ts`) + `deploy/install.sh` with releases/<v> + `current` symlink, health-checked switch (version in /insights/api/health) and automatic rollback. Version is injected via `--define __FPC_VERSION__`.
- [2026-11-30] Gitea is the source of truth; a Gitea push mirror (HTTPS, fine-grained token: Contents + Workflows write, sync on commit + 8h) force-copies all branches and tags to public GitHub `FinalFactory/FinalProxyCenter`. Never commit on GitHub; release = push a `v*` tag to Gitea, GitHub Actions builds it.
- [2026-11-30] `bun run demo` (`scripts/demo/`): the real companion (unchanged child process) against a fake CPA that multiplexes RESP + HTTP on one port; a seeded deterministic simulation feeds both the 35-day history seed and live traffic, and its per-account ledger drives the Claude/Codex usage payloads. README screenshots (`docs/screenshots/`) come from it.
- [2026-12-02] Combined limits (`model/combinedForecast.ts`, built in `server/limits.ts`): long windows grouped by `seriesKey` across accounts (≥2). Shares come from plans (`model/planWeights.ts`): equal plans split equally, Claude Pro/Max5x/Max20x = 1/5/20, anything else → no forecast. Demand = share-weighted rise of each account's used % between samples. Simulation drains the earliest-resetting account first.
- [2026-12-03] Who-uses-the-limit dimensions (clientIp, client, session) come from CPA's existing usage record; no CPA change. `ANALYTICS_DIMENSIONS` in `contracts.ts` is the single list (server SQL map in `store.ts`). `client` = UA product token (`model/clients.ts`), stored as a column (schema v2, backfilled on open). Per-project usage = one client API key per project; names come from upstream's browser-local key names, matched to the companion fingerprint in the panel (`insights/apiKeyNames.ts`), never sent to the companion. Exact project detection would need a CPA plugin (request body); not done.

## Archive
