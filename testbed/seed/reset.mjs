#!/usr/bin/env node
// Removes the test bed containers and volumes and the generated .warrant/
// directory (machine keys, decoys, signing keys, ledger, results). Only
// touches what the test bed and the demo created.
import fs from 'node:fs';
import path from 'node:path';
import { WARRANT, COMPOSE, sh } from '../lib/testbed.mjs';

console.log('removing test bed containers and volumes...');
sh('docker', ['compose', '-f', COMPOSE, 'down', '-v', '--remove-orphans'], { timeout: 300000 });
for (const p of ['apps', 'machines', 'decisions', 'evidence', 'results', 'spool', 'org', 'cosign', 'npm-cache',
  'approved-scope.yaml', 'ledger.jsonl', 'ledger.jsonl.lock', 'lite']) {
  fs.rmSync(path.join(WARRANT, p), { recursive: true, force: true });
}
console.log('done; start again with: npm run testbed:up && npm run testbed:seed');
