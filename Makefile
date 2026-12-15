# Thin wrappers over the npm scripts (Windows without make: use `npm run <target>`).
.PHONY: demo demo-quick demo-lite preflight results test testbed-up testbed-seed testbed-down testbed-reset replays bench opa test-t1 check-example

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

test:            ## runtime gate, ledger and SHIELD tests (no Docker needed)
	npm test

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
OPA_VERSION ?= v1.4.2
UNAME := $(shell uname -s | tr A-Z a-z)
ARCH := $(shell uname -m | sed -e s/x86_64/amd64/ -e s/aarch64/arm64/)

opa:            ## download the OPA policy engine into ./bin (Linux/macOS)
	@mkdir -p bin
	@test -x bin/opa || curl -sSL -o bin/opa https://github.com/open-policy-agent/opa/releases/download/$(OPA_VERSION)/opa_$(UNAME)_$(ARCH)_static
	@chmod +x bin/opa && bin/opa version | head -1

test-t1:        ## Rego policy tests + JUDGE, gate, ledger and restore tests
	npm run test:t1

check-example:  ## headline demo: W2 held, W3 allowed; keyv held
	-node judge/cli/warrant.js check --trace examples/trace-w2.json --scope examples/approved-scope.yaml --out out/decisions/stats-client-1.3.0.json
	node judge/cli/warrant.js check --trace examples/trace-w3.json --scope examples/approved-scope.yaml
	-node judge/cli/warrant.js check --trace examples/trace-keyv.json --scope examples/approved-scope.yaml --out out/decisions/keyv-6.0.0.json
