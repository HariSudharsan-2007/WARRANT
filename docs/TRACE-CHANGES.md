# TRACE: what changed during integration (for Hari)

TRACE on `main` differs from the `trace` work first pushed. Read this before the finale: judges will ask
about TRACE, and these are the parts they are most likely to probe. Tests: `npm run test:t2` (15 tests).

## Output that JUDGE relies on

- Every capability is traced, not only new ones. JUDGE recomputes each level from `lines` and ignores
  TRACE's `level` and `new`, so every capability needs its per-line evidence.
- Canonical targets (what JUDGE and the approved scope compare as exact strings):
  `net.connect` host:port (loopback written `localhost`), `proc.spawn` the program, `fs.read.secret` a path or
  `env:NAME` / `env:*`, `config.write` a path, `install.hook` the hook name (script in `detail`).
- Approvers are objects `{ login, kind: human|bot|ai, write }`. Only a human with write access who is neither
  the author nor the pusher makes W3.

## Extractor (`trace/extractor.ts`)

- acorn AST with a small constant evaluator; module aliases include bundler interop (`__toESM(require(...))`),
  `x.default`, and a variable assigned a choice of modules (`(cond ? https : http).request`): this is what
  catches axios, node-fetch and ws.
- `Object.hasOwn` and null-prototype objects: names such as `constructor` or `toString` used to crash it
  (lodash, axios, yup, luxon, acorn).
- Targets it cannot compute are `dynamic`, keyed by kind and callee (`via`) and counted across the package
  (`trace/diff.ts`): moving a `spawn` call to another file is not new, one more call is.

## Evidence (`trace/blame.ts`)

- Per line, at the release ref: `git blame` of the line in the published file. Not found: W0. Commit not
  reachable from the default branch: W1. On it with no qualifying PR: W2. W3/W4 from the PR and its reviews.
- A reviewer who approves a PR carrying their own commit is the author for that line (self-review is not
  independent).
- Forges: GitHub (`/commits/{sha}/pulls`, reviews, `author_association` for write access), Gitea (direct
  `/commits/{sha}/pull`, then a scan of merged PRs and their commits, collaborator permission), or a local PR
  file `{ "pulls": [...] }`.
- Forge failures (rate limit, auth, network) are warnings, not "no PR": a 403 from GitHub is reported with
  "set GITHUB_TOKEN".
- `repoSubdir`: the package's folder in a monorepo.
- `Repo` caches `git show`, full-file blame and the default branch's commits, so a package is one blame per file.

## Entry points

- `trace/index.ts`: `runTrace()` and the CLI (`npm run trace -- ...`, flags listed in the file header).
- `trace/batch.ts`: many jobs in one process (used by the pipeline and `check-update`); a forge token is
  passed through the environment (`host.tokenEnv`), never in `jobs.json`.
- `trace/bench.ts`: the 50-package benchmark (`npm run bench:trace`), results in `bench/RESULTS-trace.md`.
- `pipeline/testbed.mjs` (all 7 scenarios against their expected verdicts) and `pipeline/check-update.mjs` (any
  one update) call TRACE and then JUDGE.

## Numbers to quote

151 consecutive updates of 50 popular packages: 0 new capabilities, median 101 ms per update, p95 1.9 s.
Test bed: 7 of 7 scenarios at the expected verdict and level.
