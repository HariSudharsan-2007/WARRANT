# Thin wrappers over the npm scripts (Windows without make: use `npm run <target>`).
.PHONY: demo demo-quick demo-lite preflight results test testbed-up testbed-seed testbed-down testbed-reset replays bench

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
	npm run test:t3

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
