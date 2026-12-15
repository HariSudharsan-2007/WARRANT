#!/usr/bin/env node
// Runs the OPA binary with the given args. Looks in OPA_BIN, then ./bin, then PATH.
import { spawnSync } from "node:child_process";
import { findOpa } from "../judge/cli/opa.js";
const r = spawnSync(findOpa(), process.argv.slice(2), { stdio: "inherit" });
process.exit(r.status ?? 1);
