# Project Mind — Index
> Always-loaded. Everything else is on-demand. Update TOC when files change.

## Current Focus
- [2026-11-30] Ship v1 to our LXC via the release installer, running next to the original panel; then switch over (CPA `disable-control-panel`).
- [2026-12-03] v1.0.0 (based on CPAMC v1.29.4) is released on GitHub; install it on the LXC and try the who-uses-the-limit breakdowns there.

## Invariants
- Upstream CPAMC stays mergeable: fork code lives in its own folders; upstream files only get wiring.
- No API key (client or upstream) is ever stored, logged, exported or displayed in clear text.
- `ALLOW_REMOTE` defaults to false; CPA trusts proxied management calls as local.
- The companion is the only consumer of CPA's usage queue (draining pops it).
- Cost is an API-equivalent value at list prices; unpriced models are never shown as free.

## Table of Contents
- `architecture.md` — 12 entries — companion design, feed, sampling, storage, discovery, formatting, release/install, GitHub mirror, demo, combined limits, IP/client/session/project usage, following CPAMC
- `gotchas.md` — 13 entries — CPA usage-feed behavior, reverse-proxy client IPs, test-environment, browser-harness, packaging and Gitea mirror/Actions traps
- `attempts.md` — 1 entry — approaches tried and why they changed
