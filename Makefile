# Thin wrappers over the npm scripts (Windows without make: use `npm run <target>`).
.PHONY: setup demo demo-quick demo-lite preflight results test testbed-up testbed-seed testbed-down testbed-reset replays bench opa test-t1 test-t2 pipeline bench-trace check-example

preflight:       ## read-only check that the laptop can run the demo (Docker, disk, ports, images)
	node demo/preflight.mjs

demo:            ## bring up the test bed, seed it, run the whole demo with checks
	node demo/run-demo.mjs

demo-quick:      ## same, without the two replays
	node demo/run-demo.mjs --quick

demo-lite:       ## no Docker: plain Node test bed without a git forge (see testbed/README.md)
	node demo/run-demo.mjs --lite

results:         ## tests plus result files -> bench/RESULTS-teammate3.md
	node bench/results-t3.mjs --tests

test:            ## all tests: runtime gate, ledger, SHIELD; TRACE; JUDGE policy and Node tests; check-update (no Docker needed)
	npm test

pipeline:        ## TRACE -> JUDGE over the test bed scenarios, each checked against its expected verdict
	npm run pipeline

testbed-up:
	node testbed/seed/up.mjs

testbed-seed:
	node testbed/seed/seed.mjs

testbed-down:
	docker compose -f testbed/docker-compose.yml down

testbed-reset:   ## remove containers, volumes and .warrant/ (keys, ledger, results)
	node testbed/seed/reset.mjs

replays:
	node replays/indexed-btree/run.mjs
	node replays/worm/run.mjs

bench:
	node bench/gate-overhead.mjs

# ---- Teammate 1: JUDGE, gates, ledger, restore ----
opa:            ## download OPA into ./bin and check its published SHA-256 (Linux, macOS, Windows)
	node scripts/get-opa.mjs

setup: opa      ## OPA + npm packages for JUDGE and TRACE (install scripts off)
	npm ci --ignore-scripts
	cd trace && npm ci --ignore-scripts

test-t1:        ## Rego policy tests + JUDGE, gate, ledger and restore tests
	npm run test:t1

check-example:  ## headline demo: W2 held, W3 allowed; keyv held
	-node judge/cli/warrant.js check --trace examples/trace-w2.json --scope examples/approved-scope.yaml --out out/decisions/stats-client-1.3.0.json
	node judge/cli/warrant.js check --trace examples/trace-w3.json --scope examples/approved-scope.yaml
	-node judge/cli/warrant.js check --trace examples/trace-keyv.json --scope examples/approved-scope.yaml --out out/decisions/keyv-6.0.0.json

# ---- Teammate 2: TRACE ----
test-t2:        ## TRACE type check and tests
	npm run test:t2

bench-trace:    ## TRACE over 50 public npm packages (downloads tarballs, reads them, never installs or runs them)
	npm run bench:trace
