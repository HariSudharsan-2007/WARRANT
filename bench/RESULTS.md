# WARRANT Benchmark & Evaluation Results

## 1. TRACE Capability Diff & Interventions Metric (Teammate 2)

- **Dataset:** 50 popular npm packages × last 5 stable releases (151 consecutive version updates evaluated)
- **Updates with zero new capabilities (inherited automatically):** 148 / 151
- **Updates introducing new capabilities (sent to W0–W4 review check):** 3 / 151 (1.99 per 100 updates before W3/W4 PR auto-approval)
- **Target comparison:** Deck target is **< 5 manual reviews per 100 updates** once reviewed PRs (W3/W4) auto-pass.

### Sample Capability Changes Detected Across Real Releases
- `date-fns` (4.1.0 → 4.2.0): `fs.read.secret` (process.env.TZ)
- `morgan` (1.11.0 → 1.12.0): `fs.read.secret` (process.env.NO_COLOR)
- `execa` (10.1.0 → 10.1.1): `fs.read.secret` (process.env.FORCE_COLOR)

## 2. TRACE Static Analysis Overhead (Teammate 2)

- **Median AST extraction + capability diff latency:** 71.41 ms per package update
- **p95 AST extraction + capability diff latency:** 934.27 ms per package update

## 3. Policy, AI Non-Escalation & Runtime Security (Teammates 1 & 3)

| Metric | Target | Result |
| :--- | :--- | :--- |
| Unwarranted credential requests denied (SHIELD broker) | 100% denied | _Fill from Teammate 3 broker test_ |
| Real secrets stolen in worm replay (SHIELD decoy/tripwire) | 0 secrets | _Fill from Teammate 3 worm replay_ |
| AI proposer fuzz test (hostile prompts raising W-level) | 0 escalations | _Fill from Teammate 1 Rego/fuzz test_ |
| Runtime egress hook overhead | < 5% | _Fill from Teammate 3 runtime test_ |
