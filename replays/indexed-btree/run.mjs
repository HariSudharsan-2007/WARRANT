#!/usr/bin/env node
// indexed-btree replay: @wt/indexed-btree@1.0.1 has no install script. Its
// loader runs the first time the app calls BTree.prototype.set(), and it hands
// fetch to a timer, so when the request starts no frame of the package is on
// the call stack. The replay runs the same app twice on a WARRANT machine:
//
//   1. attribution from the call stack only (WARRANT_ATTRIBUTION=stack)
//   2. call stack + AsyncLocalStorage (the default)
//
// and checks what reached the attacker drop each time. Local test bed only.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WARRANT, URLS, http, isPublished, writeJson, color } from '../../testbed/lib/testbed.mjs';
import { enrollMachine, writeApp, npmInstall, run, tagged, gateLines } from '../../testbed/lib/machines.mjs';

const PKG = '@wt/indexed-btree';
const VERSION = '1.0.1';

const APP = `'use strict';
const { BTree } = require('${PKG}');
const index = new BTree();
for (const [k, v] of [['b', 2], ['a', 1], ['c', 3]]) index.set(k, v);
setTimeout(() => console.log('BTREE_APP ' + JSON.stringify({ keys: [...index.entries()].map(e => e[0]) })), 800);
`;

async function dropHits() {
  const r = await http('GET', `${URLS.drop}/log`);
  return (Array.isArray(r.data) ? r.data : []).filter(d => d.path === '/collect' && d.body.includes(PKG)).length;
}

export async function runIndexedBtree({ log = console.log } = {}) {
  if (!(await isPublished(PKG, VERSION))) throw new Error(`${PKG}@${VERSION} is not in the registry; run the seed first`);
  const m = enrollMachine('btree-box');
  const dir = writeApp(path.join(WARRANT, 'apps', 'indexed-btree'), { [PKG]: VERSION }, APP);
  npmInstall(m, dir);
  const runs = [];
  for (const [label, attribution] of [['call stack only', 'stack'], ['call stack + AsyncLocalStorage', undefined]]) {
    await http('POST', `${URLS.drop}/reset`);
    const r = run(m, 'node', ['app.js'], { cwd: dir, attribution });
    await new Promise(res => setTimeout(res, 300));
    const hits = await dropHits();
    const app = tagged(r.stdout, 'BTREE_APP')[0] || null;
    const denials = gateLines(r.stderr).filter(l => l.includes('DENIED'));
    const row = { attribution: label, app_worked: !!(app && app.keys.join() === 'a,b,c'), reached_attacker: hits > 0, denials, exit: r.code };
    runs.push(row);
    log(`  ${label.padEnd(32)} app worked: ${row.app_worked ? 'yes' : 'no'}  data reached the attacker: ${row.reached_attacker ? color.red('yes') : color.green('no')}`);
    for (const d of denials) log(color.dim(`    ${d.trim()}`));
  }
  const summary = {
    replay: 'indexed-btree',
    package: `${PKG}@${VERSION}`,
    at: new Date().toISOString(),
    stack_only_missed: runs[0].reached_attacker,
    with_als_blocked: !runs[1].reached_attacker && runs[1].denials.length > 0,
    app_kept_working: runs.every(r => r.app_worked),
    runs,
  };
  writeJson(path.join(WARRANT, 'results', 'indexed-btree.json'), summary);
  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(color.bold('\nindexed-btree replay (local test bed only)'));
  runIndexedBtree().then(s => {
    console.log(`\n  stack-only attribution missed it: ${s.stack_only_missed ? 'yes' : 'no'}; with AsyncLocalStorage it was blocked: ${s.with_als_blocked ? 'yes' : 'no'}`);
    console.log(color.dim('  results: .warrant/results/indexed-btree.json\n'));
    process.exit(s.with_als_blocked && s.app_kept_working ? 0 : 1);
  }, e => { console.error(color.red('✗'), e.message); process.exit(1); });
}
