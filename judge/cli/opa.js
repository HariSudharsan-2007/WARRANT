import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function findOpa() {
  if (process.env.OPA_BIN) return process.env.OPA_BIN;
  for (const f of ["bin/opa", "bin/opa.exe"]) {
    const p = path.join(ROOT, f);
    if (existsSync(p)) return p;
  }
  return process.platform === "win32" ? "opa.exe" : "opa";
}

export const POLICY_DIR = path.join(ROOT, "judge", "policy");

// Evaluate data.warrant.decision for one input object.
export function evalDecision(input) {
  const r = spawnSync(
    findOpa(),
    ["eval", "--stdin-input", "--format", "json", "-d", POLICY_DIR, "data.warrant.decision"],
    { input: JSON.stringify(input), encoding: "utf8" }
  );
  if (r.error) throw new Error(`could not run OPA (${r.error.message}). Install it or set OPA_BIN.`);
  if (r.status !== 0) throw new Error(`OPA failed: ${r.stderr}`);
  const out = JSON.parse(r.stdout);
  const v = out.result?.[0]?.expressions?.[0]?.value;
  if (!v) throw new Error("policy returned no decision");
  return v;
}
