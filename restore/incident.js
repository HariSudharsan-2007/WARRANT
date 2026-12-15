// Drafts an incident report for human review. It is a template, not legal advice:
// the organisation's security and legal team must check every field before anything is filed.
export function incidentReport(decision, plan, now = new Date()) {
  const exposed = plan.filter((p) => p.action !== "block" && p.action !== "deny and pin");
  const certInDue = new Date(now.getTime() + 6 * 3600e3).toISOString();
  const craDue = new Date(now.getTime() + 24 * 3600e3).toISOString();
  return `# Incident draft: ${decision.package}@${decision.version}

**Status:** DRAFT for human review. Detected ${now.toISOString()} by WARRANT.

## Summary
${decision.package}@${decision.version} added capabilities without the required review evidence.
The release is held until ${decision.hold_until} and pinned to ${decision.pin}.

| Capability | Target | Needed | Had | Reason |
|---|---|---|---|---|
${decision.deny.map((x) => `| ${x.kind} | ${x.target} | ${x.need === 99 ? "blocked" : "W" + x.need} | W${x.have} | ${x.why} |`).join("\n")}

## Affected machines
| Machine | State | Action |
|---|---|---|
${plan.map((p) => `| ${p.machine} | ${p.state} | ${p.action} |`).join("\n")}

Machines treated as exposed: ${exposed.length}

## Reporting deadlines to confirm
- CERT-In: covered incidents reported within 6 hours of noticing (draft due by ${certInDue}).
- EU Cyber Resilience Act: if you are a manufacturer and this is an actively exploited vulnerability or severe incident affecting your product, early warning within 24 hours (draft due by ${craDue}).

## Evidence
- Decision and alerts are in the WARRANT ledger (verify with \`warrant ledger verify\`).
`;
}
