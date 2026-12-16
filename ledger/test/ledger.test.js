'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ledger = require('../ledger');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wt-ledger-'));

test('append builds a verifiable chain', () => {
  const d = tmp();
  const file = path.join(d, 'ledger.jsonl');
  for (let i = 0; i < 5; i++) ledger.append({ type: 'decision', package: 'p', n: i }, { file });
  const v = ledger.verify(file);
  assert.equal(v.ok, true);
  assert.equal(v.count, 5);
  const rows = ledger.read(file);
  assert.equal(rows[0].prev_hash, ledger.GENESIS);
  assert.equal(rows[1].prev_hash, rows[0].hash);
});

test('editing, deleting or reordering a line is detected', () => {
  const d = tmp();
  const file = path.join(d, 'ledger.jsonl');
  for (let i = 0; i < 4; i++) ledger.append({ type: 'runtime.deny', n: i }, { file });
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');

  const edited = [...lines];
  edited[1] = edited[1].replace('"n":1', '"n":9');
  fs.writeFileSync(file, edited.join('\n') + '\n');
  assert.equal(ledger.verify(file).ok, false);

  fs.writeFileSync(file, [lines[0], lines[2], lines[3]].join('\n') + '\n');
  assert.equal(ledger.verify(file).ok, false);

  fs.writeFileSync(file, [lines[1], lines[0], lines[2], lines[3]].join('\n') + '\n');
  assert.equal(ledger.verify(file).ok, false);

  fs.writeFileSync(file, lines.join('\n') + '\n');
  assert.equal(ledger.verify(file).ok, true);
});

test('a recomputed chain is caught by an external checkpoint', () => {
  const d = tmp();
  const file = path.join(d, 'ledger.jsonl');
  for (let i = 0; i < 3; i++) ledger.append({ type: 'decision', n: i }, { file });
  const checkpoint = ledger.verify(file).head;
  // attacker rewrites history and recomputes every hash
  const rows = ledger.read(file);
  fs.writeFileSync(file, '');
  for (const r of rows) ledger.append({ type: r.type, n: r.n === 1 ? 99 : r.n, at: r.at }, { file });
  assert.equal(ledger.verify(file).ok, true, 'chain alone looks fine');
  const v = ledger.verify(file, checkpoint);
  assert.equal(v.ok, false);
});

test('spooled events are ingested once, in order', () => {
  const d = tmp();
  const spool = path.join(d, 'spool');
  const file = path.join(d, 'ledger.jsonl');
  ledger.spool({ type: 'runtime.deny', n: 1 }, { dir: spool });
  ledger.spool({ type: 'runtime.deny', n: 2 }, { dir: spool });
  assert.equal(ledger.ingest({ spool, file }), 2);
  assert.equal(ledger.ingest({ spool, file }), 0);
  ledger.spool({ type: 'runtime.deny', n: 3 }, { dir: spool });
  assert.equal(ledger.ingest({ spool, file }), 1);
  const rows = ledger.read(file);
  assert.deepEqual(rows.map(r => r.n), [1, 2, 3]);
  assert.equal(ledger.verify(file).ok, true);
});

test('concurrent appenders keep the chain intact', async () => {
  const d = tmp();
  const file = path.join(d, 'ledger.jsonl');
  const { spawn } = require('child_process');
  const script = `const l = require(${JSON.stringify(path.resolve(__dirname, '..', 'ledger.js'))}); for (let i = 0; i < 40; i++) l.append({ type: 'x', w: process.argv[1], i }, { file: ${JSON.stringify(file)} });`;
  const codes = await Promise.all([0, 1, 2, 3].map(w => new Promise(res => {
    const c = spawn(process.execPath, ['-e', script, String(w)]);
    let err = '';
    c.stderr.on('data', x => (err += x));
    c.on('exit', code => res({ code, err }));
  })));
  for (const c of codes) assert.equal(c.code, 0, c.err);
  const v = ledger.verify(file);
  assert.equal(v.ok, true, v.error);
  assert.equal(v.count, 160);
});

test('concurrent ingesters on one spool append each event once', async () => {
  const d = tmp();
  const file = path.join(d, 'ledger.jsonl');
  const spoolDir = path.join(d, 'spool');
  const { spawn } = require('child_process');
  const lib = JSON.stringify(path.resolve(__dirname, '..', 'ledger.js'));
  // one writer spools 300 events while three ingesters race on the same spool
  const writer = `const l = require(${lib}); for (let i = 0; i < 300; i++) { l.spool({ type: 'x', i }, { dir: ${JSON.stringify(spoolDir)} }); if (i % 50 === 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); }`;
  const ingester = `const l = require(${lib}); for (let k = 0; k < 60; k++) { l.ingest({ spool: ${JSON.stringify(spoolDir)}, file: ${JSON.stringify(file)} }); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2); }`;
  const run = code => new Promise(res => {
    const c = spawn(process.execPath, ['-e', code]);
    let err = '';
    c.stderr.on('data', x => (err += x));
    c.on('exit', status => res({ status, err }));
  });
  const results = await Promise.all([run(writer), run(ingester), run(ingester), run(ingester)]);
  for (const r of results) assert.equal(r.status, 0, r.err);
  ledger.ingest({ spool: spoolDir, file }); // pick up anything spooled after the last pass
  const v = ledger.verify(file);
  assert.equal(v.ok, true, v.error);
  const seen = ledger.read(file).map(e => e.i);
  assert.equal(seen.length, 300, `expected 300 entries, got ${seen.length}`);
  assert.equal(new Set(seen).size, 300);
});
