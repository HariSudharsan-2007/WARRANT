# Teammate 3: test bed, runtime gate, SHIELD, demo

This file has two parts: a section to paste into the main README, and a
handoff for Teammates 1 and 2 (the interfaces my code reads and writes).

---

## Part 1: README section (paste under "What each part does")

### Run the demo

Needs Node 22+, git and Docker (Docker Desktop on Windows and macOS).

```bash
git clone https://github.com/HariSudharsan-2007/WARRANT && cd WARRANT
make demo            # or: npm run demo   (Windows without make)
```

`make demo` starts the local test bed, seeds it, and runs the whole story with
a check after every step. It ends with `All N checks passed`, or lists what
failed. First run pulls about 400 MB of images. Later runs take a few minutes.
`npm run demo:quick` skips the two replays. Without Docker, `npm run demo:lite`
runs the same checks on a plain Node test bed that has no git forge (see
`testbed/README.md`). Everything runs against the local
test bed: nothing is published to or fetched from the public npm registry.

### Runtime gate (`guard/runtime/`)

Loaded with `node --require`. It attributes every outbound connection, child
process, secret read and config write to the packages responsible, using the
call stack plus AsyncLocalStorage. It then enforces JUDGE's `decision.json` and
the approved scope. A package with no evidence is denied. Report-only mode
records without blocking. See `guard/runtime/README.md`.

### SHIELD (`shield/`)

A broker process holds the organisation's real registry and git credentials.
It releases their use, never their value, through 60-second single-use tickets
for the package, destination and operation that the allowlist and JUDGE's
evidence cover. Publishing needs an organisation-signed grant for the exact
tarball. Decoys sit where malware looks. Using one fires the tripwire and
isolates the machine. See `shield/README.md`.

### Test bed and replays (`testbed/`, `replays/`)

Verdaccio, Gitea, a test server, the broker and the tripwire gateway, all in
Docker on 127.0.0.1. The seed builds nine scenarios: the headline W2 and W3
stats-client pair (signed with a local key in the test bed), keyv, an
indexed-btree loader, TanStack-style W0, Red Hat-style W1, a worm, and the
organisation's packages. The replays are harmless and local-only. See
`testbed/README.md`.

### Limits (Teammate 3 parts)

- In-process enforcement in Node is weak isolation: native addons and code that runs before the preload are not covered. Non-Node child processes are gated only when they start.
- With the gate on, every scheduled callback costs one stack capture: about 0.72 ms extra per HTTP request on loopback in our benchmark. See `bench/RESULTS.md`.
- The broker trusts the gate's attribution. If malware runs with the gate off, it finds only decoys, and using them trips the wire.
- Signatures in the demo are made with a local cosign key in the test bed, not npm provenance.

### AI-use note (Teammate 3 parts)

Code and tests were written with an AI coding assistant (Claude) and checked
by running the test suites, the replays and `make demo`. Design decisions,
scope and the final review were the team's.

---

## Part 2: handoff for Teammates 1 and 2

### What my code reads

**`decision.json`** (from JUDGE). The runtime gate and the broker read every
`*.json` file in `.warrant/decisions/`. A file may hold one decision or an
array. Fields used:

| Field | Used by | How |
|---|---|---|
| `package`, `version` | gate, broker | key `name@version` |
| `verdict`, `hold_until`, `pin` | gate | shown in denials and the ledger |
| `deny[]`: `kind`, `target`, `need`, `have`, `why`, `capability` | gate | an exact target match denies; the message shows `need W<need>, have W<have>: <why>` |
| `allow[]`: `kind`, `target`, `capability` | gate | allows matching requests |
| `allow[]` with `kind: fs.read.secret`, `target: <credential name>` (for example `npm`) | broker | the package's W4 evidence for using that credential |

Target formats: `net.connect` → `host:port` (loopback normalised to
`localhost`; no port means any port); `proc.spawn` → command name (`node`,
`git`); `fs.read.secret` → path label (`./.npmrc`, `~/.npmrc`) or `env:NAME`;
`config.write` → path label (`./.claude/settings.json`). Wildcards: `*` matches anything; hosts also take `*.example.com`, and paths take globs such as `./dist/**`.

**`approved-scope.yaml`.** I assumed this shape (aliases in brackets):

```yaml
packages:
  "@w2/stats-client":
    version: 1.2.0                 # last warranted version
    hosts: [localhost:8080]        # net.connect
    commands: [git]                # proc.spawn
    data_sources: ["~/.npmrc"]     # fs.read.secret (alias: secrets)
    paths: ["./dist/**"]           # config.write   (alias: config_writes)
```

If JUDGE's format differs, change `SCOPE_ALIASES` in `guard/runtime/lib/policy.js` or tell me.

**Decisions in the demo.** The demo now makes its decisions with TRACE and JUDGE
(`pipeline/testbed.mjs`). `testbed/fixtures/decisions/` keeps hand-written
stand-ins (`--fixtures`), and `--decisions <dir> [--scope <approved-scope.yaml>]`
runs the demo on JUDGE output made elsewhere.

### What my code writes

**`ledger.jsonl`** (`ledger/ledger.js`). One JSON object per line with `seq`,
`at`, `prev_hash` (64 zeros for the first entry), and `hash` = sha256 of the
canonical JSON (keys sorted) of the entry without `hash`. `ledger.verify(file,
checkpoint)` finds edits, deletions and reordering. Comparing against the
broker's checkpoint (`GET /v1/ledger/checkpoint`) also catches a chain that was
recomputed from scratch. Teammate 1: extend this file or replace it, but keep
the same hash rule so the broker and the gate keep verifying.

Writers: the runtime gate spools (`.warrant/spool/*.jsonl`, no lock, written
synchronously). The broker is the single writer of the chain while it runs and
ingests the spool every second. Event types I emit: `runtime.start`,
`runtime.deny`, `runtime.report`, `broker.ticket.issued`,
`broker.ticket.denied`, `broker.forward`, `broker.forward.denied`,
`broker.publish`, `broker.publish.denied`, `broker.publish.failed`,
`tripwire.fired`, `machine.enrolled`, `machine.isolated`, `machine.restored`,
`broker.vault.updated`, `broker.org_key.updated`. The demo adds
`judge.decision` for each decision it loads. JUDGE can log its own decisions
with `ledger.spool(event)` or `ledger.append(event)`.

**`.warrant/evidence/seed.json`** (lite: `.warrant/lite/evidence/seed.json`): per scenario, the repository, commit,
whether it is on main, the PR and its approvers, signature files, and the
expected W level. TRACE can test against it. The Gitea repositories
(`maintainer/*`, `acme-ci/*`) and the registry hold the real history and
tarballs.

### Commands

| Command | What it does |
|---|---|
| `npm run test:t3` | attribution, unit, ledger and SHIELD tests (no Docker) |
| `npm run testbed:up` / `testbed:seed` / `testbed:reset` | test bed lifecycle |
| `npm run preflight` | read-only check the laptop can run the demo (Docker, disk, ports, images) |
| `npm run demo` / `demo:quick` / `demo:lite` | full demo with checks (Docker / no replays / no Docker) |
| `npm run results:t3` | tests plus result files → `bench/RESULTS-teammate3.md` |
| `npm run replay:worm` / `replay:indexed-btree` | the replays on their own |
| `npm run bench:gate` | runtime gate overhead |
| `npm run ledger:verify` | verify `.warrant/ledger.jsonl` |
| `npm run testbed:save-images` | offline copy of the Docker images |
