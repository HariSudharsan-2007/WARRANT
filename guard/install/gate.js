// Install gate: turns decision.json files into install-time controls using standard npm features.
//   1. .npmrc  ignore-scripts=true   -> no install script runs by default
//   2. package.json "overrides"       -> held packages are pinned to their last warranted version
//   3. .warrant/allowed-scripts.json  -> only packages whose install.hook was warranted get
//                                        `npm rebuild <pkg>` (which runs their install scripts)
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { validate } from "../../judge/cli/validate.js";

export function loadDecisions(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => validate("decision", JSON.parse(readFileSync(path.join(dir, f), "utf8"))));
}

export function planInstall(decisions) {
  const pins = {};
  const allowedScripts = [];
  const blocked = [];
  for (const d of decisions) {
    if (d.verdict === "hold" && d.pin) {
      pins[d.package] = d.pin;
      blocked.push(`${d.package}@${d.version}`);
    }
    if (d.verdict === "allow" && d.allow.some((a) => a.kind === "install.hook")) allowedScripts.push(d.package);
  }
  return { pins, allowedScripts: [...new Set(allowedScripts)].sort(), blocked };
}

export function applyInstallGate(projectDir, decisions) {
  const plan = planInstall(decisions);

  const npmrc = path.join(projectDir, ".npmrc");
  let rc = existsSync(npmrc) ? readFileSync(npmrc, "utf8") : "";
  if (!/^ignore-scripts\s*=\s*true/m.test(rc)) {
    rc = rc.replace(/^ignore-scripts\s*=.*$/m, "").trimEnd();
    rc = (rc ? rc + "\n" : "") + "ignore-scripts=true\n";
    writeFileSync(npmrc, rc);
  }

  const pj = path.join(projectDir, "package.json");
  const pkg = JSON.parse(readFileSync(pj, "utf8"));
  // npm rejects an override for a direct dependency unless the dependency's own spec is the
  // exact same version (EOVERRIDE), so direct dependencies are pinned in place as well.
  for (const field of ["dependencies", "devDependencies", "optionalDependencies"])
    for (const [name, pin] of Object.entries(plan.pins))
      if (pkg[field]?.[name] !== undefined) pkg[field][name] = pin;
  pkg.overrides = { ...(pkg.overrides ?? {}), ...plan.pins };
  writeFileSync(pj, JSON.stringify(pkg, null, 2) + "\n");

  mkdirSync(path.join(projectDir, ".warrant"), { recursive: true });
  writeFileSync(
    path.join(projectDir, ".warrant", "allowed-scripts.json"),
    JSON.stringify({ allowedScripts: plan.allowedScripts }, null, 2) + "\n"
  );
  return plan;
}
