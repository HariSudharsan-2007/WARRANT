#!/usr/bin/env node
// Runtime gate overhead. Runs the same workloads in child processes without
// and with the gate preloaded and reports the difference:
//   startup             node -e 0
//   fs reads            2000 readFileSync of a small non-secret file (package code)
//   http requests       300 GETs to a local server from package code (allowed by approved scope)
//   env reads           100000 process.env lookups (package code)
//   timers              20000 setTimeout(0) scheduled by package code
// Each workload runs 5 times; the median is reported. Results also go to
// .warrant/results/gate-overhead.json. No Docker needed.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGISTER = path.join(ROOT, 'guard', 'runtime', 'register.cjs').replace(/\\/g, '/');
const RUNS = Number(process.env.BENCH_RUNS || 5);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-bench-'));
const pkgDir = path.join(tmp, 'node_modules', '@b', 'work');
fs.mkdirSync(pkgDir, { recursive: true });
fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@b/work', version: '1.0.0', main: 'index.js' }));
fs.writeFileSync(path.join(tmp, 'data.txt'), 'x'.repeat(256));
fs.writeFileSync(path.join(pkgDir, 'index.js'), `
const fs = require('fs'), http = require('http');
const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
exports.fsReads = (file, n) => { for (let i = 0; i < n; i++) fs.readFileSync(file); };
exports.envReads = n => { let x = 0; for (let i = 0; i < n; i++) x += (process.env.PATH || '').length; return x; };
exports.timers = n => new Promise(r => { let left = n; for (let i = 0; i < n; i++) setTimeout(() => { if (--left === 0) r(); }, 0); });
exports.httpGets = async (port, n) => {
  for (let i = 0; i < n; i++) await new Promise((res, rej) => http.get({ host: 'localhost', port, path: '/', agent }, r => { r.resume(); r.on('end', res); }).on('error', rej));
};`);
fs.writeFileSync(path.join(tmp, 'work.js'), `
const w = require('@b/work');
const [kind, n, port] = process.argv.slice(2);
const t = process.hrtime.bigint();
Promise.resolve(kind === 'fs' ? w.fsReads(${JSON.stringify(path.join(tmp, 'data.txt'))}, +n)
  : kind === 'env' ? w.envReads(+n) : kind === 'timers' ? w.timers(+n) : w.httpGets(+port, +n))
  .then(() => { console.log('MS ' + Number(process.hrtime.bigint() - t) / 1e6); process.exit(0); });
`);
fs.writeFileSync(path.join(tmp, 'approved-scope.yaml'), 'packages:\n  "@b/work":\n    version: 1.0.0\n    hosts: [localhost]\n');
fs.writeFileSync(path.join(tmp, 'warrant.runtime.json'), JSON.stringify({ machine: 'bench', approved_scope: 'approved-scope.yaml', spool: 'spool', quiet: true }));

const server = http.createServer((q, s) => s.end('ok'));
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

function envFor(gated) {
  const e = { ...process.env, WARRANT_QUIET: '1' };
  for (const k of Object.keys(e)) if (/^WARRANT_(CONFIG|MODE|TAINT)$/.test(k) || k === 'NODE_OPTIONS' || k === 'INIT_CWD') delete e[k];
  if (gated) { e.NODE_OPTIONS = `--require "${REGISTER}"`; e.WARRANT_CONFIG = path.join(tmp, 'warrant.runtime.json'); }
  return e;
}
const median = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

function startup(gated) {
  const t = process.hrtime.bigint();
  const r = spawnSync(process.execPath, ['-e', '0'], { env: envFor(gated), cwd: tmp });
  if (r.status !== 0) throw new Error(String(r.stderr));
  return Number(process.hrtime.bigint() - t) / 1e6;
}
function workload(kind, n, gated) {
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ['work.js', kind, String(n), String(port)], { env: envFor(gated), cwd: tmp });
    let out = '', err = '';
    c.stdout.on('data', d => (out += d));
    c.stderr.on('data', d => (err += d));
    c.on('exit', code => {
      const m = /MS ([\d.]+)/.exec(out);
      if (code !== 0 || !m) return reject(new Error(`${kind} gated=${gated} exit ${code}: ${err.slice(0, 400)}`));
      resolve(Number(m[1]));
    });
  });
}

const rows = [];
async function measure(label, n, fn) {
  const off = [], on = [];
  for (let i = 0; i < RUNS; i++) { off.push(await fn(false)); on.push(await fn(true)); }
  const a = median(off), b = median(on);
  const row = { workload: label, ops: n, without_ms: +a.toFixed(1), with_ms: +b.toFixed(1), overhead_ms: +(b - a).toFixed(1), per_op_us: n > 1 ? +(((b - a) * 1000) / n).toFixed(2) : null };
  rows.push(row);
  console.log(`${label.padEnd(30)} ${String(row.without_ms).padStart(9)} ${String(row.with_ms).padStart(9)} ${String(row.overhead_ms).padStart(9)} ${row.per_op_us === null ? '' : String(row.per_op_us).padStart(9)}`);
}

console.log(`Node ${process.version}, ${os.platform()} ${os.arch()}, ${os.cpus()[0].model}, median of ${RUNS} runs\n`);
console.log(`${'workload'.padEnd(30)} ${'without'.padStart(9)} ${'with'.padStart(9)} ${'overhead'.padStart(9)} ${'µs/op'.padStart(9)}`);
await measure('startup (node -e 0)', 1, g => startup(g));
await measure('fs reads (2000)', 2000, g => workload('fs', 2000, g));
await measure('http GETs (300, keep-alive)', 300, g => workload('http', 300, g));
await measure('env reads (100000)', 100000, g => workload('env', 100000, g));
await measure('timers (20000)', 20000, g => workload('timers', 20000, g));
server.close();
fs.rmSync(tmp, { recursive: true, force: true });

const out = path.join(ROOT, '.warrant', 'results', 'gate-overhead.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), node: process.version, platform: `${os.platform()} ${os.arch()}`, cpu: os.cpus()[0].model, runs: RUNS, rows }, null, 2) + '\n');
console.log(`\nresults: ${path.relative(ROOT, out)}`);
