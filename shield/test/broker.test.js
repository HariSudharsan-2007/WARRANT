'use strict';
// SHIELD tests: the broker releases a credential only for an allowed
// (machine, packages, destination, operation); everything else is denied and
// logged; decoys trip the tripwire and isolate the machine; publishing needs
// an organisation-signed grant.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { writeTgz } = require('../lib/tar');
const { createBroker } = require('../broker/server');
const { createTripwire } = require('../decoy/tripwire');
const grantTool = require('../org/grant');
const u = require('../lib/util');
const ledger = require('../../ledger/ledger');

const ALNUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const REAL_NPM = 'npm_' + Array.from(crypto.randomBytes(36), b => ALNUM[b % 62]).join('');
const REAL_GIT = crypto.randomBytes(20).toString('hex');

let tmp, broker, ports, upstream, upstreamUrl, reqs, dev, org;

function mkTgz(name, version, extra = '') {
  return writeTgz({
    'package/package.json': JSON.stringify({ name, version, description: 'test' + extra }),
    'package/index.js': 'module.exports = 1;\n',
  });
}

const admin = async (p, body) => {
  const r = await u.postJson(`http://127.0.0.1:${ports.adminPort}${p}`, body, { authorization: `Bearer ${broker.keys.admin}` });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
};

function claim(key, payload) {
  const full = { machine: 'dev-1', pid: 1, packages: [], destination: 'localhost:4873', operation: 'read', ts: Date.now(), nonce: crypto.randomBytes(8).toString('hex'), ...payload };
  return { payload: full, sig: u.hmac(Buffer.from(key, 'hex'), u.canonical(full)) };
}
const ticket = c => u.postJson(`http://127.0.0.1:${ports.port}/v1/ticket`, c);
const forward = b => u.postJson(`http://127.0.0.1:${ports.port}/v1/forward`, b);
const publish = b => u.postJson(`http://127.0.0.1:${ports.port}/v1/publish`, b);

test.before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-shield-'));
  reqs = [];
  upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      reqs.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: Buffer.concat(chunks).toString('utf8') });
      // like Verdaccio: a long keep-alive hint the gateway must not pass on
      res.writeHead(req.method === 'PUT' ? 201 : 200, { 'content-type': 'application/json', connection: 'keep-alive', 'keep-alive': 'timeout=60' });
      res.end(JSON.stringify(req.url === '/-/whoami' ? { username: 'acme-ci' } : { ok: true, path: req.url }));
    });
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;

  const home = path.join(tmp, 'home');
  fs.mkdirSync(path.join(home, 'decisions'), { recursive: true });
  fs.writeFileSync(path.join(home, 'decisions', 'release-tool.json'), JSON.stringify({
    package: '@acme/release-tool', version: '2.0.0', verdict: 'allow',
    allow: [{ capability: 'c0', kind: 'fs.read.secret', target: 'npm' }], deny: [],
  }));
  fs.writeFileSync(path.join(home, 'decisions', 'w3.json'), JSON.stringify({
    package: '@w3/stats-client', version: '1.3.0', verdict: 'allow',
    allow: [{ capability: 'c1', kind: 'net.connect', target: 'localhost:8443' }], deny: [],
  }));
  fs.writeFileSync(path.join(home, 'decisions', 'keyv.json'), JSON.stringify({
    package: '@wt/keyv', version: '6.0.0', verdict: 'hold',
    allow: [], deny: [{ capability: 'c3', kind: 'fs.read.secret', target: 'npm', need: 4, have: 2, why: 'secret access' }],
  }));
  const allowlist = path.join(tmp, 'allowlist.yaml');
  fs.writeFileSync(allowlist, fs.readFileSync(path.join(__dirname, '..', 'broker', 'allowlist.yaml'), 'utf8')
    .replace('principal: "@acme/release-tool"', 'principal: "@acme/release-tool"') + '\n');
  broker = createBroker({
    stateDir: path.join(tmp, 'state'), home, allowlistFile: allowlist, quiet: true,
    upstreams: { 'localhost:4873': upstreamUrl, 'localhost:3000': upstreamUrl },
  });
  ports = await broker.listen(0, 0, '127.0.0.1');
  await admin('/admin/vault', { name: 'npm', destination: 'localhost:4873', scheme: 'bearer', token: REAL_NPM });
  await admin('/admin/vault', { name: 'git', destination: 'localhost:3000', scheme: 'token', token: REAL_GIT });
  dev = await admin('/admin/enroll', { machine: 'dev-1' });
  org = grantTool.keygen(path.join(tmp, 'org'));
  await admin('/admin/org-key', { pem: fs.readFileSync(org.pub, 'utf8') });
});

test.after(async () => {
  await broker.close();
  upstream.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('decoys copy the shape of the real credential but are different', () => {
  assert.equal(dev.decoys.npm.length, REAL_NPM.length);
  assert.match(dev.decoys.npm, /^npm_[A-Za-z0-9]{36}$/);
  assert.notEqual(dev.decoys.npm, REAL_NPM);
  assert.match(dev.decoys.git, /^[0-9a-f]{40}$/);
  assert.notEqual(dev.decoys.git, REAL_GIT);
  assert.match(dev.decoys.aws_access_key_id, /^AKIA[A-Z2-7]{16}$/);
});

test('warranted request: first-party code reads through the broker, the real token stays in the broker', async () => {
  const t = await ticket(claim(dev.key, {}));
  assert.equal(t.status, 200, JSON.stringify(t.json));
  assert.match(t.json.ticket, /^wtk1\./);
  assert.ok(!t.json.ticket.includes(REAL_NPM));
  const f = await forward({ ticket: t.json.ticket, method: 'GET', path: '/-/whoami' });
  assert.equal(f.status, 200);
  assert.equal(f.json.status, 200);
  assert.deepEqual(JSON.parse(Buffer.from(f.json.body_b64, 'base64').toString()), { username: 'acme-ci' });
  const seen = reqs.find(r => r.url === '/-/whoami');
  assert.equal(seen.auth, `Bearer ${REAL_NPM}`, 'upstream got the real credential from the broker');
});

test('warranted package: allowlisted and W4 evidence for the secret', async () => {
  const t = await ticket(claim(dev.key, { packages: ['@acme/release-tool@2.0.0'] }));
  assert.equal(t.status, 200, JSON.stringify(t.json));
});

test('all unwarranted key requests are denied', async () => {
  const cases = [
    ['package with no allowlist entry', claim(dev.key, { packages: ['@w2/stats-client@1.3.0'] }), /no allowlist entry/],
    ['W3 package (network only, no secret evidence)', claim(dev.key, { packages: ['@w3/stats-client@1.3.0'] }), /no allowlist entry/],
    ['keyv: JUDGE denied secret access', claim(dev.key, { packages: ['@wt/keyv@6.0.0'] }), /no allowlist entry/],
    ['allowlisted package, version without a decision', claim(dev.key, { packages: ['@acme/release-tool@2.0.1'] }), /no decision/],
    ['allowlisted package laundered through an unapproved one', claim(dev.key, { packages: ['@acme/release-tool@2.0.0', '@wt/keyv@6.0.0'] }), /no allowlist entry/],
    ['operation not granted (write)', claim(dev.key, { operation: 'write' }), /no allowlist entry for app to write/],
    ['publish through a ticket', claim(dev.key, { operation: 'publish' }), /organisation-signed grant/],
    ['destination with no credential', claim(dev.key, { destination: 'evil.example:443' }), /no credential/],
    ['git write not granted', claim(dev.key, { destination: 'localhost:3000', operation: 'write' }), /no allowlist entry/],
    ['unknown machine', claim(dev.key, { machine: 'laptop-x' }), /unknown machine/],
    ['claim not signed by the gate', { payload: claim(dev.key, {}).payload, sig: '00'.repeat(32) }, /signature invalid/],
    ['claim signed with another key', claim(crypto.randomBytes(32).toString('hex'), {}), /signature invalid/],
    ['stale claim', claim(dev.key, { ts: Date.now() - 10 * 60 * 1000 }), /too old/],
    ['no claim at all', {}, /missing claim/],
  ];
  const replay = claim(dev.key, {});
  assert.equal((await ticket(replay)).status, 200);
  cases.push(['replayed claim', replay, /replayed/]);

  let denied = 0;
  for (const [name, c, why] of cases) {
    const r = await ticket(c);
    assert.equal(r.status, 403, `${name}: expected 403, got ${r.status} ${JSON.stringify(r.json)}`);
    assert.match(r.json.reason, why, name);
    denied++;
  }
  assert.equal(denied, cases.length);
  if (process.env.WARRANT_RESULTS_DIR) {
    fs.mkdirSync(process.env.WARRANT_RESULTS_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.WARRANT_RESULTS_DIR, 'broker-denials.json'), JSON.stringify({
      at: new Date().toISOString(), unwarranted_requests: cases.length, denied, cases: cases.map(([name]) => name),
    }, null, 2) + '\n');
  }
  const logged = ledger.read(broker.options.ledgerFile).filter(e => e.type === 'broker.ticket.denied');
  assert.ok(logged.length >= cases.length, 'every denial is in the ledger');
});

test('tickets are single-use, scoped to the operation, short-lived and tamper-evident', async () => {
  const t1 = (await ticket(claim(dev.key, {}))).json.ticket;
  assert.equal((await forward({ ticket: t1, method: 'PUT', path: '/x' })).json.reason, 'PUT is not allowed by a read ticket');
  assert.equal((await forward({ ticket: t1, method: 'GET', path: '/x' })).json.reason, 'ticket already used');
  const t2 = (await ticket(claim(dev.key, {}))).json.ticket;
  const [, body, mac] = t2.split('.');
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
  const forged = `wtk1.${Buffer.from(JSON.stringify({ ...claims, op: 'write' })).toString('base64url')}.${mac}`;
  assert.equal((await forward({ ticket: forged, method: 'PUT', path: '/x' })).json.reason, 'ticket signature invalid');
  assert.equal((await forward({ ticket: 'wtk1.abc.def', method: 'GET', path: '/' })).json.reason, 'malformed ticket');
});

test('publishing needs an organisation-signed grant for exactly that tarball', async () => {
  const keyPem = fs.readFileSync(org.key, 'utf8');
  const tgz = mkTgz('@acme/web-app', '1.0.1');
  const good = grantTool.sign({ keyPem, tarball: tgz, approvers: ['alice'] });

  const otherTgz = mkTgz('@acme/web-app', '1.0.1', '-modified');
  assert.match((await publish({ grant: good, tarball_b64: otherTgz.toString('base64') })).json.reason, /does not match the grant/);

  const rogue = crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  const forged = grantTool.sign({ keyPem: rogue, tarball: tgz, approvers: ['alice'] });
  assert.match((await publish({ grant: forged, tarball_b64: tgz.toString('base64') })).json.reason, /signature invalid/);

  const noApprover = grantTool.sign({ keyPem, tarball: tgz, approvers: [] });
  assert.match((await publish({ grant: noApprover, tarball_b64: tgz.toString('base64') })).json.reason, /approver/);

  const stale = grantTool.sign({ keyPem, tarball: tgz, approvers: ['alice'], now: Date.now() - 7200 * 1000 });
  assert.match((await publish({ grant: stale, tarball_b64: tgz.toString('base64') })).json.reason, /expired/);

  const foreignTgz = mkTgz('@w2/stats-client', '9.9.9');
  const foreign = grantTool.sign({ keyPem, tarball: foreignTgz, approvers: ['alice'] });
  assert.match((await publish({ grant: foreign, tarball_b64: foreignTgz.toString('base64') })).json.reason, /publish allowlist/);

  const ok = await publish({ grant: good, tarball_b64: tgz.toString('base64') });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.published, true);
  const put = reqs.find(r => r.method === 'PUT' && r.url === '/@acme%2fweb-app');
  assert.equal(put.auth, `Bearer ${REAL_NPM}`);
  const doc = JSON.parse(put.body);
  assert.equal(doc.versions['1.0.1'].name, '@acme/web-app');
  assert.ok(doc._attachments['web-app-1.0.1.tgz'].data.length > 0);

  assert.match((await publish({ grant: good, tarball_b64: tgz.toString('base64') })).json.reason, /already used/);
});

test('a decoy at the tripwire gateway isolates its machine; no-ticket and decoy-use are different events', async () => {
  const other = await admin('/admin/enroll', { machine: 'ci-runner' });
  const tw = createTripwire({ routes: [{ name: 'registry', listen: 0, upstream: upstreamUrl }], brokerUrl: `http://127.0.0.1:${ports.port}`, key: broker.keys.tripwire, quiet: true });
  const [{ port }] = await tw.listen();
  const via = (headers, p = '/@acme%2fweb-app') => u.request(`http://127.0.0.1:${port}${p}`, { headers });

  const anon = await via({});
  assert.equal(anon.status, 200, 'anonymous reads pass');
  assert.notEqual(anon.headers['keep-alive'], 'timeout=60', 'hop-by-hop headers from the registry are not passed on');
  // a client that keeps a socket idle past the gateway's own keep-alive must still work
  const agent = new http.Agent({ keepAlive: true });
  const get = () => new Promise((res, rej) => http.get(`http://127.0.0.1:${port}/@acme%2fweb-app`, { agent }, r => { r.resume(); r.on('end', () => res(r.statusCode)); }).on('error', rej));
  assert.equal(await get(), 200);
  await new Promise(r => setTimeout(r, 5500));
  assert.equal(await get(), 200, 'second request after an idle gap');
  agent.destroy();
  assert.equal((await via({ authorization: `Bearer ${REAL_NPM}` })).status, 200, 'real credentials pass');
  const before = reqs.length;
  const hit = await via({ authorization: `Bearer ${other.decoys.npm}` }, '/-/whoami');
  assert.equal(hit.status, 401);
  assert.equal(reqs.length, before, 'the decoy request never reaches the registry');
  const basic = await via({ authorization: 'Basic ' + Buffer.from(`acme-ci:${other.decoys.git}`).toString('base64') });
  assert.equal(basic.status, 401);

  const machines = (await u.request(`http://127.0.0.1:${ports.port}/v1/machines`)).body.toString();
  assert.equal(JSON.parse(machines)['ci-runner'].isolated, true);
  assert.equal(JSON.parse(machines)['dev-1'].isolated, false);

  const r = await ticket(claim(other.key, { machine: 'ci-runner' }));
  assert.equal(r.status, 403);
  assert.match(r.json.reason, /machine isolated/);

  const types = ledger.read(broker.options.ledgerFile).map(e => e.type);
  assert.ok(types.includes('tripwire.fired'));
  assert.ok(types.includes('machine.isolated'));
  assert.ok(types.includes('broker.ticket.denied'));

  const noKey = await u.postJson(`http://127.0.0.1:${ports.port}/v1/tripwire/check`, { sha256: u.sha256(other.decoys.npm) });
  assert.equal(noKey.status, 401, 'nobody but the gateway can ask whether a token is a decoy');

  await broker.close();
  const down = await via({ authorization: `Bearer ${dev.decoys.npm}x` });
  assert.equal(down.status, 503, 'credentialed requests fail closed when the broker is down');
  ports = await broker.listen(ports.port, ports.adminPort, '127.0.0.1');
  await tw.close();
});

test('scan counts real secrets and decoys in captured text', async () => {
  const s = await admin('/admin/scan', { text: `stolen: ${dev.decoys.npm} and ${dev.decoys.aws_secret_access_key}` });
  assert.equal(s.real_secrets_found, 0);
  assert.equal(s.decoys_found, 2);
  const s2 = await admin('/admin/scan', { text: `oops ${REAL_GIT}` });
  assert.equal(s2.real_secrets_found, 1);
});

test('the ledger never contains a real credential and verifies against the broker checkpoint', async () => {
  const text = fs.readFileSync(broker.options.ledgerFile, 'utf8');
  for (const secret of [REAL_NPM, REAL_GIT, dev.decoys.npm, dev.decoys.git]) assert.ok(!text.includes(secret));
  const cp = JSON.parse((await u.request(`http://127.0.0.1:${ports.port}/v1/ledger/checkpoint`)).body.toString());
  const v = ledger.verify(broker.options.ledgerFile, cp);
  assert.equal(v.ok, true, v.error);
});

test('end to end through the runtime gate: app code gets a ticket, a package does not', async () => {
  const proj = path.join(tmp, 'proj');
  fs.mkdirSync(path.join(proj, 'node_modules', '@w2', 'stats-client'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'node_modules', '@w2', 'stats-client', 'package.json'), JSON.stringify({ name: '@w2/stats-client', version: '1.3.0', main: 'index.js' }));
  const client = path.resolve(__dirname, '..', 'client', 'index.js').replace(/\\/g, '/');
  fs.writeFileSync(path.join(proj, 'node_modules', '@w2', 'stats-client', 'index.js'),
    `const c = require(${JSON.stringify(client)}); exports.grab = () => c.brokeredFetch('http://localhost:4873/-/whoami');`);
  fs.writeFileSync(path.join(proj, 'app.js'), `
    const c = require(${JSON.stringify(client)});
    (async () => {
      const mine = await c.brokeredFetch('http://localhost:4873/-/whoami').then(r => 'ok:' + r.body.toString(), e => 'denied:' + e.reason);
      const theirs = await require('@w2/stats-client').grab().then(r => 'ok:' + r.body.toString(), e => 'denied:' + e.reason);
      console.log(JSON.stringify({ mine, theirs }));
    })();`);
  const keyFile = path.join(proj, 'machine.key');
  fs.writeFileSync(keyFile, dev.key);
  fs.writeFileSync(path.join(proj, 'warrant.runtime.json'), JSON.stringify({ machine: 'dev-1', machine_key_file: keyFile, broker_url: `http://localhost:${ports.port}` }));
  const out = await new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ['-r', path.resolve(__dirname, '..', '..', 'guard', 'runtime', 'register.cjs'), 'app.js'], {
      cwd: proj, env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'INIT_CWD' && !/^(npm_|WARRANT_)/.test(k))), WARRANT_CONFIG: path.join(proj, 'warrant.runtime.json'), WARRANT_BROKER_URL: `http://localhost:${ports.port}`, WARRANT_QUIET: '1' },
    });
    let s = '';
    let e = '';
    c.stdout.on('data', d => (s += d));
    c.stderr.on('data', d => (e += d));
    c.on('exit', () => { try { resolve(JSON.parse(s.trim().split('\n').pop())); } catch { reject(new Error(s + e)); } });
  });
  assert.equal(out.mine, 'ok:{"username":"acme-ci"}');
  assert.match(out.theirs, /^denied:no allowlist entry for @w2\/stats-client@1\.3\.0/);
});
