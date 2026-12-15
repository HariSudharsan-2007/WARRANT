// Restore mode: for a held release, decide what to do on each machine.
// In the MVP every action is PRINTED as a plan; nothing destructive is executed.
export function restorePlan(decision, machines) {
  return machines
    .filter((m) => m.package === decision.package)
    .map((m) => {
      const base = { machine: m.machine, package: m.package, version: m.version };
      const heldVersion = m.version === decision.version;
      if (!m.installed || !heldVersion)
        return { ...base, state: "not installed", action: "block", steps: [`install gate blocks ${decision.package}@${decision.version}`] };
      if (m.has_run_records === false)
        return { ...base, state: "no run records", action: "treat as exposed", steps: exposedSteps(decision) };
      if (!m.ran)
        return {
          ...base, state: "installed, never ran", action: "deny and pin",
          steps: [
            `runtime gate denies: ${decision.deny.map((x) => `${x.kind} ${x.target}`).join(", ")}`,
            `reinstall ${decision.package}@${decision.pin} (last warranted version)`,
          ],
        };
      return { ...base, state: "ran", action: "roll back and open incident", steps: exposedSteps(decision) };
    });
}

function exposedSteps(d) {
  const steps = [
    "isolate the machine from the network (except the WARRANT broker)",
    `roll back ${d.package} to ${d.pin}`,
    "revoke and reissue every credential the machine could reach (broker issues new tickets)",
  ];
  if (d.deny.some((x) => x.kind === "config.write"))
    steps.push(`inspect and restore ${d.deny.filter((x) => x.kind === "config.write").map((x) => x.target).join(", ")}`);
  if (d.deny.some((x) => x.kind === "install.hook")) steps.push("check for persistence left by install hooks");
  steps.push("open an incident; the regulator report draft is written to out/incident.md");
  return steps;
}

export function formatPlan(plan) {
  if (plan.length === 0) return "  no machine records for this package";
  return plan
    .map((p) => `${p.machine.padEnd(12)} ${p.state.padEnd(22)} -> ${p.action}\n${p.steps.map((s) => `    - ${s}`).join("\n")}`)
    .join("\n");
}
