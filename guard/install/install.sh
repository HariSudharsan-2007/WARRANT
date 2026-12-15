#!/usr/bin/env bash
# Gated install: apply decisions, install with no scripts, then run only warranted install scripts.
# usage: guard/install/install.sh <project-dir> [decisions-dir]
set -euo pipefail
PROJECT="${1:?project dir}"
DECISIONS="${2:-out/decisions}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

node "$ROOT/judge/cli/warrant.js" install-gate --project "$PROJECT" --decisions "$DECISIONS"
cd "$PROJECT"
npm install --ignore-scripts
for pkg in $(node -e 'console.log(require("./.warrant/allowed-scripts.json").allowedScripts.join(" "))'); do
  echo "running warranted install scripts for $pkg"
  npm rebuild "$pkg" --ignore-scripts=false
done
