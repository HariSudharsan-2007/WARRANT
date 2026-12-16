import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { validate } from "./validate.js";
import { evalDecision } from "./opa.js";
import { append } from "../lib/ledger.js";

export const HOLD_HOURS = 72;

export function loadScope(file) {
  return validate("scope", yaml.load(readFileSync(file, "utf8")) ?? { packages: {} });
}

// Pure decision step: trace + scope -> decision (no files written).
export function decide(trace, scope, now = new Date()) {
  validate("trace", trace);
  const d = evalDecision({ trace, scope });
  const held = d.verdict === "hold";
  const decision = {
    ...d,
    hold_until: held ? new Date(now.getTime() + HOLD_HOURS * 3600e3).toISOString() : null,
    alert: held,
  };
  return validate("decision", decision);
}

// Alert every maintainer: one account may be compromised, so nobody is skipped.
export function buildAlert(decision, scope) {
  const maintainers = scope.packages?.[decision.package]?.maintainers ?? [];
  return {
    package: decision.package,
    version: decision.version,
    hold_until: decision.hold_until,
    notify: maintainers,
    message:
      `${decision.package}@${decision.version} is held until ${decision.hold_until}. ` +
      `Unwarranted capabilities: ` +
      decision.deny.map((x) => `${x.kind} ${x.target} (need W${x.need === 99 ? "-" : x.need}, have W${x.have}: ${x.why})`).join("; ") +
      `. If you did not make this change, your account may be compromised.`,
  };
}

export function report(d) {
  const lines = [`WARRANT  ${d.package}@${d.version}  verdict: ${d.verdict.toUpperCase()}`];
  for (const a of d.allow) lines.push(`  ALLOW  ${a.kind.padEnd(15)} ${a.target.padEnd(28)} W${a.have} >= W${a.need}`);
  for (const x of d.deny)
    lines.push(`  DENY   ${x.kind.padEnd(15)} ${x.target.padEnd(28)} ${x.need === 99 ? "blocked" : `W${x.have} <  W${x.need}`}  (${x.why})`);
  if (d.verdict === "hold") lines.push(`  Held until ${d.hold_until}; pinned to ${d.pin}; all maintainers alerted.`);
  return lines.join("\n");
}

// File name for a package's alert: "@scope/name" has a slash, so it becomes "scope__name".
export function alertFile(pkg, version) {
  return `${pkg.replace(/^@/, "").replace(/\//g, "__")}-${version}.json`;
}

export function runCheck({ trace, scope, out, ledger = "out/ledger.jsonl", alertsDir = "alerts", now = new Date() }) {
  const t = JSON.parse(readFileSync(trace, "utf8"));
  const s = loadScope(scope);
  const d = decide(t, s, now);
  if (out) {
    mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    writeFileSync(out, JSON.stringify(d, null, 2) + "\n");
  }
  append(ledger, "decision", d, now);
  if (d.alert) {
    const a = buildAlert(d, s);
    mkdirSync(alertsDir, { recursive: true });
    writeFileSync(path.join(alertsDir, alertFile(d.package, d.version)), JSON.stringify(a, null, 2) + "\n");
    append(ledger, "alert", a, now);
  }
  return d;
}
