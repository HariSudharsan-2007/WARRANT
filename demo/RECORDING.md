# Recording runbook (raw takes for the video)

The submitted video must be under 5 minutes and must show the headline demo
and keyv. Record raw takes with this runbook; Teammate 1 edits them with the
script. Target about 3 minutes 30 seconds of raw demo footage.

## Before recording (10 minutes)

1. Start Docker Desktop and wait until it is running.
2. `npm run preflight` — checks Docker, free disk, ports and that the images are present. Fix anything it flags before going on (keep several GB free on the drive holding Docker's data: a full disk mid-run can corrupt files).
3. Fresh state: `npm run testbed:reset`, then `npm run testbed:up` and `npm run testbed:seed`. The seed takes about a minute; do not record it.
4. Dry run once, off camera: `npm run demo`. It must end with `All 42 checks passed`. Run it after every `testbed:reset`: the headline must say `signed with a local cosign key in the test bed` and `W3 merged via PR #1, approved by reviewer`. If it says "lite test bed" instead, reset and seed again.
5. Terminal: dark theme, font size 18 or more, window about 120 x 32, clear the scrollback, hide the prompt path if it shows your name.
6. Close notifications. Nothing personal on screen (no email, no home path with your name if you can avoid it).

## Shots

| # | Time | Command (run with `--no-up`, the test bed is already up) | What to say (plain, no hype) |
|---|---|---|---|
| 1 | 0:00-0:35 | `node demo/run-demo.mjs --no-up --quick`, then pause on section 1 (TRACE -> JUDGE takes 10-25 s on Windows; cut the wait) | "Before anything installs, TRACE reads each update's code for new capabilities: network hosts, processes, secret reads, config writes, install hooks. For every new line it checks git: is it in a commit, on main, reviewed by someone other than the author? That gives an evidence level, W0 to W4. JUDGE, a Rego policy, decides. Seven updates: one is allowed, six are held, and each hold names the line and the level it lacked." Point at `@wt/router-core` (W0, code in no commit) and the two stats-client rows. |
| 2 | 0:35-1:35 | section 3 (headline) | "Two updates of stats-client, same code, same new host, both signed with a local key in the test bed. The signature verifies for both, so it cannot tell them apart. W2 was pushed straight to main and is denied the new host. The app keeps working: its approved stats host still answers. W3 was merged through a PR a second person approved, and it is allowed." Point at the `DENIED net.connect localhost:8443 ... need W3, have W2` line. |
| 3 | 1:35-2:40 | section 4 (keyv) | "keyv 6.0.0 adds a preinstall hook that reads the project's .npmrc, writes Claude Code and VS Code config, and sends what it read out. JUDGE holds the hook, so it is installed with scripts off. If the hook runs anyway, the runtime gate denies each step. In report-only mode the hook steals the token, but it is a decoy: when the attacker uses it, the tripwire fires and the machine is isolated." |
| 4 | 2:40-3:15 | section 5 (broker) | "Real credentials stay in the broker. App code and the reviewed release tool get one-time tickets. Everything else is refused. Publishing needs an organisation-signed grant for that exact tarball." |
| 5 | 3:15-3:30 | section 8 (ledger) and the final line | "Every decision, denial, broker request and tripwire event is in a hash-chained ledger, checked against the broker's checkpoint." |

Optional extra takes (for the backup recording or Q&A, not the 5-minute cut):

- `npm run replay:indexed-btree`: stack-only attribution misses the request; with AsyncLocalStorage it is blocked.
- `npm run replay:worm`: baseline machine loses its real token and the worm publishes; WARRANT machines lose 0 real secrets.

## Live at the finale: updates nobody has seen

The easiest way: `npm run dashboard`, open http://localhost:7800 and use the form (same check, shown as a page). The
commands below do the same from a terminal.

`npm run check-update -- <package> <from> <to>` runs TRACE and JUDGE on any update and explains each level.
Try each once on the finale laptop beforehand (the public-registry one needs the network).

- A test bed package: `npm run check-update -- @wt/keyv 5.6.0 6.0.0` (Docker test bed up; finds Gitea on its own).
- A public package a judge names: `npm run check-update -- <name> <from> <to> --approve-old`. Without
  `--approve-old` a package missing from the approved scope is held for what it already did; say so if asked.
  A package built at publish (`dist/` not in git) comes out W0: the published code is in no commit.
- A scenario a judge describes, built live in a folder:
  1. `mkdir demo-pkg`, write `package.json` and `index.js`, `git init -b main`, commit, `git tag v1.0.0`, copy the folder to `v1`.
  2. Add the change (a new host, a secret read, a postinstall hook). Do not commit it.
  3. `npm run check-update -- demo-pkg 1.0.0 1.1.0 --old v1 --new demo-pkg --repo demo-pkg --ref HEAD`: W0, held ("in no commit").
  4. Commit it on main: run again: W2, held for a new host ("no reviewed PR").
  5. A reviewed PR: write `prs.json` (`{"pulls":[{"number":1,"author":"<you>","merged_by":"<you>","commits":["<sha>"],"approvers":[{"login":"reviewer","kind":"human","write":true}]}]}`), add `--pr-file prs.json`: W3, a new host is allowed; a hook or a secret read is still held.

## Wording to keep

- W0 to W4 are evidence levels from git and reviews, not a trust score. "Held", not "blocked", for a capability hold (`hold` waits for evidence or an organisation pin); "blocked" only for the hard denies (secret or config write outside approved scope).
- "signed with a local key in the test bed", not "signed with provenance". Real npm provenance needs GitHub Actions and the public registry.
- "keyv reads .npmrc" (the project file), not "~/.npmrc".
- "capability", "approved scope", "maintainers", "capability hold".
- "designed to resist", not "hardened". Do not say "never" unless a test shows it.

## Backup recording (18 Dec)

Record the full `npm run demo` once, start to finish, as a single take. Keep
it locally with an offline copy of the images (`npm run testbed:save-images`),
in case the venue network is slow.

If Docker fails on the day, `npm run demo:lite` runs the same checks without
Docker (no git forge, Ed25519 instead of cosign; the output says both). Run it
once on the finale laptop beforehand so the npm cache is warm.
