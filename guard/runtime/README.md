# Runtime gate (GUARD runtime)

Enforces JUDGE decisions inside a running Node process. Every outbound
connection, child process, secret read and config write is attributed to the
packages responsible for it and checked against `decision.json` and
`approved-scope.yaml`. Anything without evidence is denied (fail closed).

```bash
NODE_OPTIONS='--require ./guard/runtime/register.cjs' WARRANT_CONFIG=warrant.runtime.json node app.js
# or
node guard/runtime/run.js --config warrant.runtime.json -- node app.js
```

Example denial:

```
[WARRANT] DENIED net.connect localhost:8443 by @w2/stats-client@1.3.0 (need W3, have W2: new host) [attributed via call stack]
```

## What is gated

| Capability | Hooked APIs |
|---|---|
| `net.connect` | `net.Socket#connect` (covers `net`, `tls`, `http`, `https`), `http(s).request/get`, global `fetch`, `dns` lookups and resolvers |
| `proc.spawn` | `child_process` spawn, exec, execFile, fork and their sync forms |
| `fs.read.secret` | reads of credential files (`.npmrc`, `.git-credentials`, `.netrc`, `~/.ssh/id_*`, `~/.aws/credentials`, `.env*`, ...) and secret-looking environment variables (`*_TOKEN`, `*_SECRET`, `*_KEY`, ...) |
| `config.write` | writes to agent, editor and shell config (`.claude/`, `.vscode/`, `.cursor/`, `.github/workflows/`, `.git/hooks/`, rc files, PowerShell profiles, autostart) and to WARRANT's own files |

`code.load` and `install.hook` are decided at install time by JUDGE (for
example `npm install --ignore-scripts` when an install hook is not
warranted). Any other capability kind is denied.

## Attribution

A request is attributed to the union of:

1. **Packages on the call stack.** Captured with `Error.captureStackTrace`
   (async frames included) and with `util.getCallSites`, which user code
   cannot change. Stack capture is designed to resist tampering with
   `Error.prepareStackTrace` and `Error.stackTraceLimit`; the attribution
   tests cover both.
2. **Packages in the async context (AsyncLocalStorage).** Module top-level
   code runs with its package in the store, and callbacks scheduled through
   `setTimeout`, `setInterval`, `setImmediate`, `process.nextTick`,
   `queueMicrotask`, `Promise#then` and `EventEmitter` listeners carry the
   packages that were on the stack when they were scheduled.

Why both: a package can hand `fetch` to a timer (`setTimeout(fetch, 0, url)`).
When the request starts, no frame of the package is on the stack, so a
stack-only check sees first-party code and allows it. The
`indexed-btree` replay shows this with `WARRANT_ATTRIBUTION=stack`.

Rule: **every** attributed package must be allowed. First-party code (files
outside `node_modules`) is allowed by default. Packages listed as `transport`
(HTTP clients, for example) inherit their caller's attribution. Packages
listed as `bundled` (npm) own everything nested inside them. A child process
started by a package inherits its attribution (`WARRANT_TAINT`), and the gate
is forced into the child through `NODE_OPTIONS`.

## Config (`warrant.runtime.json`)

```json
{
  "machine": "dev-laptop",
  "mode": "enforce",
  "decisions": ".warrant/decisions",
  "approved_scope": ".warrant/approved-scope.yaml",
  "spool": ".warrant/spool",
  "broker_url": "http://localhost:7700",
  "machine_key_file": "machine.key",
  "transport": [],
  "bundled": ["npm"],
  "tools": { "npm": { "net.connect": ["localhost:4873"], "proc.spawn": ["*"], "fs.read.secret": ["*"] } }
}
```

Environment overrides: `WARRANT_CONFIG`, `WARRANT_MODE` (`enforce` or
`report`), `WARRANT_MACHINE`, `WARRANT_DECISIONS`, `WARRANT_SCOPE`,
`WARRANT_SPOOL`, `WARRANT_BROKER_URL`, `WARRANT_QUIET`, `WARRANT_VERBOSE`,
`WARRANT_ATTRIBUTION=stack` (stack only, for comparison).

Decision rules, in order: deny entries in the package's `decision.json`
(exact match), allow entries, then the approved scope of its last warranted
version; a package with no decision and no approved scope is denied.

## Report-only mode

`mode: "report"` records what would have been denied (`runtime.report` in the
ledger) and lets it through. Use it to tune `transport` and `tools` lists
before enforcing.

## Ledger and broker

Each denial goes to the ledger spool (`runtime.deny` / `runtime.report`); the
broker ingests the spool into the hash-chained `ledger.jsonl`. The gate holds
the machine key and signs claims for the broker
(`process.warrant.attest(destination, operation)`), naming the packages that
made the request. Connections to the broker are always allowed; the broker
makes the decision.

## Tests

```bash
npm run test:t3     # 24 attribution tests, 7 unit tests, ledger and SHIELD tests
```

Attribution scenarios covered: direct calls, laundering through
`setTimeout`/`then`/`nextTick`/`setImmediate`/an app helper/an event
listener, async frames after `await`, work scheduled at module load, `http.get`
and raw sockets, child processes, secret files, config writes, secret
environment variables, stack tampering, transport and bundled packages,
report-only mode, ledger records.

## Overhead

`npm run bench:gate` (median of 5 runs; Node 22.22.3, Windows 11, Core Ultra 7 155U; recorded run of
15 Dec 2026 in `bench/RESULTS-teammate3.md`). Absolute times vary between runs on a laptop (an earlier run
measured about half of these); the per-operation costs are what to compare.

| Workload | Without | With | Overhead |
|---|---|---|---|
| startup (`node -e 0`) | 112 ms | 208 ms | +96 ms |
| 2000 non-secret file reads | 2595 ms | 2558 ms | within noise |
| 100000 `process.env` reads | 1217 ms | 1203 ms | within noise |
| 300 HTTP GETs (keep-alive, loopback) | 323 ms | 540 ms | about 0.72 ms per request |
| 20000 `setTimeout(0)` | 52 ms | 770 ms | about 36 µs per callback |

The per-callback cost is one stack capture each time a callback is scheduled
(Node's own http code schedules about 22 callbacks per request). Planned
optimisation: tag the async context when execution enters a package, which
removes that capture.

## Limits (known, not hidden)

- In-process enforcement in Node is weak isolation. Native addons, `process.binding`, and code that runs before the preload are not covered. A malicious package that runs with the gate off can read the machine key, since it runs as the same OS user. The broker and decoys are the next layer: on a WARRANT machine the real credentials are not on disk.
- Non-Node child processes (`curl`, `sh`) are gated only at `proc.spawn`. What they do afterwards is not.
- `worker_threads` and ESM module-load taint are not covered (stack attribution still works for ESM).
- Union attribution can over-attribute in callback-heavy frameworks. Use `transport`, `tools` and report-only mode to tune. Lexical compartments (LavaMoat-style) are the stronger production design.
- Decisions are read from local files and are not signed yet.
