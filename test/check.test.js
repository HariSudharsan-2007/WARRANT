import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decide, loadScope, buildAlert, runCheck, alertFile } from "../judge/cli/check.js";

const scope = loadScope("examples/approved-scope.yaml");
const load = (f) => JSON.parse(readFileSync(f, "utf8"));
const now = new Date("2026-12-16T10:00:00Z");

test("headline demo: W2 update is held for 72 hours and pinned", () => {
  const d = decide(load("examples/trace-w2.json"), scope, now);
  assert.equal(d.verdict, "hold");
  assert.equal(d.pin, "1.2.0");
  assert.equal(d.hold_until, "2026-12-19T10:00:00.000Z");
  assert.equal(d.alert, true);
  assert.deepEqual(d.deny.map((x) => x.target), ["testsvc.local:8443"]);
});

test("headline demo: W3 update for the same host is allowed", () => {
  const d = decide(load("examples/trace-w3.json"), scope, now);
  assert.equal(d.verdict, "allow");
  assert.equal(d.hold_until, null);
  assert.equal(d.alert, false);
});

test("alert goes to every maintainer", () => {
  const d = decide(load("examples/trace-w2.json"), scope, now);
  assert.deepEqual(buildAlert(d, scope).notify, ["alice", "bob"]);
});

test("scoped package: held decision and alert are written (no crash on @scope/name)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "warrant-check-"));
  const trace = load("examples/trace-w2.json");
  trace.package = "@acme/stats-client";
  writeFileSync(path.join(dir, "trace.json"), JSON.stringify(trace));
  writeFileSync(path.join(dir, "scope.yaml"), "packages:\n  \"@acme/stats-client\":\n    version: 1.2.0\n    maintainers: [alice]\n    net.connect: [\"api.stats.local:443\"]\n");
  const d = runCheck({
    trace: path.join(dir, "trace.json"), scope: path.join(dir, "scope.yaml"),
    out: path.join(dir, "decisions", "d.json"), ledger: path.join(dir, "ledger.jsonl"), alertsDir: path.join(dir, "alerts"), now,
  });
  assert.equal(d.verdict, "hold");
  assert.equal(alertFile("@acme/stats-client", "1.3.0"), "acme__stats-client-1.3.0.json");
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, "alerts", "acme__stats-client-1.3.0.json"), "utf8")).notify, ["alice"]);
  assert.equal(JSON.parse(readFileSync(path.join(dir, "decisions", "d.json"), "utf8")).package, "@acme/stats-client");
});

test("invalid trace fails closed", () => {
  assert.throws(() => decide({ package: "x" }, scope, now), /invalid trace/);
});
