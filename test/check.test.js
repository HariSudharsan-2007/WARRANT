import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decide, loadScope, buildAlert } from "../judge/cli/check.js";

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

test("invalid trace fails closed", () => {
  assert.throws(() => decide({ package: "x" }, scope, now), /invalid trace/);
});
