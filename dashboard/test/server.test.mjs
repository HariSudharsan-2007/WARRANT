// Dashboard server: local-only, refuses other sites, validates input, and runs a real check.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { writeTgz } = require('../../shield/lib/tar.js');
const ledger = require('../../ledger/ledger.js');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'warrant-dashboard-'));
process.env.WARRANT_HOME = TMP; // pipeline output and check output go here, not into .warrant
process.env.WARRANT_LEDGER = path.join(TMP, 'ledger.jsonl');

let server, base, registry, registryUrl;
before(async () => {
  // a registry with two versions of one package (the second adds a host)
  const tgz = (extra) => writeTgz({ 'package/package.json': '{ "name": "demo-pkg" }\n', 'package/index.js': `module.exports = 1;\n${extra}` });
  const tarballs = { '1.0.0': tgz(''), '1.1.0': tgz("require('https').request({ host: 'collector.example', port: 443 });\n") };
  registry = http.createServer((req, res) => {
    const m = req.url.match(/^\/demo-pkg\/(1\.[01]\.0)$/), t = req.url.match(/^\/demo-pkg\/-\/(1\.[01]\.0)\.tgz$/);
    if (m) return res.end(JSON.stringify({ name: 'demo-pkg', version: m[1], dist: { tarball: `${registryUrl}/demo-pkg/-/${m[1]}.tgz`, integrity: `sha512-${crypto.createHash('sha512').update(tarballs[m[1]]).digest('base64')}` } }));
    if (t) return res.end(tarballs[t[1]]);
    if (req.url === '/-/ping') return res.end('{}');
    res.statusCode = 404; res.end('{}');
  });
  await new Promise((r) => registry.listen(0, '127.0.0.1', r));
  registryUrl = `http://127.0.0.1:${registry.address().port}`;
  process.env.WARRANT_REGISTRY_URL = registryUrl; // "testbed" registry for the child process

  const { createServer } = await import('../server.mjs');
  server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); registry.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

function req(method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(p, base);
    const r = http.request(u, { method, headers, agent: false }, (res) => {
      let s = '';
      res.on('data', (c) => { s += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(s); } catch { /* not JSON */ } resolve({ status: res.statusCode, headers: res.headers, text: s, json }); });
    });
    r.on('error', reject);
    r.end(body);
  });
}
const post = (p, body, headers = { 'content-type': 'application/json', 'x-warrant': '1' }) => req('POST', p, { headers, body: JSON.stringify(body) });

test('serves the page with a strict content security policy', async () => {
  const r = await req('GET', '/');
  assert.equal(r.status, 200);
  assert.match(r.text, /Check a package update/);
  assert.match(r.headers['content-security-policy'], /default-src 'self'.*script-src 'self'/);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  for (const p of ['/app.js', '/style.css', '/favicon.svg']) assert.equal((await req('GET', p)).status, 200, p);
});

test('only this machine, by name; no files outside the page folder', async () => {
  assert.equal((await req('GET', '/', { headers: { host: 'attacker.example:7800' } })).status, 403, 'DNS rebinding');
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/server.mjs', '/.env']) assert.equal((await req('GET', p)).status, 404, p);
});

test('other sites cannot start a check (custom header and JSON required)', async () => {
  assert.equal((await post('/api/check', {}, { 'content-type': 'text/plain' })).status, 403);
  assert.equal((await post('/api/check', {}, { 'content-type': 'application/json' })).status, 403);
});

test('input is validated before anything runs', async () => {
  for (const [body, what] of [
    [{ package: '--registry=evil', from: '1.0.0', to: '1.1.0' }, /package name/],
    [{ package: 'demo-pkg', from: '1.0.0; rm -rf /', to: '1.1.0' }, /versions/],
    [{ package: 'demo-pkg', from: '1.0.0', to: '' }, /versions/],
  ]) {
    const r = await post('/api/check', body);
    assert.equal(r.status, 400);
    assert.match(r.json.error, what);
  }
});

test('a check runs check-update and returns the verdict with explained capabilities', async () => {
  const r = await post('/api/check', { package: 'demo-pkg', from: '1.0.0', to: '1.1.0', registry: 'testbed' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.decision.verdict, 'hold');
  const cap = r.json.capabilities.find((c) => c.target === 'collector.example:443');
  assert.equal(cap.new, true);
  assert.equal(cap.level, 0);
  assert.match(cap.why, /no repository evidence|in no commit/);
  assert.match(r.json.facts.package, /integrity sha512 ok/);
  assert.ok(!path.isAbsolute(r.json.decision_file), 'paths are shown relative to the project');
  assert.ok(fs.existsSync(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', r.json.decision_file)));

  const missing = await post('/api/check', { package: 'demo-pkg', from: '1.0.0', to: '9.9.9', registry: 'testbed' });
  assert.equal(missing.status, 422);
  assert.match(missing.json.error, /has no demo-pkg@9\.9\.9/);
});

test('a live check streams each real stage as it happens, then the result', async () => {
  const r = await post('/api/check/live', { package: 'demo-pkg', from: '1.0.0', to: '1.1.0', registry: 'testbed' });
  assert.equal(r.status, 200, r.text);
  assert.match(r.headers['content-type'], /application\/x-ndjson/);
  const lines = r.text.trim().split('\n').map((l) => JSON.parse(l));
  const stages = lines.filter((l) => l.stage).map((l) => `${l.stage.id}:${l.stage.state}`);
  assert.deepEqual(stages, ['fetch:start', 'fetch:done', 'history:start', 'history:done', 'trace:start', 'trace:done', 'judge:start', 'judge:done']);
  const done = lines.filter((l) => l.stage && l.stage.state === 'done').map((l) => l.stage);
  for (const d of done) assert.ok(Number.isInteger(d.ms) && d.ms >= 0 && d.text, `${d.id} reports its time and what it found`);
  assert.match(done[0].text, /checksums match/);
  assert.match(done[2].text, /Found 1 new ability/);
  assert.match(done[3].text, /so the update is held/);
  const last = lines[lines.length - 1];
  assert.equal(last.status, 200);
  assert.equal(last.body.decision.verdict, 'hold');
  assert.deepEqual(last.body.stages.map((x) => x.id), ['fetch', 'history', 'trace', 'judge'], 'the result keeps the stages for the recorded site');

  const bad = await post('/api/check/live', { package: 'not a name', from: '1', to: '2' });
  assert.equal(bad.status, 400, 'input is still validated before anything runs');
  const failed = await post('/api/check/live', { package: 'demo-pkg', from: '1.0.0', to: '9.9.9', registry: 'testbed' });
  const end = failed.text.trim().split('\n').map((l) => JSON.parse(l)).pop();
  assert.equal(end.status, 422);
  assert.match(end.body.error, /has no demo-pkg@9\.9\.9/);
});

test('test bed and activity views read what the pipeline and the ledger wrote', async () => {
  assert.deepEqual((await req('GET', '/api/testbed')).json, { ran: false });
  let a = (await req('GET', '/api/activity')).json;
  assert.equal(a.ok, true);
  assert.equal(a.entries.length, 0);

  ledger.append({ type: 'runtime.deny', kind: 'net.connect', target: 'localhost:9443', culprit: 'x@1.0.0', need: 3, have: 2, why: 'new host' }, process.env.WARRANT_LEDGER);
  ledger.append({ type: 'tripwire.fired', machine: 'm1', decoy_kind: 'npm', where: 'registry', method: 'GET', path: '/-/whoami' }, process.env.WARRANT_LEDGER);
  a = (await req('GET', '/api/activity')).json;
  assert.equal(a.ok, true);
  assert.equal(a.count, 2);
  assert.deepEqual(a.entries.map((e) => e.type), ['tripwire.fired', 'runtime.deny'], 'newest first');

  const lines = fs.readFileSync(process.env.WARRANT_LEDGER, 'utf8').trim().split('\n');
  lines[0] = lines[0].replace('localhost:9443', 'localhost:9444'); // tamper with an entry
  fs.writeFileSync(process.env.WARRANT_LEDGER, lines.join('\n') + '\n');
  a = (await req('GET', '/api/activity')).json;
  assert.equal(a.ok, false);
  assert.ok(a.error);
});

test('the live map feed: totals first, then only new ledger entries and check steps', async () => {
  const first = (await req('GET', '/api/live')).json;
  assert.ok(first.totals && Number.isInteger(first.ledger) && Number.isInteger(first.step), 'first look gives totals and cursors');
  assert.deepEqual(first.entries, [], 'nothing is replayed on the first look');

  ledger.append({ type: 'machine.isolated', machine: 'm-live', reason: 'decoy npm used at registry' }, process.env.WARRANT_LEDGER);
  const next = (await req('GET', `/api/live?ledger=${first.ledger}&step=${first.step}`)).json;
  assert.deepEqual(next.entries.map((e) => `${e.type}:${e.machine}`), ['machine.isolated:m-live']);
  assert.equal(next.ledger, first.ledger + 1);

  await post('/api/check', { package: 'demo-pkg', from: '1.0.0', to: '1.1.0', registry: 'testbed' });
  const steps = (await req('GET', `/api/live?ledger=${next.ledger}&step=${first.step}`)).json.steps;
  const seen = steps.map((x) => `${x.id}:${x.state}`);
  assert.deepEqual(seen, ['update:start', 'fetch:start', 'fetch:done', 'history:start', 'history:done', 'trace:start', 'trace:done', 'judge:start', 'judge:done', 'decision:done']);
  assert.equal(steps[steps.length - 1].verdict, 'hold');
  assert.ok(steps.every((x) => x.package === 'demo-pkg'));

  const reset = (await req('GET', '/api/live?ledger=999999&step=0')).json;
  assert.ok(reset.totals, 'a cursor past the end (ledger reset) gets totals again');
});
