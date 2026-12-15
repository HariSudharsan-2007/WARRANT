#!/usr/bin/env node
// warrant: command-line entry point.
import { runCheck, report } from "./check.js";
import { verify, append } from "../../ledger/ledger.js";
import { loadDecisions, applyInstallGate } from "../../guard/install/gate.js";
import { ciGate } from "../../guard/ci/gate.js";
import { restorePlan, formatPlan } from "../../restore/restore.js";
import { incidentReport } from "../../restore/incident.js";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) o[argv[i].slice(2)] = argv[i + 1]?.startsWith("--") || argv[i + 1] === undefined ? true : argv[++i];
    else o._.push(argv[i]);
  }
  return o;
}

const USAGE = `usage:
  warrant check --trace trace.json --scope approved-scope.yaml [--out decision.json] [--ledger out/ledger.jsonl]
  warrant install-gate --project <dir> [--decisions out/decisions]
  warrant ci-gate --lockfile package-lock.json [--decisions out/decisions]
  warrant restore --decision decision.json --machines machines.json [--incident out/incident.md]
  warrant ledger verify [--ledger out/ledger.jsonl]`;

const commands = {
  async check(o) {
    if (!o.trace || !o.scope) throw new Error(USAGE);
    const d = runCheck({ trace: o.trace, scope: o.scope, out: o.out, ledger: o.ledger ?? "out/ledger.jsonl" });
    console.log(report(d));
    return d.verdict === "allow" ? 0 : 2; // exit 2 = held, so CI fails closed
  },
  async "install-gate"(o) {
    if (!o.project) throw new Error(USAGE);
    const plan = applyInstallGate(o.project, loadDecisions(o.decisions ?? "out/decisions"));
    append(o.ledger ?? "out/ledger.jsonl", "install-gate", plan);
    console.log(`install gate: scripts off by default; pinned ${JSON.stringify(plan.pins)}; warranted scripts: ${plan.allowedScripts.join(", ") || "none"}`);
    return 0;
  },
  async "ci-gate"(o) {
    if (!o.lockfile) throw new Error(USAGE);
    const r = ciGate(o.lockfile, loadDecisions(o.decisions ?? "out/decisions"));
    append(o.ledger ?? "out/ledger.jsonl", "ci-gate", r);
    if (r.ok) console.log("CI gate: PASS (no held versions in lockfile)");
    else for (const v of r.violations) console.log(`CI gate: FAIL  ${v.package}@${v.version} is held until ${v.hold_until} (${v.deny.join(", ")}); use ${v.pin}`);
    return r.ok ? 0 : 2;
  },
  async restore(o) {
    if (!o.decision || !o.machines) throw new Error(USAGE);
    const d = JSON.parse(readFileSync(o.decision, "utf8"));
    const plan = restorePlan(d, JSON.parse(readFileSync(o.machines, "utf8")));
    console.log(`RESTORE PLAN for ${d.package}@${d.version} (printed only, nothing executed)\n` + formatPlan(plan));
    append(o.ledger ?? "out/ledger.jsonl", "restore-plan", { package: d.package, version: d.version, plan });
    if (plan.some((p) => p.action !== "block" && p.action !== "deny and pin")) {
      const f = o.incident ?? "out/incident.md";
      mkdirSync(path.dirname(path.resolve(f)), { recursive: true });
      writeFileSync(f, incidentReport(d, plan));
      console.log(`incident draft written to ${f}`);
    }
    return 0;
  },
  async ledger(o) {
    if (o._[1] !== "verify") throw new Error(USAGE);
    const r = verify(o.ledger ?? "out/ledger.jsonl");
    console.log(r.ok ? `ledger OK: ${r.entries} entries, head ${r.head.slice(0, 12)}` : `ledger BROKEN at entry ${r.at}: ${r.error}`);
    return r.ok ? 0 : 1;
  },
};

const o = args(process.argv.slice(2));
const cmd = commands[o._[0]];
if (!cmd) {
  console.error(USAGE);
  process.exit(64);
}
try {
  process.exit(await cmd(o));
} catch (e) {
  console.error(`warrant: ${e.message}`);
  process.exit(1); // any error = fail closed
}
