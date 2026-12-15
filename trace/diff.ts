import * as fs from "fs";
import * as yaml from "js-yaml";
import { RawCapability } from "./extractor";

export interface DiffedCapability extends RawCapability {
  id: string;
  new: boolean;
}

interface ApprovedScopeFile {
  packages?: Record<
    string,
    Array<{ kind: string; target: string }>
  >;
}

/** Load optional approved-scope.yaml so known baseline capabilities stay marked new: false */
function loadApprovedTargets(scopePath: string | undefined, pkgName: string): Set<string> {
  const approved = new Set<string>();
  if (!scopePath || !fs.existsSync(scopePath)) return approved;

  const parsed = yaml.load(fs.readFileSync(scopePath, "utf-8")) as ApprovedScopeFile;
  const entries = parsed?.packages?.[pkgName] || [];
  for (const entry of entries) {
    approved.add(`${entry.kind}::${entry.target}`);
  }
  return approved;
}

/** Compare old vs new capabilities. Anything not in old (and not in approved-scope) is new: true */
export function diffCapabilities(
  pkgName: string,
  oldCaps: RawCapability[],
  newCaps: RawCapability[],
  approvedScopePath?: string
): DiffedCapability[] {
  const oldSet = new Set(oldCaps.map((c) => `${c.kind}::${c.target}`));
  const approvedSet = loadApprovedTargets(approvedScopePath, pkgName);

  // Deduplicate identical (kind, target, file, line) entries in newCaps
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
    const sig = `${cap.kind}::${cap.target}`;
    const isNew = !oldSet.has(sig) && !approvedSet.has(sig);
    return {
      ...cap,
      id: `c${idx}`,
      new: isNew,
    };
  });
}