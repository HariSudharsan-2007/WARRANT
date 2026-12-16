# Submission text (draft for the portal)

Copy the parts the portal asks for. Numbers are from `bench/RESULTS.md`; keep them as written.

**Project name:** WARRANT

**Track:** Software Supply Chain Security & Policy Enforcement

**Links:**
- Website (results recorded by GitHub Actions on every push): https://harisudharsan-2007.github.io/WARRANT/
- Source code: https://github.com/HariSudharsan-2007/WARRANT
- Demo video: (add the link once uploaded)

**One line:** Evidence-based capability holds for npm dependencies: an update may use a new capability only if
git and code review show that a second person approved it.

**Problem.** Supply-chain attacks on npm (event-stream, ua-parser-js, the 2025 worm wave) ship through real
maintainer accounts with valid signatures. A signature says who published; it cannot tell a reviewed change from
code pushed by a stolen account, or from code that is in no commit at all.

**What WARRANT does.**
1. TRACE reads both versions of an update and lists what the new one newly does: network hosts, processes,
   secret reads, agent and editor config writes, install hooks. It traces every line behind each capability to
   git and the forge, and gives it an evidence level: W0 (in no commit) to W4 (approved by an independent human
   with write access, and the PR names the target). Bots and AI approvals never count.
2. JUDGE (a Rego policy run by OPA) requires more evidence for riskier capabilities and holds the update when it
   falls short: pinned to the last good version for 72 hours, all maintainers alerted.
3. On the machine, a Node runtime gate enforces the decision per capability; real credentials stay in a broker
   that issues one-time tickets; decoy tokens sit where malware looks and fire a tripwire when used.
4. Every decision, denial, ticket and tripwire event goes to a hash-chained ledger.

**Results (16 Dec 2026).**
- Test bed: 7 of 7 attack-style updates at the expected verdict; two signed updates with the same code and the
  same key: the one pushed straight to main is held, the reviewed one is allowed.
- 151 consecutive updates of 50 popular npm packages: no new capabilities, so no false holds; median 101 ms each.
- Worm replay: 1 real secret stolen on the unprotected machine, 0 on WARRANT machines. 15 of 15 unwarranted
  credential requests refused.
- Runtime gate cost per operation: HTTP +0.72 ms, timers +36 µs.
- Full demo: 42 of 42 checks on the Docker test bed and on the no-Docker lite test bed.
- `npm run check-update -- <package> <from> <to>` checks any update live, from the test bed, public npm or local
  folders.

**Limits.** TRACE is static (computed targets show as `dynamic`); in-process enforcement is weak isolation;
decisions are not signed yet; packages that publish build output not in git come out W0.

**Built with:** Node.js 22, TypeScript, acorn, Open Policy Agent (Rego), Docker (Verdaccio, Gitea), cosign
(local key in the test bed).

**Repository:** https://github.com/HariSudharsan-2007/WARRANT

**Team:** Tanay (lead: runtime gate, SHIELD, test bed, demo, integration), Hari (TRACE), Laiba (JUDGE).
