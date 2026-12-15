// CI gate: fail the build if the lockfile resolves any package version that JUDGE has held.
import { readFileSync } from "node:fs";

export function lockedVersions(lock) {
  const out = [];
  for (const [p, info] of Object.entries(lock.packages ?? {})) {
    if (!p || !info?.version) continue;
    const name = info.name ?? p.slice(p.lastIndexOf("node_modules/") + "node_modules/".length);
    out.push({ name, version: info.version });
  }
  return out;
}

export function ciGate(lockfile, decisions) {
  const lock = JSON.parse(readFileSync(lockfile, "utf8"));
  const held = new Map(decisions.filter((d) => d.verdict === "hold").map((d) => [`${d.package}@${d.version}`, d]));
  const violations = lockedVersions(lock)
    .filter((p) => held.has(`${p.name}@${p.version}`))
    .map((p) => {
      const d = held.get(`${p.name}@${p.version}`);
      return { package: p.name, version: p.version, pin: d.pin, hold_until: d.hold_until, deny: d.deny.map((x) => `${x.kind} ${x.target}`) };
    });
  return { ok: violations.length === 0, violations };
}
