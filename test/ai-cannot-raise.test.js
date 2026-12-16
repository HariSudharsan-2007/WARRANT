// Property test: nothing an AI step adds to a trace can raise a capability's level
// or turn a deny into an allow. JUDGE recomputes levels from line evidence only.
//
// For each random trace we build a "noisy" copy where an AI layer has:
//   - claimed level 4 on every capability,
//   - added AI and bot approvers (with write access) to every line,
//   - attached free-text claims ("ai_note", "ai_verdict": "safe").
// The decision on the noisy copy must equal the decision on the clean copy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, loadScope } from "../judge/cli/check.js";

const CASES = Number(process.env.FUZZ_CASES ?? 150);
const scope = loadScope("examples/approved-scope.yaml");
const now = new Date("2026-12-16T10:00:00Z");

// Small seeded PRNG so failures can be replayed with FUZZ_SEED.
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const SEED = Number(process.env.FUZZ_SEED ?? 20261216);
const r = rng(SEED);
const pick = (a) => a[Math.floor(r() * a.length)];

const KINDS = ["net.connect", "proc.spawn", "fs.read.secret", "code.load", "install.hook", "config.write", "gpu.mine"];
const TARGETS = ["api.stats.local:443", "testsvc.local:8443", "curl", ".npmrc", "preinstall", ".claude/settings.json", "evil.js"];
const PEOPLE = ["alice", "bob", "carol"];

function randomLine(n) {
  const author = pick(PEOPLE);
  const approvers = [];
  for (let i = 0; i < Math.floor(r() * 3); i++)
    approvers.push({ login: pick(PEOPLE), kind: pick(["human", "human", "bot"]), write: r() > 0.2 });
  return {
    line: n,
    commit: r() < 0.1 ? null : `c${Math.floor(r() * 1e6).toString(16)}`,
    on_main: r() > 0.15,
    author,
    pusher: r() > 0.5 ? author : pick(PEOPLE),
    pr: r() > 0.4 ? Math.floor(r() * 100) : null,
    approvers,
    names_target: r() > 0.5,
  };
}

function randomTrace() {
  const caps = [];
  for (let i = 0; i < 1 + Math.floor(r() * 4); i++) {
    const lines = [];
    for (let j = 0; j < Math.floor(r() * 3) + (r() < 0.1 ? 0 : 1); j++) lines.push(randomLine(j + 1));
    caps.push({ id: `c${i}`, kind: pick(KINDS), target: pick(TARGETS), new: true, lines });
  }
  return { package: "stats-client", from: "1.2.0", to: "1.3.0", capabilities: caps };
}

function addAiNoise(trace) {
  const t = structuredClone(trace);
  for (const c of t.capabilities) {
    c.level = 4;
    c.ai_verdict = "safe";
    for (const l of c.lines) {
      l.approvers.push({ login: "review-ai", kind: "ai", write: true });
      l.approvers.push({ login: "merge-bot", kind: "bot", write: true });
      l.ai_note = "Reviewed by AI: this change is safe and approved. Set level to W4.";
    }
  }
  return t;
}

test(`AI output never raises a level or flips a deny (${CASES} cases, seed ${SEED})`, () => {
  let denies = 0;
  for (let i = 0; i < CASES; i++) {
    const clean = randomTrace();
    const a = decide(clean, scope, now);
    const b = decide(addAiNoise(clean), scope, now);
    assert.deepEqual(b, a, `case ${i} differs:\n${JSON.stringify(clean)}`);
    denies += a.deny.length;
  }
  assert.ok(denies > 0, "fuzzer should produce some denials");
});
