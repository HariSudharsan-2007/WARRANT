import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { applyInstallGate, planInstall } from "../guard/install/gate.js";

const held = { package: "keyv", version: "6.0.0", verdict: "hold", pin: "5.6.0", hold_until: "2026-12-19T10:00:00.000Z", alert: true,
  allow: [], deny: [{ capability: "h", kind: "install.hook", target: "preinstall", need: 4, have: 2, why: "install hook" }] };
const ok = { package: "esbuild", version: "0.25.0", verdict: "allow", pin: null, hold_until: null, alert: false,
  allow: [{ capability: "h", kind: "install.hook", target: "postinstall", need: 4, have: 4 }], deny: [] };

test("held package is pinned, warranted hook is allowed", () => {
  const p = planInstall([held, ok]);
  assert.deepEqual(p.pins, { keyv: "5.6.0" });
  assert.deepEqual(p.allowedScripts, ["esbuild"]);
});

test("gate writes ignore-scripts, overrides and allowlist", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "proj-"));
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "app", dependencies: { keyv: "^6.0.0" } }));
  writeFileSync(path.join(dir, ".npmrc"), "ignore-scripts=false\nregistry=http://localhost:4873/\n");
  applyInstallGate(dir, [held, ok]);
  const rc = readFileSync(path.join(dir, ".npmrc"), "utf8");
  assert.match(rc, /^ignore-scripts=true$/m);
  assert.doesNotMatch(rc, /ignore-scripts=false/);
  assert.match(rc, /registry=/);
  const pj = JSON.parse(readFileSync(path.join(dir, "package.json")));
  assert.deepEqual(pj.overrides, { keyv: "5.6.0" });
  assert.equal(pj.dependencies.keyv, "5.6.0", "direct dependency pinned to the same spec, or npm fails with EOVERRIDE");
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, ".warrant/allowed-scripts.json"))).allowedScripts, ["esbuild"]);
});
