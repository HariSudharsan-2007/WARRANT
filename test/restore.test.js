import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { restorePlan } from "../restore/restore.js";
import { incidentReport } from "../restore/incident.js";

const d = { package: "stats-client", version: "1.3.0", verdict: "hold", pin: "1.2.0", hold_until: "2026-12-19T10:00:00.000Z", alert: true, allow: [],
  deny: [{ capability: "c1", kind: "net.connect", target: "testsvc.local:8443", need: 3, have: 2, why: "new host" }] };
const machines = JSON.parse(readFileSync("examples/machines.json", "utf8"));

test("each machine state maps to the right action", () => {
  const actions = Object.fromEntries(restorePlan(d, machines).map((p) => [p.machine, p.action]));
  assert.deepEqual(actions, {
    "ci-runner-1": "block",
    "dev-laptop-2": "deny and pin",
    "dev-laptop-3": "roll back and open incident",
    "build-box-4": "treat as exposed",
  });
});

test("incident draft lists denied capability and exposed machines", () => {
  const md = incidentReport(d, restorePlan(d, machines), new Date("2026-12-16T10:00:00Z"));
  assert.match(md, /testsvc\.local:8443/);
  assert.match(md, /Machines treated as exposed: 2/);
  assert.match(md, /DRAFT/);
});
