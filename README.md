# WARRANT

**No new capability without independent review.**

**Website:** https://harisudharsan-2007.github.io/WARRANT/ shows the test bed decisions, real npm updates and the
demo's ledger, all recorded by GitHub Actions running WARRANT on every push to main. To check any package live, run
`npm run dashboard` (see [Dashboard](#dashboard)).

**Demo video (3:46):** plays on the website's Home page, or download [`demo/WARRANT-demo.mp4`](demo/WARRANT-demo.mp4).
Recorded from the dashboard and a real run of `npm run demo` on the Docker test bed (42 of 42 checks).

An npm update can add a capability the old version never had: a new network host, a child process, a
secret read, an install hook, code loading or a write to IDE or AI-agent config. WARRANT finds each new
capability in the update's code, traces the lines behind it to their git history, and holds the
capability unless that evidence meets the level the capability needs. A held capability is pinned to the
last good version for 72 hours and the maintainers are alerted. On developer machines and in CI a
runtime gate enforces the decision, and a credential broker keeps real tokens out of reach of
any package the evidence does not cover.

ActTrident AI Hackathon 2026, track *Software Supply Chain Security & Policy Enforcement*.

```
 npm update ──► TRACE ─────────────► JUDGE (OPA) ─────────► install / CI gate ─► runtime gate + SHIELD
               capabilities +        recomputes levels,     pins held versions   enforces the decision at
               per-line git          allow or hold,         before install       run time; real credentials
               evidence (W0–W4)      72 h capability hold                        only via broker tickets
```

## Evidence levels

Each line behind a capability gets a level from its git history; a capability takes the level of its weakest line.
JUDGE recomputes every level from the line evidence and ignores any level TRACE (or an AI step) claims.

| Level | Evidence for the line |
|---|---|
| W0 | in no commit of the released ref: the published tarball has code the repository never had |
| W1 | in a commit that is not on the default branch (for example reachable only by a tag) |
| W2 | on the default branch, with no independent review |
| W3 | merged through a PR approved by a human with write access who is neither the author nor the pusher (bots and AI never count) |
| W4 | W3, and the PR or CHANGELOG names the exact target (`host:port`, program) |

JUDGE checks every capability in the new version, not only the ones TRACE marks new:

| Capability | In the package's approved scope | Not in approved scope |
|---|---|---|
| `net.connect`, `proc.spawn`, `code.load` | W2 | W3 |
| `install.hook` | W2 | W4 |
| `config.write` (IDE / AI-agent config) | W2 | blocked; W3 if the target is on the organisation allowlist |
| `fs.read.secret` | W2 | blocked; W4 if the target is on the organisation allowlist |
| unrecognised kind | blocked | blocked |

Policy: [`judge/policy/warrant.rego`](judge/policy/warrant.rego). Formats: [`schemas/`](schemas/) (`trace`, `decision`, `approved-scope`).

## Quick start

Needs Node 22+ and git. Docker is needed only for the full test bed (`make demo`).

```bash
git clone https://github.com/HariSudharsan-2007/WARRANT && cd WARRANT
npm run setup          # OPA into ./bin (SHA-256 checked) + npm packages for JUDGE and TRACE, install scripts off
npm test               # runtime gate / ledger / SHIELD, TRACE, then JUDGE policy and Node tests
npm run pipeline       # TRACE -> JUDGE over the 7 test bed scenarios, each checked against its expected verdict
npm run demo:lite      # the whole story without Docker
make demo              # the whole story on the Docker test bed (Verdaccio, Gitea, broker, tripwire)
node demo/run-demo.mjs --gitea-evidence   # same, with TRACE reading the published tarballs and Gitea's PRs and reviews
```

`make setup`, `make test` and the other `make` targets wrap the same npm scripts; on Windows without `make`, use
`npm run <script>`. `npm run preflight` checks that a laptop can run the demo (Node, OPA, packages, ports, Docker).
The demo runs against a local test bed on 127.0.0.1: nothing is published to or fetched from the public registry.
`npm run bench:trace` and `check-update` on a public package download tarballs (and clone the source) to read
them; they never install or run them.

### Dashboard

`npm run dashboard`, then open http://localhost:7800. A local web page (this computer only) with four views:
check an update (the same check as below, with each capability's evidence ladder W0 to W4 and the level JUDGE
requires), the seven test bed scenarios with a button to run TRACE and JUDGE again, the ledger's activity with the
hash chain verified, and how the levels work. Plain Node and HTML: nothing to install or build.

The same page is published to GitHub Pages (`.github/workflows/site.yml`) with recorded results: on every push to
main, GitHub Actions runs the lite demo, TRACE and JUDGE over the test bed, and check-update on real public npm
updates (`dashboard/site-checks.json`), and publishes what they produced. `node dashboard/build-site.mjs` builds it
locally into `_site/`.

### Any update, one command

```bash
# a test bed package: registry, Gitea repository, release tag and reviews are found on their own
npm run check-update -- @wt/keyv 5.6.0 6.0.0
# a public npm package: tarballs from registry.npmjs.org (integrity checked), source cloned from its "repository",
# release = the commit npm recorded at publish (gitHead) or the version's tag, reviews from the GitHub API
npm run check-update -- dotenv 16.4.5 16.4.7 --approve-old
# local folders: is what will be published in a commit, on main, reviewed?
npm run check-update -- my-pkg 1.0.0 1.1.0 --old ./v1.0.0 --new ./my-pkg --repo ./my-pkg --ref HEAD
```

It prints every new capability with its file, line, level and why (in no commit, not on the default branch, no
reviewed PR, or who approved), then JUDGE's verdict. Exit 0 allow, 2 hold, 1 error. `<from>` can be `none` for a
new dependency. A package the approved scope does not list is judged on everything it does; `--approve-old`
approves what `<from>` already does, so only the change is judged. Monorepos: `repository.directory` or `--dir`.
`GITHUB_TOKEN` raises GitHub's limit of 60 API requests an hour; tokens are never printed or written to disk.
`npm run check-update -- --help` lists the options.

### Step by step

```bash
# TRACE: capabilities in v2 that v1 did not have, with git evidence for every line behind them
npm run trace -- --pkg stats-client --from 1.2.0 --to 1.3.0 --old ./v1.2.0 --new ./v1.3.0 \
  --repo ./stats-client --ref v1.3.0 --scope approved-scope.yaml --out trace.json
#   PR evidence: --gitea-url http://localhost:3000/api/v1 --gitea-repo owner/repo   (GITEA_TOKEN)
#             or --github-repo owner/repo                                          (GITHUB_TOKEN)
#             or --pr-file prs.json                                                (no forge)

# JUDGE: allow or hold (exit 0 allow, 2 hold)
node judge/cli/warrant.js check --trace trace.json --scope approved-scope.yaml --out decisions/stats-client-1.3.0.json

# Gates
node judge/cli/warrant.js install-gate --project . --decisions decisions
node judge/cli/warrant.js ci-gate --lockfile package-lock.json --decisions decisions
node judge/cli/warrant.js restore --decision decisions/x.json --machines machines.json   # prints a cleanup plan, runs nothing
```

## What each part does

| Part | Path | What it does |
|---|---|---|
| **TRACE** | [`trace/`](trace/) | Reads both versions' JavaScript with an AST (acorn): network calls (`http`, `https`, `net`, `tls`, `fetch`, `axios`, `undici`, including `fetch` handed to a timer), child processes, `eval` / `new Function` / dynamic `require` / `import()` / `vm`, secret file reads, credential-like environment variables, IDE and AI-agent config writes, and install hooks. It works out targets from constants, template strings, option objects and `path.join` (`host:port`, program name, `env:NAME`, path); a target it cannot work out is `dynamic`, and a new `dynamic` call site still counts as new. For every line behind a capability (the call and the lines that define its target) it runs `git blame` at the release tag, checks the default branch, and finds the PR through its commits (merge commits included) on Gitea, GitHub or a local PR record. |
| **JUDGE** | [`judge/`](judge/), [`schemas/`](schemas/) | `warrant check` validates the trace against the schema, evaluates the Rego policy with OPA, and writes `decision.json`: allow, or hold with the pinned version, a 72-hour hold and an alert to all maintainers. Invalid input fails closed (hold). Ledger: `out/ledger.jsonl`. |
| **Gates** | [`guard/install/`](guard/install/), [`guard/ci/`](guard/ci/) | Install gate: pins held packages before install. CI gate: fails the build if the lockfile has a held version; installs with scripts off and no credentials. |
| **Runtime gate** | [`guard/runtime/`](guard/runtime/) | Loaded with `node --require`. Attributes each connection, child process, secret read and config write to the packages responsible (call stack plus AsyncLocalStorage, so work handed to timers and promises is still attributed) and enforces the decisions and approved scope. Report-only mode records without blocking. |
| **SHIELD** | [`shield/`](shield/) | A broker holds the organisation's registry and git credentials and releases their use, never their value, through 60-second single-use tickets for the package, destination and operation the allowlist and JUDGE's evidence cover. Publishing needs an organisation-signed grant for the exact tarball. Decoy credentials sit where malware looks; using one fires the tripwire and isolates the machine. |
| **Ledger** | [`ledger/`](ledger/) | Hash-chained log of gate, broker and JUDGE events, checked against the broker's checkpoint. |
| **Restore** | [`restore/`](restore/) | For a package found bad after install: an incident report and a cleanup plan per machine (prints, runs nothing). |
| **Test bed** | [`testbed/`](testbed/), [`replays/`](replays/), [`pipeline/`](pipeline/) | Verdaccio, Gitea, a test server, the broker and the tripwire gateway in Docker on 127.0.0.1 (or a plain-Node lite version), seeded with the scenarios below. Harmless, local-only replays of keyv-, indexed-btree-, TanStack-, Red Hat- and worm-style attacks. |

### Test bed scenarios (TRACE → JUDGE output, `npm run pipeline`)

| Update | Provenance | New capabilities found by TRACE | Level | Verdict |
|---|---|---|---|---|
| `@w2/stats-client` 1.2.0 → 1.3.0 | pushed straight to main | `net.connect localhost:8443` (`lib/send.js:14`) | W2 | **hold** |
| `@w3/stats-client` 1.2.0 → 1.3.0 | same code, merged through a PR an independent reviewer approved | `net.connect localhost:8443` | W3 | **allow** |
| `@wt/keyv` 5.6.0 → 6.0.0 | pushed to main | preinstall hook, `.npmrc` read, `.claude/settings.json` and `.vscode/tasks.json` writes, env read, `localhost:9443` | W2 | hold |
| `@wt/indexed-btree` 1.0.0 → 1.0.1 | pushed to main | `localhost:9443` (`fetch` handed to `setTimeout`) | W2 | hold |
| `@wt/router-core` 1.0.0 → 1.0.1 | code in the tarball, in no commit | `~/.npmrc` read, `localhost:9443` | W0 | hold |
| `@wt/rh-utils` 2.0.0 → 2.1.0 | commit reachable only by a tag | postinstall hook, env read, `localhost:9443` | W1 | hold |
| `@wt/color-utils` 1.0.0 → 1.0.1 | worm code in no commit | postinstall, `NPM_TOKEN` / `GITHUB_TOKEN` / AWS keys, `~/.npmrc`, `~/.git-credentials`, `~/.aws/credentials` | W0 | hold |

The headline pair is the same code, signed with the same key (a local cosign key in the test bed, not npm
provenance): only the review evidence differs, and only the reviewed one is allowed.

## Results

Full tables, with how each number was measured: [`bench/RESULTS.md`](bench/RESULTS.md).

- **Any update:** `check-update` gives the same verdicts as the pipeline for the test bed updates (about 2 s each,
  no options), and checks dotenv 16.4.5 → 16.4.7 from the public registry, clone included, in 12 s.
- **Test bed:** TRACE → JUDGE gets all 7 scenarios right: the W2 stats-client is held, the W3 one (same code,
  same signing key) is allowed, and the keyv-, indexed-btree-, TanStack-, Red Hat- and worm-style updates are held.
- **Real packages:** 151 consecutive updates of 50 popular npm packages: none adds a new capability, so none would
  need more than default-branch evidence. TRACE takes a median of 101 ms per update (p95 1.9 s).
- **AI non-escalation:** 0 of 150 decisions change when an AI layer claims W4, adds AI and bot approvers and
  "safe" verdicts.
- **SHIELD:** 15 of 15 unwarranted credential requests denied; worm replay: 0 real secrets stolen on WARRANT
  machines (1 on the baseline machine).
- **Runtime gate cost** (loopback, per operation): HTTP +0.72 ms, timers +36 µs, fs and env reads within noise,
  startup +96 ms.

## Limits

- TRACE is static: it reads JavaScript (not native addons, WebAssembly or minified code it cannot follow),
  and a target built at run time shows as `dynamic`. The runtime gate is the second line for what TRACE cannot see.
- Evidence depends on the forge: W3 needs the PR, its reviews and the reviewer's access level from Gitea or
  GitHub (GitLab and others: W2 at most). Without a forge (lite test bed) the reviewed merge is described by a PR
  record file.
- A package that publishes build output (`dist/` not in git) gets W0 for those lines: the published code is in no
  commit. That is the rule, but such packages need build provenance to do better, which WARRANT does not read yet.
- In-process enforcement in Node is weak isolation: native addons and code that runs before the preload are not
  covered, and non-Node child processes are gated only when they start. On a WARRANT machine the real
  credentials are not on disk; the broker and decoys cover a package that gets past the gate.
- Decisions are local files and are not signed yet. One broker instance, state in a JSON file, not an HSM.
- The demo signatures use a local cosign key in the test bed, not npm provenance.

More: [`guard/runtime/README.md`](guard/runtime/README.md), [`shield/README.md`](shield/README.md),
[`testbed/README.md`](testbed/README.md), [`docs/INTEGRATION-REVIEW.md`](docs/INTEGRATION-REVIEW.md),
[`docs/FINALE.md`](docs/FINALE.md) (checklist and Q&A), [`docs/TRACE-CHANGES.md`](docs/TRACE-CHANGES.md).

## Team

| | Part |
|---|---|
| Teammate 1 | JUDGE (Rego policy, `warrant check`), schemas, install and CI gates, restore, AI non-escalation property test |
| Teammate 2 | TRACE (capability extraction, git evidence, benchmark) |
| Teammate 3 | Runtime gate, SHIELD (broker, decoys, tripwire), ledger, test bed, replays, demo, integration |

AI use: code and tests were written with help from an AI coding assistant (Claude) and checked by running the
test suites, the pipeline, the replays and the demo. Design, scope and the final review were the team's.
No AI output is trusted by the policy: JUDGE recomputes every level from git evidence, and AI or bot approvals
never count.
