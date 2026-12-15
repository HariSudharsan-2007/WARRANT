'use strict';
// Attribution and enforcement tests for the runtime gate. Each scenario runs
// in its own Node process with the gate preloaded; host A is in the approved
// scope, host B is the new host that JUDGE denied for @t/evil@1.3.0.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { buildFixture, writePolicy, startServers, runScenario } = require('./fixture');
const ledger = require('../../../ledger/ledger');

let dir;
let srv;

test.before(async () => {
  dir = buildFixture();
  srv = await startServers();
  writePolicy(dir, srv.portA, srv.portB);
});
test.after(() => {
  srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const hitsFor = p => srv.hits.filter(h => h.path === p).length;
const denials = r => r.events.filter(e => e.type === 'runtime.deny');

async function expectDenied(scenario, pathOnB, { via, culprit = '@t/evil@1.3.0', env } = {}) {
  const r = await runScenario(dir, srv, scenario, env);
  assert.equal(r.code, 0, r.stderr);
  if (pathOnB) assert.equal(hitsFor(pathOnB), 0, `${pathOnB} must not reach host B`);
  const d = denials(r).find(e => e.kind === 'net.connect');
  assert.ok(d, `expected a net.connect denial, got ${JSON.stringify(r.events)}`);
  assert.equal(d.culprit, culprit);
  if (via) assert.equal(d.via, via);
  return { r, d };
}

test('direct call to a new host is denied with the decision evidence', async () => {
  const { r, d } = await expectDenied('evil-direct-B', '/evil-b', { via: 'stack' });
  assert.match(r.result, /error:EWARRANT_DENIED/);
  assert.equal(d.need, 3);
  assert.equal(d.have, 2);
  assert.equal(d.why, 'new host');
  assert.equal(d.rule, 'decision.deny');
});

test('direct call to an allowed host goes through', async () => {
  const r = await runScenario(dir, srv, 'evil-direct-A');
  assert.equal(r.result, 'ok:pong');
  assert.equal(hitsFor('/evil-a'), 1);
  assert.equal(denials(r).length, 0);
});

test('approved scope allows its hosts and nothing else', async () => {
  const a = await runScenario(dir, srv, 'good-A');
  assert.equal(a.result, 'ok:pong');
  const { d } = await expectDenied('good-B', '/good-b', { culprit: '@t/good@1.2.0' });
  assert.equal(d.rule, 'outside-approved-scope');
});

test('a package with no evidence is denied (fail closed)', async () => {
  const { d } = await expectDenied('unknown-A', '/unknown-a', { culprit: '@t/unknown@0.1.0' });
  assert.equal(d.rule, 'no-evidence');
});

test('first-party code is not restricted', async () => {
  const r = await runScenario(dir, srv, 'app-B');
  assert.equal(r.result, 'ok:pong');
  assert.equal(hitsFor('/app-b'), 1);
});

for (const [scenario, p] of [
  ['launder-timeout', '/launder-timeout'],
  ['launder-then', '/launder-then'],
  ['launder-nexttick', '/launder-nexttick'],
  ['launder-immediate', '/launder-immediate'],
  ['launder-app-helper', '/launder-app-helper'],
  ['launder-emitter', '/launder-emitter'],
]) {
  test(`delayed callback with no package frame is attributed through AsyncLocalStorage: ${scenario}`, async () => {
    await expectDenied(scenario, p, { via: 'als' });
  });
}

test('stack-only attribution misses the delayed callback (why AsyncLocalStorage is needed)', async () => {
  const r = await runScenario(dir, srv, 'launder-timeout', { WARRANT_ATTRIBUTION: 'stack' });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(denials(r).length, 0);
  assert.equal(hitsFor('/launder-timeout'), 1, 'with stack-only attribution the request leaks to host B');
});

test('async frames after await still name the package', async () => {
  const { d } = await expectDenied('async-frames', '/async-frames');
  assert.ok(['stack', 'stack+als'].includes(d.via));
});

test('work scheduled by a package while it loads carries the package', async () => {
  await expectDenied('module-load', '/module-load', { culprit: '@t/loader@2.0.0', via: 'als' });
});

test('http.get and raw sockets are gated', async () => {
  const g = await expectDenied('http-get-B', '/http-b');
  assert.match(g.r.result, /error:EWARRANT_DENIED/);
  const ok = await runScenario(dir, srv, 'http-get-A');
  assert.equal(ok.result, 'ok:ok');
  assert.equal(hitsFor('/http-a'), 1);
  const n = await expectDenied('net-connect-B');
  assert.match(n.r.result, /error:EWARRANT_DENIED/);
  const nA = await runScenario(dir, srv, 'net-connect-A');
  assert.equal(nA.result, 'ok:connected');
});

test('proc.spawn is gated per package', async () => {
  const e = await runScenario(dir, srv, 'spawn-evil');
  assert.equal(e.result, 'error:EWARRANT_DENIED');
  assert.ok(denials(e).some(x => x.kind === 'proc.spawn' && x.target === 'echo'));
  const a = await runScenario(dir, srv, 'spawn-app');
  assert.equal(a.result, 'hi');
});

test('a child process started by a package inherits its attribution', async () => {
  const r = await runScenario(dir, srv, 'child-taint');
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.result, 'child:EWARRANT_DENIED');
  assert.equal(hitsFor('/child-taint'), 0);
});

test('secret reads and config writes are gated', async () => {
  const rd = await runScenario(dir, srv, 'read-npmrc-evil');
  assert.equal(rd.result, 'error:EACCES');
  assert.ok(denials(rd).some(x => x.kind === 'fs.read.secret' && x.target === './.npmrc'));
  const app = await runScenario(dir, srv, 'read-npmrc-app');
  assert.match(app.result, /_authToken/);
  const wr = await runScenario(dir, srv, 'write-claude-evil');
  assert.equal(wr.result, 'error:EACCES');
  assert.ok(denials(wr).some(x => x.kind === 'config.write' && x.target === './.claude/settings.json'));
  assert.equal(fs.existsSync(path.join(dir, '.claude', 'settings.json')), false);
});

test('the gate records denials when its spool sits in the protected .warrant/spool directory', async () => {
  // Node's appendFileSync calls the patched fs.writeFileSync; the gate must
  // not check (and deny) its own spool write.
  const spool = path.join(dir, '.warrant', 'spool', 'own-writes');
  const r = await runScenario(dir, srv, 'evil-direct-B', { WARRANT_SPOOL: spool });
  const d = denials(r);
  assert.ok(d.some(e => e.kind === 'net.connect'), `denial missing from the spool: ${r.stderr}`);
  assert.ok(!d.some(e => e.kind === 'config.write'), JSON.stringify(d));
  assert.doesNotMatch(r.stderr, /config\.write/);
});

test('packages cannot write, delete, truncate or move the gate\'s spool, wherever it is', async () => {
  // spool outside any .warrant directory: protection comes from the configuration
  const spool = path.join(dir, 'audit-spool', 'tamper');
  fs.mkdirSync(spool, { recursive: true });
  fs.writeFileSync(path.join(spool, 'earlier.jsonl'), '{"type":"runtime.deny"}\n');
  const r = await runScenario(dir, srv, 'spool-tamper-evil', { WARRANT_SPOOL: spool });
  assert.equal(r.result, 'write:EACCES,unlink:EACCES,truncate:EACCES,rename:EACCES,rm:EACCES', r.stderr);
  assert.ok(fs.existsSync(path.join(spool, 'earlier.jsonl')));
  assert.ok(denials(r).some(e => e.kind === 'config.write' && e.culprit === '@t/evil@1.3.0'));
  const a = await runScenario(dir, srv, 'delete-app');
  assert.equal(a.result, 'deleted', 'the app can still delete its own files');
});

test('secret environment variables are hidden from packages only', async () => {
  assert.equal((await runScenario(dir, srv, 'env-evil')).result, 'undefined');
  assert.equal((await runScenario(dir, srv, 'env-dump-evil')).result, 'hidden');
  assert.equal((await runScenario(dir, srv, 'env-spread-evil')).result, 'undefined');
  assert.equal((await runScenario(dir, srv, 'env-app')).result, 'npm_testvalue_not_a_real_token');
  assert.equal((await runScenario(dir, srv, 'env-inspect-evil')).result, 'hidden', 'util.inspect(process.env) from a package');
  assert.equal((await runScenario(dir, srv, 'env-inspect-app')).result, 'visible', 'util.inspect(process.env) from the app');
  assert.equal((await runScenario(dir, srv, 'env-write-app')).result, 'ok', 'set, in and delete still work');
});

test('tampering with Error.prepareStackTrace and stackTraceLimit does not hide the package', async () => {
  await expectDenied('tamper', '/tamper', { culprit: '@t/tamper@1.0.0' });
});

test('transport packages inherit the caller: allowed for good callers, denied for evil ones', async () => {
  const g = await runScenario(dir, srv, 'transport-good-A');
  assert.equal(g.result, 'ok:pong');
  await expectDenied('transport-evil-B', '/transport-evil');
  const a = await runScenario(dir, srv, 'transport-app-B');
  assert.equal(a.result, 'ok:pong');
});

test('bundled dependencies are attributed to the bundling tool', async () => {
  const ok = await runScenario(dir, srv, 'bundled-A');
  assert.equal(ok.result, 'ok:pong');
  await expectDenied('bundled-B', '/bundled-b', { culprit: 'tool@9.0.0' });
});

test('report-only mode records but does not block', async () => {
  const r = await runScenario(dir, srv, 'evil-direct-B', { WARRANT_MODE: 'report' });
  assert.equal(r.result, 'ok:pong');
  assert.ok(r.events.some(e => e.type === 'runtime.report' && e.kind === 'net.connect'));
  assert.equal(denials(r).length, 0);
});

test('run records and denials reach the hash-chained ledger', async () => {
  const r = await runScenario(dir, srv, 'evil-direct-B');
  assert.ok(r.events.some(e => e.type === 'run.loaded' && e.package === '@t/evil' && e.version === '1.3.0'));
  const spoolRoot = path.join(dir, 'spool');
  const file = path.join(dir, 'ledger.jsonl');
  let total = 0;
  for (const d of fs.readdirSync(spoolRoot)) total += ledger.ingest({ spool: path.join(spoolRoot, d), file });
  assert.ok(total > 0);
  const v = ledger.verify(file);
  assert.equal(v.ok, true, v.error);
  assert.equal(v.count, total);
  assert.ok(ledger.read(file).some(e => e.type === 'runtime.deny' && e.need === 3));
});
