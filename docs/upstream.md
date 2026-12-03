# Updating from CPAMC

FinalProxyCenter is a fork of [CLI Proxy API Management Center](https://github.com/router-for-me/Cli-Proxy-API-Management-Center) (CPAMC). Every CPAMC page is CPAMC's own code, so CPAMC fixes reach us by merging CPAMC releases, not by copying files.

## Which CPAMC version we use

`CPAMC_VERSION` in the repository root names the CPAMC release we merged last. It shows up in three places:

- the README,
- the **System** page, under the panel version ("Based on CPAMC …"),
- the notes of every FinalProxyCenter release.

When a CPAMC page misbehaves, check this version first. If CPAMC has fixed the bug in a later release, merging that release fixes it here. Otherwise report it to CPAMC, naming that version.

## Why the merge stays small

Fork code lives in its own folders (`server/`, `src/features/{insights,live,analytics,limits}/`, `deploy/`, `docs/`, the `tests/insights*` suites). In CPAMC's files we only add wiring: routes, navigation, icons, theme tokens, translations and package scripts. Conflicts therefore show up in a few known places, mostly the translation files.

## One-time setup per clone

CPAMC's version tags (`v1.0.0` … `v1.29.4` …) would clash with ours. Keep them in their own namespace instead of `refs/tags`:

```sh
git remote add upstream https://github.com/router-for-me/Cli-Proxy-API-Management-Center.git
git config remote.upstream.tagOpt --no-tags
git config --add remote.upstream.fetch '+refs/tags/*:refs/upstream-tags/*'
```

If an older clone already imported CPAMC's tags, delete them locally once (`git tag -l | xargs git tag -d`, then `git fetch origin --tags` to get ours back). Our own tags live only on Final Factory's Git server and its GitHub mirror.

## Merging a CPAMC release

Merge CPAMC **releases**, not an arbitrary `main` commit, so "based on CPAMC vX" stays exact.

```sh
git fetch upstream
git for-each-ref --sort=-creatordate --count=5 --format='%(refname:short)' refs/upstream-tags
git switch -c merge-cpamc main
git merge --no-ff refs/upstream-tags/vX.Y.Z -m "Merge CPAMC vX.Y.Z"
```

1. Resolve conflicts. In translation files, take CPAMC's wording and keep our keys (the `insights` block and the Live, Analytics and Limits navigation entries).
2. Write the new version into `CPAMC_VERSION` and the README line that names it (a test checks they match), and commit.
3. Run `bun run verify` in `oven/bun:1.4.3` (Linux); on Windows, 12 upstream locale tests fail regardless.
4. Open the panel (`bun run demo`) and click through the CPAMC pages and ours.
5. Merge into `main`, push, and release a new FinalProxyCenter version.

## Versions

FinalProxyCenter has its own version line, starting at `v1.0.0`, independent of CPAMC's. A CPAMC update is released as a normal FinalProxyCenter release, and its notes start with the CPAMC version it is based on.
