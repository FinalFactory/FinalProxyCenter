# Project Mind — Index
> Always-loaded. Everything else is on-demand. Update TOC when files change.

## Current Focus
- [2026-11-18] v1 of the insights companion and the Live / Analytics / Limits pages is complete; next is real-account feedback on Claude/Codex limit forecasts.

## Invariants
- Upstream CPAMC stays mergeable: fork code lives in its own folders; upstream files only get wiring.
- No API key (client or upstream) is ever stored, logged, exported or displayed in clear text.
- `ALLOW_REMOTE` defaults to false; CPA trusts proxied management calls as local.
- The companion is the only consumer of CPA's usage queue (draining pops it).
- Cost is an API-equivalent value at list prices; unpriced models are never shown as free.

## Table of Contents
- `architecture.md` — 6 entries — companion design, feed, sampling, storage, discovery, formatting
- `gotchas.md` — 7 entries — CPA usage-feed behavior, test-environment and browser-harness traps
