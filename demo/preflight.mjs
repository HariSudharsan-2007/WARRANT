#!/usr/bin/env node
// Preflight check for the demo laptop. Read-only: it changes nothing, it only
// reports whether `make demo` is likely to run. Written after a day where a
// full disk wedged Docker mid-run.
//
//   node demo/preflight.mjs          full check (Docker test bed)
//   node demo/preflight.mjs --lite   skip the Docker checks (lite test bed)
//
// Exit code: 0 if nothing is a hard FAIL, 1 otherwise. WARN never fails.

import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LITE = process.argv.includes('--lite') || process.env.WARRANT_LITE === '1';
const PORTS = [4873, 3000, 7700, 7701, 8080, 8443, 9443];
const c = { r: '\x1b[31m', y: '\x1b[33m', g: '\x1b[32m', d: '\x1b[2m', b: '\x1b[1m', x: '\x1b[0m' };
const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (k, s) => (tty ? c[k] + s + c.x : s);

const rows = [];
const add = (level, name, detail) => { rows.push({ level, name, detail }); };
const PASS = (n, d) => add('PASS', n, d);
const WARN = (n, d) => add('WARN', n, d);
const FAIL = (n, d) => add('FAIL', n, d);

function freeGB(p) {
  try { const s = fs.statfsSync(p); return (s.bavail * s.bsize) / 1e9; } catch { return null; }
}

function docker(args, timeout = 20000) {
  const r = spawnSync('docker', args, { encoding: 'utf8', timeout, windowsHide: true });
  return { ok: !r.error && r.status === 0, out: (r.stdout || '').trim(), err: (r.error && r.error.message) || (r.stderr || '').trim(), timedOut: !!(r.error && r.error.code === 'ETIMEDOUT') };
}

function portBusy(port) {
  return new Promise(resolve => {
    const s = net.createConnection({ host: '127.0.0.1', port });
    const done = v => { s.destroy(); resolve(v); };
    s.setTimeout(1500);
    s.on('connect', () => done(true));
    s.on('timeout', () => done(false));
    s.on('error', () => done(false));
  });
}

function composeImages() {
  const out = [];
  try {
    const yml = fs.readFileSync(path.join(ROOT, 'testbed', 'docker-compose.yml'), 'utf8');
    out.push(...[...yml.matchAll(/^\s*image:\s*(\S+)/gm)].map(m => m[1]));
  } catch { return []; }
  // cosign is pulled by the seed via `docker run`, not compose, but the demo
  // needs it to sign the two headline tarballs
  try {
    const seed = fs.readFileSync(path.join(ROOT, 'testbed', 'seed', 'seed.mjs'), 'utf8');
    const m = /COSIGN_IMAGE\s*=\s*process\.env\.COSIGN_IMAGE\s*\|\|\s*'([^']+)'/.exec(seed);
    if (m) out.push(m[1]);
  } catch {}
  return [...new Set(out)];
}

async function main() {
  // Node
  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 22) PASS('Node', `v${process.versions.node}`);
  else FAIL('Node', `v${process.versions.node}; the project needs Node 22+`);

  // Disk: the repo drive, and on Windows the drive holding Docker's data disk
  const repoFree = freeGB(ROOT);
  const dockerDataDir = process.platform === 'win32' ? (process.env.LOCALAPPDATA || os.homedir()) : (process.env.HOME || ROOT);
  const dockerFree = freeGB(dockerDataDir);
  const lowest = Math.min(...[repoFree, dockerFree].filter(v => v !== null));
  const diskWhere = process.platform === 'win32' ? `repo drive ${repoFree && repoFree.toFixed(1)} GB, Docker-data drive ${dockerFree && dockerFree.toFixed(1)} GB` : `${lowest.toFixed(1)} GB free`;
  if (!isFinite(lowest)) WARN('Disk', 'could not read free space');
  else if (lowest < 2) FAIL('Disk', `${diskWhere}; under 2 GB free can corrupt a run (Docker's disk grows during the demo)`);
  else if (lowest < (LITE ? 1 : 5)) WARN('Disk', `${diskWhere}; the Docker demo pulls ~400 MB and grows its disk — keep headroom`);
  else PASS('Disk', diskWhere);

  // Ports
  const busy = [];
  for (const p of (LITE ? PORTS.filter(x => ![3000].includes(x)) : PORTS)) if (await portBusy(p)) busy.push(p);
  if (!busy.length) PASS('Ports', `${PORTS.join(', ')} free`);
  else WARN('Ports', `in use: ${busy.join(', ')} — an old test bed may still be up (npm run testbed:down), or another app holds them`);

  if (!LITE) {
    const v = docker(['version', '--format', '{{.Server.Version}}']);
    if (v.ok) {
      PASS('Docker', `engine ${v.out} responding`);
      const imgs = composeImages();
      const missing = imgs.filter(i => !docker(['image', 'inspect', i], 8000).ok);
      if (!imgs.length) WARN('Images', 'could not read testbed/docker-compose.yml');
      else if (!missing.length) PASS('Images', `${imgs.length} present (offline-ready)`);
      else WARN('Images', `will pull on first run (needs network): ${missing.join(', ')} — or 'npm run testbed:load-images' from an offline copy`);
    } else if (v.timedOut) {
      FAIL('Docker', "engine not answering (command timed out). Quit Docker Desktop, run 'wsl --shutdown', start it again");
    } else {
      FAIL('Docker', `engine not reachable (${(v.err || '').split('\n')[0].slice(0, 120)}). Start Docker Desktop`);
    }
  } else {
    add('PASS', 'Docker', 'skipped (--lite: no Docker needed)');
  }

  // TRACE + JUDGE (step 1 of the demo)
  const { missing } = await import('../pipeline/testbed.mjs');
  const need = missing();
  if (!need.length) PASS('Setup', 'TRACE and JUDGE packages, OPA present');
  else FAIL('Setup', `missing ${need.join('; ')}. Run: make setup (or npm run setup)`);

  // Report
  console.log(paint('b', `\nWARRANT demo preflight${LITE ? ' (lite)' : ''}`));
  const mark = { PASS: paint('g', 'PASS'), WARN: paint('y', 'WARN'), FAIL: paint('r', 'FAIL') };
  for (const r of rows) console.log(`  ${mark[r.level]}  ${r.name.padEnd(7)} ${paint('d', r.detail)}`);
  const fails = rows.filter(r => r.level === 'FAIL').length;
  const warns = rows.filter(r => r.level === 'WARN').length;
  console.log(fails ? paint('r', `\n${fails} blocker(s) — fix before running the demo`) : warns ? paint('y', `\nready, with ${warns} warning(s) to glance at`) : paint('g', '\nall good — ready to demo'));
  process.exit(fails ? 1 : 0);
}

main().catch(e => { console.error('preflight error:', e.message); process.exit(1); });
