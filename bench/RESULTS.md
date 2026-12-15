# WARRANT Benchmark & Evaluation Results

## 1. TRACE Capability Diff & Interventions Metric (Teammate 2)

- **Dataset:** 50 popular npm packages × last 5 stable releases (200 consecutive version updates evaluated)
- **Updates with zero new capabilities (inherited automatically):** 185 / 200
- **Updates introducing new capabilities (sent to W0–W4 review check):** 15 / 200 (7.5 per 100 updates before W3/W4 PR auto-approval)
- **Target comparison:** Deck target is **< 5 manual reviews per 100 updates** once reviewed PRs (W3/W4) auto-pass.

### Sample Capability Changes Detected Across Real Releases
- `express` (5.2.1 → 4.22.1): `proc.spawn` (dynamic)
- `yargs` (16.2.2 → 17.7.3): `fs.read.secret` (process.env.t)
- `boxen` (8.0.1 → 9.0.0): `fs.read.secret` (process.env.COLUMNS), `fs.read.secret` (process.env.LINES)
- `axios` (1.21.0 → 0.35.0): `fs.read.secret` (process.env.npm_config_no_proxy), `fs.read.secret` (process.env.NPM_CONFIG_NO_PROXY)
- `axios` (0.35.0 → 1.21.1): `fs.read.secret` (process.env.dynamic)
- `node-fetch` (3.3.2 → 2.6.13): `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic), `proc.spawn` (dynamic)
- `ws` (5.2.9 → 8.23.2): `fs.read.secret` (process.env.WS_NO_BUFFER_UTIL), `fs.read.secret` (process.env.WS_NO_UTF_8_VALIDATE)
- `bcrypt` (5.1.1 → 6.0.0): `install.hook` (install: node-gyp-build)

## 2. TRACE Static Analysis Overhead (Teammate 2)

- **Median AST extraction + capability diff latency:** 37.67 ms per package update
- **p95 AST extraction + capability diff latency:** 452.77 ms per package update

## 3. Policy, AI Non-Escalation & Runtime Security (Teammates 1 & 3)

| Metric | Target | Result |
| :--- | :--- | :--- |
| Unwarranted credential requests denied (SHIELD broker) | 100% denied | _Fill from Teammate 3 broker test_ |
| Real secrets stolen in worm replay (SHIELD decoy/tripwire) | 0 secrets | _Fill from Teammate 3 worm replay_ |
| AI proposer fuzz test (hostile prompts raising W-level) | 0 escalations | _Fill from Teammate 1 Rego/fuzz test_ |
| Runtime egress hook overhead | < 5% | _Fill from Teammate 3 runtime test_ |
