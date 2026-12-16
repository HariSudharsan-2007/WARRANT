# Integration review: TRACE → JUDGE → GUARD/SHIELD (16 Dec)

> **Status: all blockers below are fixed on `main`** (merge of `teammate-1`, `teammate3` and the TRACE rework).
> See [Resolution](#resolution-16-dec-merged-into-main) at the end. The findings are kept as they were written.

Checked: `main` @ 1b63709 (TRACE, Teammate 2), `teammate-1` @ ec74341 (JUDGE, gates, restore, Teammate 1),
`teammate3` @ 1672cfc (runtime gate, SHIELD, test bed, demo, Teammate 3). Everything below was run, not just read.

## What works

| Check | Result |
|---|---|
| JUDGE Rego policy tests (`opa test judge/policy`) | 20/20 pass |
| Teammate 1 Node tests (AI non-escalation ×150, headline, gates, ledger, restore) | 14/14 pass |
| Teammate 3 tests on the `teammate-1` branch | 49/49 pass (51/51 with today's fixes) |
| CI on `teammate-1` head (`test` + `runtime-shield` incl. lite demo) | green |
| TRACE `run-fixtures.ts` reproduces the committed `trace/out/*.json`; `tsc --noEmit` clean | yes |
| JUDGE decisions → runtime gate → lite demo (headline W2 held, W3 allowed) | **35/35 checks pass** |
| JUDGE `ci-gate` / `install-gate` on the full decisions folder | fail on held keyv; pins held packages |
| Trial merge `teammate-1` into `main` | only `.gitignore` conflicts (add/add, take both) |

## Blockers (TRACE ↔ JUDGE contract). Owner: Teammate 2, agree the format with Teammate 1

1. **Approvers are strings; JUDGE requires objects.** TRACE writes `"approvers": ["bob"]`; `schemas/trace.schema.json`
   requires `{ "login", "kind": "human"|"bot"|"ai", "write": true|false }` plus `author`, `pusher`, `names_target` on each
   line. Result today: `trace-stats-w3.json` (the headline W3 case) is rejected by `warrant check` (fails closed → hold).
2. **Inherited capabilities carry fake evidence.** `commit: "inherited", approvers: ["inherited"]` makes every trace
   with an unchanged capability invalid (same error). Emit real blame for the line, or `approvers: []`.
3. **Target format differs.** TRACE writes `https://testsvc.local:8443`; approved scope and JUDGE use `testsvc.local:8443`.
   With approvers fixed, the W3 trace is still held because the old host `https://api.stats.local:443` is not
   recognised as in scope. Proposal: `net.connect` = `host:port` (default port from the scheme), `fs.read.secret` on
   an env var = `env:NAME`, `proc.spawn` = program name, paths relative to the package root. Write it into the schema.
   (The runtime gate now accepts both forms, see below; JUDGE still compares exactly.)
4. **TRACE misses the headline on the real test bed.** `testbed/packages/stats-client` 1.2.0 → 1.3.0 gives only
   `net.connect dynamic` in both versions, so the new host `localhost:8443` is not flagged as new at all. The code passes
   an options object (`http.request({ host, port })`), which `extractStringArg` turns into `dynamic`. Same for
   indexed-btree's exfil host (9443). Fix: read `host`/`hostname`/`port` from object literals and from `const` objects
   in the same file; and treat a *new* call site with a `dynamic` target as new (key on file+callee, not only target).
5. **Every `process.env` read is `fs.read.secret`.** `NODE_ENV`, `TZ`, `NO_COLOR`, `INIT_CWD` all count, and
   `process.env[k]` is reported as a variable named `k`. JUDGE hard-blocks any secret read not in scope or allowlist,
   so a package that only reads `NODE_ENV` (unchanged between versions) is held as "blocked". Fix: only names matching
   the runtime's list (`SECRET_ENV` in `guard/runtime/lib/hooks.js`: `*_TOKEN`, `*_KEY`, `*SECRET*`, `*PASSWORD*`, …);
   for computed keys emit `env:*`. This also changes `bench/RESULTS.md`: all 3 flagged updates there are non-secret env
   reads (false positives), and new hosts passed as variables are invisible (false negatives), so re-run the
   benchmark after the fix before quoting "per 100 updates".
6. **Gitea W3 lookup cannot match on the test bed.** The seed merges PRs with a merge commit; `git blame` returns the
   feature-branch commit, which is never `merge_commit_sha`. Look up the PR via its commits (`/pulls/{n}/commits`) or
   `/repos/{o}/{r}/commits/{sha}/pull`. Also `index.ts` has no flag to select the `gitea` provider.
7. `diff.ts` reads approved scope as `packages: { name: [ {kind, target} ] }`, but the team format is
   `packages: { name: { "net.connect": [...] } }`; passing `--scope` with the team file throws.

## Teammate 1 (JUDGE): small fixes

- **`warrant check` crashes on scoped packages** (`@tanstack/query-core`, and every test-bed package `@w2/…`, `@wt/…`):
  the alert path `alerts/@scope/name-1.0.0.json` has a missing folder → ENOENT after the decision is written. One-line
  fix in `judge/cli/check.js` (sanitise `/` in the file name), tested locally.
- README says `make setup`; there is no `setup` target.
- `make opa` is Linux/macOS only. The finale laptop is Windows: put `bin/opa.exe` (v1.4.2, gitignored) on it in advance.
  The 150-case property test takes several minutes on Windows (one OPA process per case).
- `guard/ci/run-ci.sh` phase 1 comment says "network only to the registry"; the container has full network. Reword
  ("scripts off, no secrets") or add an egress restriction.
- Two ledgers: `judge/lib/ledger.js` (`out/ledger.jsonl`) and `ledger/ledger.js` (`.warrant/ledger.jsonl`, with the
  external checkpoint the demo verifies). Pick one for the demo story, or have `warrant check` also spool
  `judge.decision` entries into the runtime ledger.

## Fixed on `teammate3` today (local, not yet committed)

- Runtime gate reads TRACE-style targets in decisions and scope: URLs, `process.env.X`, command lines, relative paths
  (`guard/runtime/lib/targets.js`, +2 tests). This also closes a fail-open: a JUDGE deny written as a URL did not match,
  so approved scope could allow it (test 7 fails on the old code).
- Fixture decisions now validate against `schemas/decision.schema.json` (verdict `deny` → `hold`; `hold_until` with
  seconds). Before, Teammate 1's gates rejected the fixtures folder.
- Fixture approved scope uses capability keys (`net.connect:`) that JUDGE reads; the runtime accepts both.

## Results table (`bench/RESULTS.md` §3) from Teammate 3's measurements

- Unwarranted credential requests denied: **15 of 15** (`shield/test/broker.test.js`).
- Real secrets stolen in the worm replay on WARRANT machines: **0** (baseline machine: 1).
- Runtime overhead: do **not** write "< 5% met". Measured per operation on loopback: http +0.72 ms, timers +36 µs,
  fs/env reads ≈ 0, startup +96 ms. State the numbers as measured.

## Resolution (16 Dec, merged into `main`)

`main` now holds all three parts: `teammate-1` and `teammate3` were merged into it (the histories were unrelated;
only `.gitignore` conflicted and was merged by union), then the fixes below were made on top. Teammate branches
were left as they were.

**TRACE ↔ JUDGE contract (blockers 1–7).** TRACE writes traces that validate against `schemas/trace.schema.json`
(a test checks every trace it writes) and that JUDGE decides as expected:

1. Approvers are `{login, kind, write}` objects; each line carries `author`, `pusher`, `pr`, `names_target`. Kind
   comes from the forge (bots by `[bot]` suffix or known names, AI reviewers by name); `write` from the forge's
   collaborator permission (Gitea) or author association (GitHub).
2. No "inherited" evidence: every capability, new or not, gets real `git blame` evidence for each line behind it
   (the call and the lines that define its target), at the release tag. A line not in the repository at that tag is W0.
3. Canonical targets, written down in `trace/types.ts`: `net.connect` = `host:port` (default port from the scheme,
   loopback names as `localhost`), `proc.spawn` = program name, `fs.read.secret` = path or `env:NAME` / `env:*`,
   `config.write` = path, `install.hook` = hook name (script in `detail`).
4. The extractor works out targets from constants, template strings, option objects (`{host, port}`), `new URL`,
   `path.join` and module aliases, and sees `fetch` handed to a timer. On the test bed it finds the headline host
   `localhost:8443` at `lib/send.js:14` and indexed-btree's `localhost:9443`. A `dynamic` target is keyed by what is
   called (`http.request`, `child_process.spawn`) and counted across the package, so one more unresolved call than
   before is new, while code moved to another file (bundler re-chunking) is not.
5. Environment reads count only for credential-like names, using the runtime gate's own list (now shared:
   `guard/runtime/lib/patterns.js`); computed keys, `Object.entries(process.env)` and friends give `env:*`.
   `NODE_ENV`, `TZ`, `NO_COLOR` are not capabilities. Assignments are not reads.
6. PRs are found through their commits (`/commits/{sha}/pull`, then each closed PR's `/pulls/{n}/commits`), so a
   merge-commit PR matches; dismissed reviews are ignored; reviewer write access is checked. `--gitea-url`,
   `--github-repo` and `--pr-file` select the source. Tested against a mock Gitea API.
7. `diff.ts` reads the team approved-scope format.

**Pipeline.** `pipeline/testbed.mjs` (`npm run pipeline`) rebuilds every scenario's git history the way the seed
does, runs TRACE and then JUDGE (OPA), and checks each verdict and level: 7 of 7 as expected (W2 held, W3 allowed,
keyv and indexed-btree W2 held, rh-utils W1 held, router-core and color-utils W0 held). The demo uses it by default;
the fixture decisions are now only a fallback (`--fixtures`). CI runs it.
On the Docker test bed, `--gitea-evidence` has TRACE read the tarballs from the registry and the PRs, reviews
and reviewer access from Gitea: 7 of 7 again, and the demo passes 42 of 42 checks either way. The lite and Docker
test beds now keep separate seed evidence (`.warrant/lite/evidence/` and `.warrant/evidence/`); before, a lite run
made the Docker demo show lite provenance.
A fresh clone against an already-seeded Docker test bed failed the two headline signature checks (the registry
volume is shared by every clone, so the seed skipped publishing and wrote no evidence). The seed now rebuilds that
evidence from the published tarballs; a fresh clone of main passed 42 of 42 on 16 Dec.

**Teammate 1 items.** Scoped-package crash fixed (`alertFile()`, with a test); `make setup` exists; OPA download
is cross-platform (`scripts/get-opa.mjs`, checks the published SHA-256; Windows included); the CI-gate comment no
longer claims a network restriction. The demo spools every JUDGE decision into the runtime ledger (with the broker
checkpoint); `judge/lib/ledger.js` stays JUDGE's own log.

**Benchmark.** `bench/RESULTS.md` was regenerated with the fixed extractor; the earlier 3/151 figure counted
non-secret environment reads and missed hosts passed as variables, so it is no longer quoted.
