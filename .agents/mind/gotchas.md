# Gotchas

- [2026-11-18] CPA v8.0.77 reports the upstream provider key as `source` for API-key credentials; `server/records.ts` masks key-like sources.
- [2026-11-18] Requests CPA rejects before routing (unknown model → 400) produce no usage record.
- [2026-12-03] Upstream CPAMC tags (v1.0.0…v1.29.x) used to sit in `refs/tags` of local clones: they block our own `v1.x` tags and leak into `__APP_VERSION__` via `git describe`. Without any tag, Windows dev builds showed `""` as UI version (`echo ""` in cmd); vite.config now strips it.
- [2026-12-03] `apiKeyFingerprint` (now `@noble` in `model/clients.ts`) must stay byte-identical to the old node:crypto sha256[:16], or stored per-key history splits; a test pins it. Playwright on this machine: pass `executablePath` to the installed `ms-playwright/chromium_headless_shell-*` instead of downloading.
- [2026-11-18] CPA's v8 config puts API-key providers under top-level `api-keys:` (not `upstream:`) and `auth-dir` under `oauth:`; an unknown key is silently ignored.
- [2026-11-18] CPAMC's api client writes server version to localStorage via the auth store on every response; the server shim must provide storage or the companion crashes on first CPA call.
- [2026-11-18] `bun test` runs all files in one process: other suites initialise i18next (zh-CN), so locale-dependent tests must pin the language; never install browser globals in-process in tests (spawn a child instead).
- [2026-11-18] Playwright: `page.goto('#/route')` does not switch CPAMC routes and sidebar links are not clickable at phone width; use `link.dispatchEvent('click')`.
- [2026-11-18] CPAMC's main content scrolls inside an inner container; full-page screenshots need a tall viewport.
- [2026-11-30] README screenshots: park the mouse (hover tooltips), use Analytics 7d (24h shows odd deltas), and keep demo weekly windows mid-way so forecasts look sane. The login page still shows upstream "CLI Proxy API" wording.

- [2026-11-30] Packaging on Windows: Git Bash GNU tar reads `D:\...` as a remote host (use relative paths), and Windows tarballs lose exec bits (the installer chmods). Unprivileged Proxmox LXC needs `nesting=1` for the unit sandboxing (226/NAMESPACE otherwise).
- [2026-11-30] Gitea 1.27's API rejects SSH push mirrors (`git@…` "Invalid Url", `ssh://` "Invalid mirror protocol"); use HTTPS + token. Gitea Actions also runs `.github/workflows`, so GitHub-only jobs need `if: github.server_url == 'https://github.com'`. `tea` hangs without `</dev/null`.
- [2026-12-03] Client IP behind a reverse proxy: CPA's `server.trusted-proxies` is empty by default, so `resolved_client_ip` is the proxy's IP until the proxy is listed (restart needed). Records do carry `x_forwarded_for`, but the companion doesn't store it, so old rows can't be fixed. Documented in README Get started + docs/insights.md.

## Archive
