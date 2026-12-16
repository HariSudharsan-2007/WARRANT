# Finale prep (19 Dec): checklist, live recipes, Q&A

## The day before

1. Fresh clone of `main` on the finale laptop (Windows): Node 22, git, Docker Desktop.
2. `npm run setup` (downloads OPA, installs packages with install scripts off), then `npm run preflight`: all PASS.
   OPA is about 100 MB: on a slow network this took 8 minutes (it prints progress). Bring `bin/opa.exe` on a USB
   stick too; copied into `bin/`, setup skips the download.
3. `npm run demo`: must end `All 42 checks passed`; the headline must say `signed with a local cosign key in the test bed` and `W3 merged via PR #1, approved by reviewer`.
4. `npm run testbed:save-images` (offline copy of the images), `npm run demo:lite` once (no-Docker fallback).
5. `npm run check-update -- @wt/keyv 5.6.0 6.0.0` and one public package, e.g. `npm run check-update -- dotenv 16.4.5 16.4.7 --approve-old`.

## On stage

- Open the dashboard first: `npm run dashboard`, then http://localhost:7800 (full screen, zoom 125% on a projector).
  Check an update from the form; the Activity view shows the demo's denials and tripwire alerts as they land.
- Docker: `npm run demo -- --no-up` if the test bed is already up. No Docker: `npm run demo:lite`.
- Unseen updates: `npm run check-update -- <package> <from> <to>`, recipes in `demo/RECORDING.md` ("Live at the finale").
- If the network is down: test bed packages and local folders still work; public packages need the network.
- A second clone, or `.warrant` deleted: the test bed's registry is a Docker volume shared by every clone. The seed
  now rebuilds the headline's signature evidence from the published tarballs. For a clean slate: `npm run testbed:reset`.

## One-paragraph pitch

A signature says who published a package, not whether anyone checked the code. WARRANT reads what each update
newly does (network hosts, processes, secret reads, config writes, install hooks), traces every line behind it
to git (in a commit? on main? approved by an independent human with write access?), and gives each capability an
evidence level, W0 to W4. A Rego policy holds what lacks the evidence its risk needs. On the machine, a runtime
gate enforces the decision, real credentials stay in a broker, and decoy tokens turn theft into an alarm.

## Questions judges are likely to ask

**Why not just signatures or npm provenance?**
Our headline: two stats-client 1.3.0 tarballs with the same code and the same signing key. One was pushed
straight to main (W2), one merged through a PR a second person approved (W3). The signature verifies for both;
WARRANT allows only the reviewed one. Provenance says where a build ran, not whether anyone reviewed the change.

**What are W0–W4?** W0: line in no commit at the release. W1: commit not on the default branch. W2: on main, no
independent review. W3: approved by a human with write access who is neither author nor pusher (bots and AI
never count). W4: W3 and the PR or CHANGELOG names the exact target. In scope: W2; new host/process/code
load: W3; new install hook or secret read: W4; secret read or config write outside scope: blocked.

**What if an attacker compromises the maintainer's account?** They can push to main (W2) but not produce an
independent approval from another account with write access. New capabilities then need W3, so they are held,
and every maintainer is alerted ("if you did not make this change, your account may be compromised").

**What if two maintainers collude, or the reviewer is compromised too?** W3 is satisfied. WARRANT raises the
cost from one account to two; it does not make collusion impossible. The runtime gate, broker and decoys still
limit what the code can take.

**What can TRACE not see?** It is static: targets built at run time show as `dynamic`, minified or native code
it cannot follow is missed. The runtime gate is the second line: in the indexed-btree replay the request leaves
from a timer with no package frame on the stack; AsyncLocalStorage attribution still blocks it.

**False positives?** 151 consecutive updates of 50 popular npm packages: none added a capability (median 101 ms
per update). A package with build output (`dist/` not in git) comes out W0: the published code is in no commit.
That is the rule; build provenance would fix it and is not done yet.

**Performance?** Measured on loopback per operation: HTTP +0.72 ms, timers +36 µs, fs and env reads within
noise, startup +96 ms. We do not claim a percentage.

**Is the gate a sandbox?** No. In-process enforcement in Node is weak isolation: native addons and code before
the preload are not covered. That is why real credentials are not on the machine (broker) and decoys sit where
malware looks. Worm replay: 1 real secret stolen on the baseline machine, 0 on WARRANT machines.

**Can AI approve something?** No. Bots and AI approvers never count; 0 of 150 decisions changed when an AI
layer claimed W4 or added "safe" verdicts.

**What is not done?** Decisions are local files, not signed. One broker instance, JSON state, no HSM. Reviews
from GitHub and Gitea only. Demo signatures use a local cosign key, not npm provenance.

## Who answers what

- TRACE (extraction, blame, PR lookup): Hari.
- JUDGE (Rego policy, `warrant check`, gates, restore): Laiba.
- Runtime gate, SHIELD (broker, decoys, tripwire), test bed, replays, demo, integration: Tanay.
