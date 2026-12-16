import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ciGate } from "../guard/ci/gate.js";

const held = { package: "stats-client", version: "1.3.0", verdict: "hold", pin: "1.2.0", hold_until: "x", alert: true, allow: [],
  deny: [{ capability: "c1", kind: "net.connect", target: "testsvc.local:8443", need: 3, have: 2, why: "new host" }] };

function lock(version) {
  const dir = mkdtempSync(path.join(tmpdir(), "lock-"));
  const f = path.join(dir, "package-lock.json");
  writeFileSync(f, JSON.stringify({ lockfileVersion: 3, packages: { "": { name: "app" },
    "node_modules/stats-client": { version }, "node_modules/a/node_modules/stats-client": { version: "1.1.0" } } }));
  return f;
}

test("lockfile with a held version fails", () => {
  const r = ciGate(lock("1.3.0"), [held]);
  assert.equal(r.ok, false);
  assert.equal(r.violations[0].pin, "1.2.0");
});

test("lockfile pinned to the warranted version passes", () => {
  assert.equal(ciGate(lock("1.2.0"), [held]).ok, true);
});
