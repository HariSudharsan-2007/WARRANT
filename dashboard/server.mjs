#!/usr/bin/env node
// WARRANT dashboard: a local web page over the same tools the command line uses.
//   npm run dashboard            then open http://localhost:7800
// Listens on 127.0.0.1 only. It runs check-update and the test bed pipeline as child
// processes and reads the files they and the ledger write; it changes nothing else.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'dashboard', 'public');
const require = createRequire(import.meta.url);
const ledger = require('../ledger/ledger.js');

const home = () => process.env.WARRANT_HOME || path.join(ROOT, '.warrant');
const readJson = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

// npm package names, versions, and "none" for a new dependency: nothing else reaches a command line
const NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;

// ---- child processes (one at a time: they share the test bed and the output folders) ----
let busy = null;
// onStage: called with each stage line the child writes to stderr (check-update --progress)
function run(label, args, timeoutMs, onStage) {
  if (busy) { const e = new Error(`busy: ${busy}`); e.status = 409; throw e; }
  busy = label;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, env: process.env, windowsHide: true });
    let out = '', err = '';
    child.stdout.on('data', (c) => { out += c; });
    let partial = '';
    child.stderr.on('data', (c) => {
      const lines = (partial + c).split('\n');
      partial = lines.pop();
      for (const l of lines) {
        if (l.startsWith('WARRANT-STAGE ')) { if (onStage) { try { onStage(JSON.parse(l.slice(14))); } catch { /* not a stage */ } } } else err += `${l}\n`;
      }
    });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('close', (code) => { clearTimeout(timer); busy = null; resolve({ code, out, err: err + partial }); });
    child.on('error', (e) => { clearTimeout(timer); busy = null; resolve({ code: 1, out, err: e.message }); });
  });
}

// ---- live map: check steps seen by this server, kept in memory (the ledger holds everything else) ----
const STEPS = [];
let stepSeq = 0;
function remember(item) {
  STEPS.push({ seq: ++stepSeq, at: new Date().toISOString(), ...item });
  if (STEPS.length > 200) STEPS.shift();
}
export function live(ledgerAfter, stepAfter) {
  const file = FILE_LEDGER();
  let entries = [];
  if (fs.existsSync(file)) entries = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const out = { ledger: entries.length ? entries[entries.length - 1].seq : 0, step: stepSeq, entries: [], steps: [] };
  if (ledgerAfter < 0 || ledgerAfter > out.ledger) {
    // first look (or the ledger was reset): totals only, nothing to play
    out.totals = {};
    for (const e of entries) out.totals[e.type] = (out.totals[e.type] || 0) + 1;
    out.held = entries.filter((e) => e.type === 'judge.decision' && e.verdict !== 'allow').length;
    out.allowed = entries.filter((e) => e.type === 'judge.decision' && e.verdict === 'allow').length;
    out.count = entries.length;
    out.ok = ledger.verify(file).ok;
  } else out.entries = entries.filter((e) => e.seq > ledgerAfter).slice(-300);
  if (stepAfter >= 0) out.steps = STEPS.filter((x) => x.seq > stepAfter);
  return out;
}

async function checkUpdate(body, onStage) {
  const pkg = String(body.package || '').trim(), from = String(body.from || '').trim(), to = String(body.to || '').trim();
  if (!NAME.test(pkg) || pkg.length > 214) return [400, { error: 'Enter an npm package name, such as @wt/keyv or dotenv.' }];
  if (!(from === 'none' || VERSION.test(from)) || !VERSION.test(to)) return [400, { error: 'Enter both versions, such as 5.6.0 and 6.0.0 (from can be "none" for a new dependency).' }];
  const args = [path.join(ROOT, 'pipeline', 'check-update.mjs'), pkg, from, to, '--json', '--progress'];
  if (body.approveOld) args.push('--approve-old');
  if (['testbed', 'npm'].includes(body.registry)) args.push('--registry', body.registry);
  remember({ id: 'update', state: 'start', package: pkg, from, to });
  const r = await run(`checking ${pkg} ${from} -> ${to}`, args, 10 * 60 * 1000, (stage) => { remember({ ...stage, package: pkg, to }); if (onStage) onStage(stage); });
  if (r.code !== 0 && r.code !== 2) remember({ id: 'update', state: 'fail', package: pkg, to });
  if (r.code !== 0 && r.code !== 2) return [422, { error: (r.err || r.out).trim().split('\n').slice(-3).join('\n') || 'check-update failed' }];
  let result;
  try { result = JSON.parse(r.out); } catch { return [500, { error: 'check-update gave no result' }]; }
  // paths relative to the project: the page may be on a projector, and absolute paths show the user's home folder
  for (const k of ['trace_file', 'decision_file']) if (result[k]) result[k] = path.relative(ROOT, result[k]) || result[k];
  remember({ id: 'decision', state: 'done', package: pkg, to, verdict: result.decision.verdict, pin: result.decision.pin });
  return [200, result];
}

// ---- test bed: the pipeline's last run ----
const KIND_ORDER = ['install.hook', 'fs.read.secret', 'config.write', 'proc.spawn', 'code.load', 'net.connect'];
export function testbed() {
  const dir = path.join(home(), 'pipeline');
  const summary = readJson(path.join(dir, 'summary.json'));
  if (!summary) return { ran: false };
  const rows = [];
  for (const f of fs.existsSync(path.join(dir, 'traces')) ? fs.readdirSync(path.join(dir, 'traces')).filter((x) => x.endsWith('.json')) : []) {
    const trace = readJson(path.join(dir, 'traces', f));
    const decision = readJson(path.join(dir, 'decisions', f));
    if (!trace || !decision) continue;
    const key = `${trace.package}@${trace.to}`;
    const s = summary.scenarios.find((x) => x.key === key) || {};
    rows.push({
      key, package: trace.package, from: trace.from, to: trace.to, verdict: decision.verdict, pin: decision.pin, hold_until: decision.hold_until,
      expected: s.expected || null, ok: s.ok ?? null, decision,
      capabilities: trace.capabilities.filter((c) => c.new).sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)),
    });
  }
  const order = ['@w2/stats-client', '@w3/stats-client'];
  rows.sort((a, b) => ((order.indexOf(a.package) + 1 || 9) - (order.indexOf(b.package) + 1 || 9)) || a.key.localeCompare(b.key));
  return { ran: true, at: summary.at, evidence: summary.evidence, ok: summary.ok, rows };
}

// ---- activity: the hash-chained ledger ----
const FILE_LEDGER = () => process.env.WARRANT_LEDGER || path.join(home(), 'ledger.jsonl');
export function activity(limit) {
  const file = FILE_LEDGER();
  const v = ledger.verify(file);
  let entries = [];
  if (fs.existsSync(file)) {
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
    entries = lines.slice(-limit).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse();
  }
  return { ok: v.ok, count: v.count ?? entries.length, head: v.head ? v.head.hash : null, error: v.ok ? null : `${v.error}${v.line ? ` (line ${v.line})` : ''}`, entries };
}

// ---- HTTP ----
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg' };
const DEMO_VIDEO = path.join(ROOT, 'demo', 'WARRANT-demo.mp4');
// the demo video, with byte ranges so the player can seek
function sendVideo(req, res) {
  if (!fs.existsSync(DEMO_VIDEO)) return send(res, 404, 'not found', 'text/plain');
  const size = fs.statSync(DEMO_VIDEO).size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  const head = { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', ...SECURITY };
  if (!m || (m[1] === '' && m[2] === '')) {
    res.writeHead(200, { ...head, 'content-length': size });
    return fs.createReadStream(DEMO_VIDEO).pipe(res);
  }
  let start = m[1] === '' ? size - Number(m[2]) : Number(m[1]);
  let end = m[1] === '' || m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start < 0) start = 0;
  if (start > end || start >= size) { res.writeHead(416, { ...head, 'content-range': `bytes */${size}` }); return res.end(); }
  res.writeHead(206, { ...head, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
  return fs.createReadStream(DEMO_VIDEO, { start, end }).pipe(res);
}
const SECURITY = {
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
};
function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, ...SECURITY });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req, max = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > max) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(Object.assign(new Error('bad JSON'), { status: 400 })); } });
    req.on('error', reject);
  });
}

export function createServer() {
  return http.createServer(async (req, res) => {
    try {
      // only this machine, by name: stops DNS rebinding from a web page
      const host = String(req.headers.host || '').replace(/:\d+$/, '');
      if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) return send(res, 403, { error: 'local use only' });
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'POST') {
        // a custom header forces a CORS preflight, which this server never answers: other sites cannot post here
        if (req.headers['x-warrant'] !== '1' || !String(req.headers['content-type'] || '').startsWith('application/json')) return send(res, 403, { error: 'forbidden' });
        const body = await readBody(req);
        if (url.pathname === '/api/check') { const [s, b] = await checkUpdate(body); return send(res, s, b); }
        if (url.pathname === '/api/check/live') {
          // the same check, streamed: one JSON line per stage as it happens, then {"status","body"} with the result
          if (busy) return send(res, 409, { error: `busy: ${busy}` });
          let started = false;
          const line = (o) => {
            if (!started) { res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', ...SECURITY }); started = true; }
            res.write(`${JSON.stringify(o)}\n`);
          };
          const [s, b] = await checkUpdate(body, (stage) => line({ stage }));
          if (!started && s !== 200) return send(res, s, b);
          line({ status: s, body: b });
          return res.end();
        }
        if (url.pathname === '/api/testbed/run') {
          const args = [path.join(ROOT, 'pipeline', 'testbed.mjs'), '--quiet', ...(body.gitea ? ['--gitea'] : [])];
          const r = await run('running TRACE -> JUDGE over the test bed', args, 10 * 60 * 1000);
          if (r.code !== 0 && !fs.existsSync(path.join(home(), 'pipeline', 'summary.json'))) return send(res, 422, { error: (r.err || r.out).trim().split('\n').slice(-3).join('\n') });
          const t = testbed();
          if (t.ran) for (const row of t.rows) remember({ id: 'decision', state: 'done', package: row.package, to: row.to, verdict: row.verdict, pin: row.pin, testbed: true });
          return send(res, 200, t);
        }
        return send(res, 404, { error: 'not found' });
      }
      if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' });
      if (url.pathname === '/api/testbed') return send(res, 200, testbed());
      if (url.pathname === '/api/activity') return send(res, 200, activity(Math.min(Number(url.searchParams.get('limit')) || 300, 2000)));
      if (url.pathname === '/api/status') return send(res, 200, { busy });
      if (url.pathname === '/api/live') {
        const n = (k) => { const raw = url.searchParams.get(k); const v = raw === null || raw === '' ? NaN : Number(raw); return Number.isInteger(v) ? v : -1; };
        return send(res, 200, live(n('ledger'), n('step')));
      }
      if (url.pathname === '/WARRANT-demo.mp4') return sendVideo(req, res);
      const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      if (!/^[a-z0-9-]+\.(html|js|css|svg|jpg)$/.test(file)) return send(res, 404, 'not found', 'text/plain');
      const full = path.join(PUBLIC, file);
      if (!fs.existsSync(full)) return send(res, 404, 'not found', 'text/plain');
      return send(res, 200, fs.readFileSync(full), TYPES[path.extname(file)]);
    } catch (e) {
      if (res.headersSent) return res.end(`${JSON.stringify({ status: e.status || 500, body: { error: e.status ? e.message : 'internal error' } })}\n`);
      return send(res, e.status || 500, { error: e.status ? e.message : 'internal error' });
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.WARRANT_DASHBOARD_PORT) || 7800;
  createServer().listen(port, '127.0.0.1', () => console.log(`WARRANT dashboard: http://localhost:${port}  (this machine only; Ctrl+C to stop)`))
    .on('error', (e) => { console.error(`dashboard: ${e.code === 'EADDRINUSE' ? `port ${port} is in use; set WARRANT_DASHBOARD_PORT` : e.message}`); process.exit(1); });
}
