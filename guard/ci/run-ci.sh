#!/usr/bin/env bash
# CI gate.
#   1. warrant ci-gate: fail if the lockfile contains a held version (fail closed).
#   2. install dependencies with scripts off, no secrets passed in (env is cleared).
#   3. build and test in a container with --network none.
# usage: guard/ci/run-ci.sh <project-dir> [decisions-dir]
set -euo pipefail
PROJECT="$(cd "${1:?project dir}" && pwd)"
DECISIONS="${2:-out/decisions}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

node "$ROOT/judge/cli/warrant.js" ci-gate --lockfile "$PROJECT/package-lock.json" --decisions "$DECISIONS"

docker build -q -t warrant-ci "$ROOT/guard/ci" >/dev/null

# Phase 1: fetch dependencies. Scripts off, empty environment, no credentials mounted.
# (This container has normal network access so npm can reach the registry.)
docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp --env-file /dev/null -v "$PROJECT":/work warrant-ci npm ci --ignore-scripts

# Phase 2: build and test with no network at all.
docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp --env-file /dev/null -v "$PROJECT":/work warrant-ci npm test
