OPA_VERSION ?= v1.4.2
UNAME := $(shell uname -s | tr A-Z a-z)
ARCH := $(shell uname -m | sed -e s/x86_64/amd64/ -e s/aarch64/arm64/)

.PHONY: setup opa test check-example

setup: opa
	npm install

opa:
	@mkdir -p bin
	@test -x bin/opa || curl -sSL -o bin/opa https://github.com/open-policy-agent/opa/releases/download/$(OPA_VERSION)/opa_$(UNAME)_$(ARCH)_static
	@chmod +x bin/opa && bin/opa version | head -1

test:
	npm test

check-example:
	node judge/cli/warrant.js check --trace examples/trace-keyv.json --scope examples/approved-scope.yaml --out out/decisions/keyv-6.0.0.json || true
	node judge/cli/warrant.js check --trace examples/trace-w2.json --scope examples/approved-scope.yaml --out out/decision-w2.json || true
	node judge/cli/warrant.js check --trace examples/trace-w3.json --scope examples/approved-scope.yaml --out out/decision-w3.json
