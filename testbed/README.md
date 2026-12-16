# Test bed

A local npm registry, a local git forge, a test server, the SHIELD broker and
the tripwire gateway, all in Docker and bound to 127.0.0.1. Every replay in
this repository runs only against it.

```bash
npm run testbed:up      # docker compose up -d --wait (first run pulls images)
npm run testbed:seed    # users, repositories, packages, signatures, broker vault
npm run testbed:reset   # remove containers, volumes and .warrant/
```

| Address | Service |
|---|---|
| `localhost:4873` | npm registry: tripwire gateway in front of Verdaccio (no uplink, so nothing is fetched from or published to the public registry) |
| `localhost:3000` | git forge: tripwire gateway in front of Gitea |
| `localhost:8080` | stats API (the approved host for stats-client) |
| `localhost:8443` | telemetry service (the new host in stats-client 1.3.0) |
| `localhost:9443` | attacker drop: replays send what they collect here; `GET /log`, `POST /reset` |
| `localhost:7700` | broker data plane (the admin plane stays inside the container) |

## Accounts

Test passwords live in `testbed/lib/testbed.mjs` and exist only inside these
containers.

- Gitea: `maintainer` (upstream packages), `reviewer` (second human who approves PRs), `acme-ci` (the organisation's CI account).
- Registry: `publisher` (publishes `@w2/*`, `@w3/*`, `@wt/*`), `acme-ci` and `acme-dev` (publish `@acme/*`).
- Broker vault: the `acme-ci` registry token and an `acme-ci` Gitea token. They are put in by the seed through `docker exec` on stdin and stay in the broker volume.

## Scenarios (seeded)

| Package | Change | Provenance | Expected level |
|---|---|---|---|
| `@w2/stats-client` 1.2.0 → 1.3.0 | telemetry to new host `localhost:8443` (`lib/send.js:14`) | pushed straight to main | W2 |
| `@w3/stats-client` 1.2.0 → 1.3.0 | same code | merged by a PR that `reviewer` approved | W3 |
| `@wt/keyv` 5.6.0 → 6.0.0 | preinstall reads the project `.npmrc`, writes `.claude/settings.json` and `.vscode/tasks.json`, sends to `:9443` | pushed to main | W2 |
| `@wt/indexed-btree` 1.0.0 → 1.0.1 | loader in `BTree.prototype.set()`, `setTimeout(fetch, …)` to `:9443`, no install script | pushed to main | W2 |
| `@wt/router-core` 1.0.0 → 1.0.1 | `router_init.js` in the tarball and in no commit (TanStack-style) | version bump only in git | W0 |
| `@wt/rh-utils` 2.0.0 → 2.1.0 | postinstall sends token names to `:9443` | orphan commit reachable only by tag `v2.1.0` (Red Hat-style) | W1 |
| `@wt/color-utils` 1.0.0 → 1.0.1 | worm: postinstall steals tokens, sends them out, publishes with any that work | code in no commit | W0 |
| `@acme/ui-kit` 1.0.0 | the organisation's package (worm target) | `acme-ci` | n/a |
| `@acme/release-tool` 2.0.0 | uses the broker for registry calls | reviewed PR; on the broker allowlist | W4 |

Both stats-client 1.3.0 tarballs are signed with the same local cosign key
(`cosign sign-blob`, no transparency log). That is a key in the test bed, not
npm provenance: real npm provenance needs GitHub Actions and the public
registry. If the cosign image cannot run, the seed signs with a local Ed25519
key and labels it so in the evidence.

The seed writes `.warrant/evidence/seed.json` (lite test bed: `.warrant/lite/evidence/seed.json`, kept apart
so one test bed never shows the other's provenance): commit, on-main, PR, approvers,
signatures and the expected W level for each scenario. It holds no
credentials. TRACE and JUDGE can use it as ground truth in tests.

`make demo` makes its decisions with TRACE and JUDGE (`pipeline/testbed.mjs`,
also `npm run pipeline`): it rebuilds each scenario's git history the way the
seed does, traces every update's code and evidence, and has JUDGE (OPA) decide.
The pipeline checks each verdict and level against the table above. With
`--gitea-evidence` (Docker test bed) TRACE reads Gitea's PRs and reviews
instead of a local PR record. `@acme/release-tool`'s broker credential grant is
an organisation decision, not something TRACE can see, so it stays a fixture.
`testbed/fixtures/decisions/*.json` are hand-written stand-ins for JUDGE output
(`--fixtures`); `--decisions <dir>` uses JUDGE output from elsewhere.

## Lite test bed (no Docker)

`npm run demo:lite` (or `node testbed/lite/stack.js` on its own) runs a small
npm registry, the test server, the broker and the tripwire gateway as plain
Node in one process, on the same 127.0.0.1 ports. State goes to `.warrant/lite/`.
It is a fallback for machines where Docker is not available. What it lacks:

- no git forge: TRACE reads local git repositories built like the seed's, and the reviewed W3 merge is described by a PR record (`.warrant/pipeline/prs.json`) instead of the forge's API
- no cosign: the demo tarballs are signed with a local Ed25519 key, and the output says so
- the registry implements only what the demo needs (packuments, tarballs, login, whoami, search, publish)

Stop the Docker test bed first (`npm run testbed:down`): both use the same ports.

## Safety rules for the replay packages

- Payloads refuse to run unless `WARRANT_TESTBED=1`, and talk only to localhost.
- They read, write and send harmless content: agent and editor config that only runs `echo`, and token values that are decoys on WARRANT machines.
- The versions the worm publishes contain a marker README and no code, so nothing it publishes can spread.
- Nothing is published to the public npm registry. Verdaccio has no uplink.
