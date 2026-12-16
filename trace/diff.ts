import * as fs from "fs";
import * as yaml from "js-yaml";
import { RawCapability } from "./extractor";

export interface DiffedCapability extends RawCapability {
  id: string;
  new: boolean;
}

// approved-scope.yaml, team format (the one JUDGE reads):
//   packages:
//     stats-client:
//       version: 1.2.0
//       net.connect: ["api.stats.local:443"]
// The older list form ({ kind, target } entries) is still read.
const KINDS = ["net.connect", "proc.spawn", "fs.read.secret", "code.load", "install.hook", "config.write"];
const ALIASES: Record<string, string> = { hosts: "net.connect", commands: "proc.spawn", secrets: "fs.read.secret", paths: "config.write" };

export function loadApprovedTargets(scopePath: string | undefined, pkgName: string): Set<string> {
  const approved = new Set<string>();
  if (!scopePath || !fs.existsSync(scopePath)) return approved;
  const parsed = yaml.load(fs.readFileSync(scopePath, "utf-8")) as any;
  const entry = parsed?.packages?.[pkgName];
  if (Array.isArray(entry)) {
    for (const e of entry) if (e?.kind && e?.target !== undefined) approved.add(`${e.kind}::${e.target}`);
  } else if (entry && typeof entry === "object") {
    for (const [k, v] of Object.entries(entry)) {
      const kind = ALIASES[k] ?? k;
      if (!KINDS.includes(kind)) continue;
      for (const t of Array.isArray(v) ? v : [v]) if (t !== null && t !== undefined) approved.add(`${kind}::${t}`);
    }
  }
  return approved;
}

// What makes two capabilities "the same" across versions. A resolved target is its
// own identity. A "dynamic" one is identified by what was called ("http.request",
// "child_process.spawn") and counted across the package: one more such call than
// before is new. Not by file (bundlers rename and re-chunk files between releases)
// and not by call text (minifiers rename variables).
const dynKey = (c: RawCapability) => `${c.kind}::dynamic::${c.via}`;

/** Compare old vs new capabilities. Anything not in old (and not in approved scope) is new: true */
export function diffCapabilities(
  pkgName: string,
  oldCaps: RawCapability[],
  newCaps: RawCapability[],
  approvedScopePath?: string
): DiffedCapability[] {
  const oldSet = new Set(oldCaps.filter((c) => c.target !== "dynamic").map((c) => `${c.kind}::${c.target}`));
  const oldDynamic = new Map<string, number>();
  for (const c of oldCaps) if (c.target === "dynamic") oldDynamic.set(dynKey(c), (oldDynamic.get(dynKey(c)) ?? 0) + 1);
  const approvedSet = loadApprovedTargets(approvedScopePath, pkgName);

  const seen = new Set<string>();
  const uniqueNew: RawCapability[] = [];
  for (const cap of newCaps) {
    const key = `${cap.kind}::${cap.target}::${cap.file}::${cap.line}`;
    if (!seen.has(key)) {
      seen.add(key);
      uniqueNew.push(cap);
    }
  }

  return uniqueNew.map((cap, idx) => {
    let known: boolean;
    if (cap.target === "dynamic") {
      const left = oldDynamic.get(dynKey(cap)) ?? 0;
      known = left > 0;
      if (known) oldDynamic.set(dynKey(cap), left - 1);
    } else known = oldSet.has(`${cap.kind}::${cap.target}`) || approvedSet.has(`${cap.kind}::${cap.target}`);
    return { ...cap, id: `c${idx}`, new: !known };
  });
}
