# Project Mind — Index
> Always-loaded. Everything else is on-demand. Update TOC when files change.

## Current Focus
- [2026-11-30] Ship v1 to our LXC via the release installer, running next to the original panel; then switch over (CPA `disable-control-panel`).
- [2026-11-30] Public GitHub mirror (Gitea push mirror) for releases is pending the user's go-ahead; set `DEFAULT_REPO` in `deploy/install.sh` once it exists.

## Invariants
- Upstream CPAMC stays mergeable: fork code lives in its own folders; upstream files only get wiring.
- No API key (client or upstream) is ever stored, logged, exported or displayed in clear text.
- `ALLOW_REMOTE` defaults to false; CPA trusts proxied management calls as local.
- The companion is the only consumer of CPA's usage queue (draining pops it).
- Cost is an API-equivalent value at list prices; unpriced models are never shown as free.

## Table of Contents
- `architecture.md` — 7 entries — companion design, feed, sampling, storage, discovery, formatting, release/install
- `gotchas.md` — 8 entries — CPA usage-feed behavior, test-environment, browser-harness and packaging traps
