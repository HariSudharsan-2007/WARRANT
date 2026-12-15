# Fixture decisions

Stand-ins for JUDGE output, in the `decision.json` interface format, so the
runtime gate, the broker and `make demo` can run before (or without) the
TRACE and JUDGE stages. `demo/run-demo.mjs` uses JUDGE's real output from
`.warrant/decisions/` when the team pipeline has produced it, and falls back to
these files otherwise; it prints which source it used.

`approved-scope.yaml` lists each package's last warranted version and what it
was approved to do (hosts, commands, data sources, config writes).
