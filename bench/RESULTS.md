# WARRANT results

Every number here comes from a run in this repository. Detailed tables:
[`RESULTS-trace.md`](RESULTS-trace.md) and [`trace-bench.json`](trace-bench.json) (TRACE benchmark),
[`RESULTS-teammate3.md`](RESULTS-teammate3.md) (runtime gate, SHIELD, replays, overhead).
Machine for the numbers below unless stated: Windows 11, Intel Core Ultra 7 155U, Node 22.22.

## Summary

| Metric | Target | Result |
|---|---|---|
| Test bed updates judged correctly by TRACE → JUDGE (`npm run pipeline`) | all | **7 of 7** (W2 held, W3 allowed; keyv, indexed-btree, router-core, rh-utils, color-utils held at W0–W2) |
| Real updates that add a new capability (50 popular packages, 151 updates) | < 5 manual reviews per 100 updates | **0 of 151**: no update needed more than default-branch evidence |
| TRACE time per update (extraction + diff, both versions) | — | median **101 ms**, p95 **1.9 s** |
| AI non-escalation: AI-added claims (W4 claims, AI/bot approvers with write access, "safe" notes) on random traces | 0 decisions changed | **0 of 150** changed |
| Unwarranted credential requests denied by the SHIELD broker | 100% | **15 of 15** |
| Real secrets stolen in the worm replay on WARRANT machines | 0 | **0** (baseline machine without WARRANT: 1) |
| Runtime gate overhead | measured, see below | HTTP +0.72 ms per request, timers +36 µs per callback, fs and env reads within noise, startup +96 ms |

## 1. TRACE (Teammate 2)

**Test bed.** For each scenario TRACE reads both versions' code and the git history behind every line of each
capability; JUDGE then decides. Output: `.warrant/pipeline/` (traces, decisions, `summary.json`).

| Update | New capabilities TRACE found | Evidence | Verdict |
|---|---|---|---|
| `@w2/stats-client` 1.3.0 | `net.connect localhost:8443` (`lib/send.js:14`, host defined on line 6) | W2: pushed to main | hold |
| `@w3/stats-client` 1.3.0 | same | W3: PR approved by an independent reviewer with write access | allow |
| `@wt/keyv` 6.0.0 | preinstall hook, `.npmrc`, `.claude/settings.json`, `.vscode/tasks.json`, `env:*`, `localhost:9443`, one unresolved host | W2 | hold |
| `@wt/indexed-btree` 1.0.1 | `localhost:9443` via `setTimeout(fetch, 0, url)` | W2 | hold |
| `@wt/router-core` 1.0.1 | `~/.npmrc`, `localhost:9443` | W0: in no commit | hold |
| `@wt/rh-utils` 2.1.0 | postinstall hook, `env:*`, `localhost:9443` | W1: commit reachable only by a tag | hold |
| `@wt/color-utils` 1.0.1 | postinstall hook, `NPM_TOKEN`, `GITHUB_TOKEN`, AWS keys, `~/.npmrc`, `.npmrc`, `~/.git-credentials`, `~/.aws/credentials`, one unresolved host | W0 | hold |

**Real packages** (`npm run bench:trace`, run 16 Dec 2026). The last 5 releases of the latest major of 50 popular
packages gave 151 consecutive updates (from the 44 packages that had at least two such releases). TRACE only reads
the published tarballs; nothing is installed or run.

- **0 of 151 updates add a capability** the previous release did not have, so none would need more than
  default-branch evidence (W2), and none would need a manual review.
- TRACE does see capabilities in these packages, unchanged between releases: 27 capability sites in 11 of the 44
  packages (network in axios, node-fetch and ws; child processes in 3 packages; secret reads, files or
  credential-like environment variables, in 5; code loading in 2). 10 have a resolved target, 17 are `dynamic`.
- What changed from the earlier draft of this benchmark (3 of 151 flagged): those 3 were reads of `TZ`, `NO_COLOR`
  and `FORCE_COLOR`, which are not secrets. TRACE now counts only credential-like environment names. Two more fixes
  came out of the benchmark: the extractor crashed on 5 packages (names such as `constructor` looked up on plain
  objects), and an unresolved `spawn` call that dotenv 18.0.10 moved from `dist/index.cjs` to a new
  `dist/cli.cjs` was counted as new. Unresolved targets are now matched by what is called, across files.
- Time per update (both versions extracted and diffed): median 101 ms, p95 1.9 s (large packages such as
  `date-fns`, with thousands of files).

What this does not show: how many real updates already carry W3 evidence (the benchmark does not look up git
history for the 50 packages), and recall on real attacks beyond the test bed replays. A target built at run time is
`dynamic`: TRACE knows a connection is made, not where to.

## 2. JUDGE, gates and restore (Teammate 1)

| Suite | Result |
|---|---|
| Rego policy tests (`opa test judge/policy`) | 20 of 20 pass |
| Node tests: `warrant check` (incl. scoped packages), install gate, CI gate, ledger, restore, AI property test | 15 of 15 pass |
| AI non-escalation property test (`test/ai-cannot-raise.test.js`, 150 random traces, seed 20261216) | 0 of 150 decisions changed when an AI layer claims W4, adds AI and bot approvers with write access, and attaches "safe" verdicts |

JUDGE recomputes every level from line evidence; levels claimed in the trace are ignored, and bot and AI approvals
never count. Invalid input fails closed (hold).

## 3. Runtime gate, SHIELD and replays (Teammate 3)

From [`RESULTS-teammate3.md`](RESULTS-teammate3.md):

- **Broker:** 15 of 15 unwarranted ticket requests denied (no allowlist entry, insufficient evidence, laundering
  through another package, wrong operation, publish without a signed grant, unknown or isolated machine,
  forged, stale or replayed claims).
- **Worm replay** (`@wt/color-utils@1.0.1`, install scripts allowed): real secrets stolen: baseline 1, WARRANT
  (enforce) 0, WARRANT (report-only) 0. In report-only mode the worm takes 4 decoys; using one fires the tripwire
  and isolates the machine.
- **indexed-btree replay:** call-stack attribution alone lets the laundered request out; call stack plus
  AsyncLocalStorage blocks it and the app keeps working.
- **Overhead** (median of 5 runs, loopback): HTTP GET +0.72 ms per request, timers +36 µs per callback, fs reads
  and env reads within noise, process startup +96 ms. Most of it is one stack capture per scheduled callback.
  We do not claim a percentage: it depends on how much of a workload is I/O callbacks.

## 4. End to end

`npm run demo:lite` (no Docker) and `make demo` (Docker test bed) run TRACE → JUDGE, then the runtime gate,
broker, tripwire, both replays and the ledger check, with a check after every step. Runs on 16 Dec 2026, this laptop:

| Run | Evidence TRACE reads | Checks | Time |
|---|---|---|---|
| `make demo`, Docker test bed seeded from scratch | local repositories built like the seed's history | **42 of 42** | 165 s (incl. seeding) |
| `make demo`, Docker test bed already seeded | same | **42 of 42** | 118 s |
| `node demo/run-demo.mjs --gitea-evidence`, Docker | the tarballs published to the test bed registry; Gitea clones, PRs, reviews, reviewer access | **42 of 42** | 103 s |
| `npm run demo:lite`, no Docker, lite test bed seeded from scratch | local repositories | **42 of 42** | 84 s |

TRACE → JUDGE for all 7 updates takes 7–25 s of that (Windows; about 1 s on the Linux CI runner). In the Docker
runs the headline shows both 1.3.0 tarballs verifying against the same local cosign key, and W3 merged via PR #1,
approved by `reviewer`.

`npm run check-update -- <package> <from> <to>` (one update, any source), 16 Dec 2026, Docker test bed up:

| Update | Found on its own | Verdict | Time |
|---|---|---|---|
| @w3/stats-client 1.2.0 → 1.3.0 | test bed registry, Gitea repo, tag v1.3.0, PR #1 approved by `reviewer` | allow (W3) | 2.4 s |
| @w2/stats-client, @wt/keyv, indexed-btree | same, commit on main, no reviewed PR | hold (W2) | about 2 s each |
| @wt/rh-utils 2.0.0 → 2.1.0 | commit not on the default branch | hold (W1) | about 2 s |
| @wt/router-core 1.0.0 → 1.0.1 | lines in no commit at v1.0.1 | hold (W0) | about 2 s |
| dotenv 16.4.5 → 16.4.7 (public npm) | GitHub repo, release = gitHead a338d68, PRs #730, #754, #784, #805 (no independent approval) | 0 new capabilities; hold without `--approve-old` (dotenv is not in the approved scope), allow with it | 12 s, clone included |

Same verdicts and levels as the pipeline, with no options given.

Tests on 16 Dec 2026: Teammate 3 suites 51 of 51, TRACE 15 of 15, JUDGE 20 of 20 Rego and 15 of 15 Node, check-update 7 of 7.
