# Finale prep (19 Dec): checklist, live recipes, Q&A

## The day before

1. Fresh clone of `main` on the finale laptop (Windows): Node 22, git, Docker Desktop.
2. `npm run setup` (downloads OPA, installs packages with install scripts off), then `npm run preflight`: all PASS.
   OPA is about 100 MB: on a slow network this took 8 minutes (it prints progress). Bring `bin/opa.exe` on a USB
   stick too; copied into `bin/`, setup skips the download.
3. `npm run demo`: must end `All 42 checks passed`; the headline must say `signed with a local cosign key in the test bed` and `W3 merged via PR #1, approved by reviewer`.
4. `npm run testbed:save-images` (offline copy of the images), `npm run demo:lite` once (no-Docker fallback).
5. `npm run check-update -- @wt/keyv 5.6.0 6.0.0` and one public package, e.g. `npm run check-update -- dotenv 16.4.5 16.4.7 --approve-old`.

## Round 3: the live online session (19 Dec, 12:01 IST to 20 Dec)

The panel asks each team to explain the problem, demonstrate the solution, present the architecture, answer
technical questions, and possibly run **scenarios they have not seen**. They judge innovation, technical excellence,
functionality, security, scalability, responsible engineering and real-world impact.

**One hour before.** Docker Desktop running; `npm run testbed:up`; `npm run demo -- --no-up` once off-screen
(42 of 42); `npm run dashboard`; open http://localhost:7800 in one tab and the deck in another; a terminal in the
repository with a large font. Close mail and chat, mute notifications, plug in the charger. Test screen sharing on
the call tool and share the **browser window**, not the whole screen, so nothing private shows.

**Running order (about 10 minutes, then questions).** The deck's speaker notes hold the words.

| Slides | Who | Time |
|---|---|---|
| 1-2 cover, the problem | Tanay | 1:00 |
| 3-4 our idea, evidence levels | Hari, Laiba | 1:15 |
| 5 architecture | Tanay | 1:00 |
| 6 headline result | Hari | 0:40 |
| 7 live demo (dashboard, a scenario, Live map) | Tanay drives | 3:00 |
| 8-10 defence in depth, unseen scenarios, results | Tanay, Hari, Laiba | 2:00 |
| 11-13 criteria, limits, close | Laiba, Hari, Tanay | 1:30 |

If time is short, skip slide 11 and say one line per criterion during questions.

**Unseen scenarios: `npm run scenario`.** A judge names an ability and a history; it builds that package and its
git history in `.warrant/scenarios/` (text files and a local repository: nothing installed, run or published) and
runs the real TRACE and JUDGE on it, in about 5 seconds.

```
npm run scenario -- --list                     # the 10 abilities and 8 histories
npm run scenario -- net main                   # new server, pushed to main          -> W2, held
npm run scenario -- net reviewed               # same, PR an independent human approved -> W3, allowed
npm run scenario -- spawn bot-approved         # starts a program, PR approved by a bot and an AI -> W2, held
npm run scenario -- worm no-commit             # worm code in no commit              -> W0, held
npm run scenario -- net main --host api.example.org:8443   # a host the judge chooses
npm run scenario -- --all                      # all 80 combinations (about 5 minutes)
```

Abilities: net, timer, dynamic, spawn, eval, secret, env, config, hook, worm. Histories: no-commit (W0), tag-only
(W1), main, self-approved, bot-approved, no-access (W2), reviewed (W3), reviewed-named (W4 for a host or program).
On 18 Dec all 80 combinations gave the expected level with no errors: 10 allowed, 70 held. Secret reads, config
writes and install scripts stay held even when reviewed: the policy needs W4 or the organisation allowlist for them.

**Real packages a judge may name.** On 18 Dec we checked 14 real updates nobody had run before, with no errors (6 to
79 s each, most of it the clone): chalk, commander, debug, express, axios, lodash, uuid, minimist, ws, cross-spawn,
nanoid, ms (new dependency) were allowed. Two are held, and why matters:
- `yargs 17.7.1 -> 17.7.2`: nothing new, but this release came from a maintenance branch, not main, so its lines are
  W1. The rule asks for the default branch; an organisation that trusts that release branch adds it to its scope.
- `esbuild 0.24.0 -> 0.24.2`: its npm package is generated at publish, so the install script is in no commit (W0).
  That is our stated limit: built packages need build provenance.
Use `--approve-old` for public packages, or a package missing from the approved scope is judged on everything it does.

**If something breaks.** Dashboard down: the website has the same pages. Docker down: `npm run demo:lite`. Network
down: test bed packages and `npm run scenario` still work, public packages do not. Everything down: play the video
(website Home page or `demo/WARRANT-demo.mp4`) and keep talking.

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

**Does it scale?** Each update is checked on its own, so checks run in parallel; TRACE takes a median of 101 ms
per update and only the update's changed abilities need evidence. JUDGE is Open Policy Agent, which is built to be
run as many copies. It already runs in GitHub Actions on every push. GitHub's API limit (5,000 requests an hour
with a token) is the practical ceiling for review lookups. What does not scale yet: one key safe instance.

**What is responsible about how you built it?** A check never installs or runs package code; it only reads it.
Every attack replay runs against a local test bed on 127.0.0.1, never the public registry. Decoy tokens are made at
run time and never committed. Restore prints a cleanup plan and runs nothing. AI and bot approvals never count. We
publish our limits and report measured costs, not a percentage.

**Real-world impact?** It targets the account-takeover pattern behind event-stream, ua-parser-js and the 2025 worm
wave. `check-update` works on public npm today, and honest updates that add nothing risky pass with no extra work.

**What is new about it?** Signatures and provenance describe the package and who published it. WARRANT judges each
new ability, line by line, by whether a second person reviewed it, and asks for more proof the riskier it is.

**Why not run the package in a sandbox and watch it?** Malware often waits, checks for sandboxes, or only runs on
install in CI. Reading the code and its history needs nothing to run. The Guard then watches at run time anyway.

**Can a package hide its target?** Then TRACE marks it `dynamic`, and a new dynamic call still counts as new and
needs W3 (`npm run scenario -- dynamic main` shows it held). It can never reach W4, because nobody can name it.

## Who answers what

- TRACE (extraction, blame, PR lookup): Hari.
- JUDGE (Rego policy, `warrant check`, gates, restore): Laiba.
- Runtime gate, SHIELD (broker, decoys, tripwire), test bed, replays, demo, integration: Tanay.
