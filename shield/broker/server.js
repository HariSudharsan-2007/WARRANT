'use strict';
// SHIELD credential broker.
//
// Real npm and git tokens live only here (in BROKER_STATE, a volume that
// package processes cannot read). Package code never sees them:
//
//   1. A gated process asks for a ticket with a claim signed by its runtime
//      gate (process.warrant.attest): machine, attributed packages,
//      destination, operation.
//   2. The broker issues a short-lived, single-use ticket only if the
//      machine is enrolled and not isolated, and every principal has an
//      organisation allowlist entry for that credential and operation, and
//      every package principal has JUDGE evidence for secret access.
//   3. The client sends the request to /v1/forward with the ticket; the
//      broker adds the real credential and calls the destination itself.
//
// Publishing needs an organisation-signed grant; the broker publishes.
// Machines hold decoys. A decoy presented anywhere the tripwire gateway
// watches fires the tripwire and isolates that machine. "No valid ticket" and
// "decoy used" are different events.
//
// Data plane: BROKER_PORT (7700). Admin plane: 127.0.0.1:BROKER_ADMIN_PORT
// (7701), reachable only from inside the broker's own host or container.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ledger = require('../../ledger/ledger');
const yaml = require('../../guard/runtime/lib/yaml-lite');
const { globToRegExp } = require('../../guard/runtime/lib/targets');
const { splitKey } = require('../../guard/runtime/lib/policy');
const u = require('../lib/util');
const tar = require('../lib/tar');
const npmDoc = require('../lib/npm');
const decoys = require('../decoy/decoys');

const READ = new Set(['GET', 'HEAD']);
const WRITE = new Set(['GET', 'HEAD', 'PUT', 'POST', 'PATCH', 'DELETE']);

function jsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, obj) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function createBroker(options = {}) {
  const env = process.env;
  const o = {
    stateDir: options.stateDir || env.BROKER_STATE || path.join(process.cwd(), '.warrant', 'broker-state'),
    home: options.home || env.WARRANT_HOME || path.join(process.cwd(), '.warrant'),
    allowlistFile: options.allowlistFile || env.BROKER_ALLOWLIST || path.join(__dirname, 'allowlist.yaml'),
    upstreams: options.upstreams || (env.BROKER_UPSTREAMS ? JSON.parse(env.BROKER_UPSTREAMS) : {}),
    sharedDir: options.sharedDir || env.BROKER_SHARED || null,
    ticketTtlMs: options.ticketTtlMs || 60_000,
    skewMs: options.skewMs || 60_000,
    now: options.now || (() => Date.now()),
    quiet: options.quiet || env.BROKER_QUIET === '1',
  };
  o.decisionsDir = options.decisionsDir || env.WARRANT_DECISIONS || path.join(o.home, 'decisions');
  o.ledgerFile = options.ledgerFile || env.WARRANT_LEDGER || path.join(o.home, 'ledger.jsonl');
  o.spoolDir = options.spoolDir || env.WARRANT_SPOOL || path.join(o.home, 'spool');
  fs.mkdirSync(o.stateDir, { recursive: true });
  fs.mkdirSync(path.dirname(o.ledgerFile), { recursive: true });

  const F = {
    keys: path.join(o.stateDir, 'keys.json'),
    vault: path.join(o.stateDir, 'vault.json'),
    machines: path.join(o.stateDir, 'machines.json'),
    orgKey: path.join(o.stateDir, 'org.pub.pem'),
    checkpoint: path.join(o.stateDir, 'checkpoint.json'),
    used: path.join(o.stateDir, 'used.json'),
  };

  let keys = jsonFile(F.keys, null);
  if (!keys) {
    keys = {
      ticket_key: crypto.randomBytes(32).toString('hex'),
      admin_token: crypto.randomBytes(32).toString('hex'),
      tripwire_key: crypto.randomBytes(32).toString('hex'),
    };
    writeJson(F.keys, keys);
  }
  if (o.sharedDir) {
    fs.mkdirSync(o.sharedDir, { recursive: true });
    fs.writeFileSync(path.join(o.sharedDir, 'tripwire.key'), keys.tripwire_key, { mode: 0o600 });
  }
  const vault = jsonFile(F.vault, { credentials: {} });
  const machines = jsonFile(F.machines, { machines: {} });
  const used = jsonFile(F.used, { jti: {}, nonces: {} });
  const events = [];
  const log = (...a) => { if (!o.quiet) console.log('[broker]', ...a); };

  // ---- ledger: the broker is the single writer while it runs --------------
  function record(event) {
    const entry = ledger.append({ ...event, source: 'shield.broker' }, { file: o.ledgerFile });
    writeJson(F.checkpoint, { seq: entry.seq, hash: entry.hash, at: entry.at });
    events.push(entry);
    return entry;
  }
  function ingestSpool() {
    try {
      const n = ledger.ingest({ spool: o.spoolDir, file: o.ledgerFile });
      if (n) {
        const h = ledger.headOf(o.ledgerFile);
        writeJson(F.checkpoint, { seq: h.seq, hash: h.hash, at: new Date(o.now()).toISOString() });
      }
      return n;
    } catch (e) { log('spool ingest failed:', e.message); return 0; }
  }

  // ---- policy inputs ------------------------------------------------------
  function allowlist() {
    try { return yaml.parse(fs.readFileSync(o.allowlistFile, 'utf8')) || {}; } catch (e) { log('allowlist unreadable:', e.message); return {}; }
  }
  function decisions() {
    const map = new Map();
    if (!fs.existsSync(o.decisionsDir)) return map;
    for (const f of fs.readdirSync(o.decisionsDir).filter(n => n.endsWith('.json'))) {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(o.decisionsDir, f), 'utf8'));
        for (const d of [].concat(parsed)) if (d && d.package && d.version) map.set(`${d.package}@${d.version}`, d);
      } catch {}
    }
    return map;
  }
  const credByDestination = dest => Object.entries(vault.credentials).find(([, c]) => c.destination === dest);

  function secretEvidence(dmap, principal, credName, destination) {
    const d = dmap.get(principal);
    if (!d) return { ok: false, why: `no decision for ${principal} (no evidence)` };
    const targets = new Set([credName, `credential:${credName}`, destination]);
    const denied = (d.deny || []).find(e => e.kind === 'fs.read.secret' && targets.has(String(e.target)));
    if (denied) return { ok: false, why: denied.why || 'secret access denied by JUDGE', need: denied.need, have: denied.have };
    const allowed = (d.allow || []).find(e => e.kind === 'fs.read.secret' && targets.has(String(e.target)));
    if (allowed) return { ok: true };
    return { ok: false, why: `decision for ${principal} does not allow access to ${credName} (secret access needs W4 and an allowlist entry)`, need: 4 };
  }

  function grantFor(al, credName, principal, op) {
    const cred = (al.credentials || {})[credName];
    if (!cred) return null;
    const name = principal === 'app' ? 'app' : splitKey(principal).name;
    return (cred.grants || []).find(g => g && g.principal && globToRegExp(String(g.principal)).test(name) && [].concat(g.operations || []).includes(op));
  }

  // ---- replay protection --------------------------------------------------
  function prune() {
    const t = o.now();
    for (const m of ['jti', 'nonces']) for (const [k, exp] of Object.entries(used[m])) if (exp < t) delete used[m][k];
  }
  function markUsed(kind, id, exp) {
    prune();
    if (used[kind][id]) return false;
    used[kind][id] = exp;
    writeJson(F.used, used);
    return true;
  }

  // ---- tickets ------------------------------------------------------------
  function signTicket(claims) {
    const body = u.b64u(JSON.stringify(claims));
    return `wtk1.${body}.${u.hmac(keys.ticket_key, body)}`;
  }
  function readTicket(t) {
    const m = /^wtk1\.([A-Za-z0-9_-]+)\.([0-9a-f]{64})$/.exec(String(t || ''));
    if (!m) return { error: 'malformed ticket' };
    if (!u.safeEqualHex(u.hmac(keys.ticket_key, m[1]), m[2])) return { error: 'ticket signature invalid' };
    let claims;
    try { claims = JSON.parse(u.fromB64u(m[1]).toString('utf8')); } catch { return { error: 'malformed ticket' }; }
    if (claims.exp < o.now()) return { error: 'ticket expired', claims };
    return { claims };
  }

  function denyTicket(res, info) {
    record({ type: 'broker.ticket.denied', ...info });
    log(`DENY ticket ${info.operation || '?'} ${info.destination || '?'} for ${[].concat(info.principals || []).join(',') || '?'} on ${info.machine || '?'}: ${info.reason}`);
    return u.sendJson(res, 403, { error: 'denied', reason: info.reason });
  }

  async function handleTicket(req, res) {
    const body = await u.readJson(req);
    const payload = body && body.payload;
    const base = { machine: payload && payload.machine, destination: payload && payload.destination, operation: payload && payload.operation };
    if (!payload || typeof payload !== 'object' || typeof body.sig !== 'string') return denyTicket(res, { ...base, reason: 'missing claim (requests must come through the runtime gate)' });
    const principals = Array.isArray(payload.packages) && payload.packages.length ? payload.packages.map(String) : ['app'];
    Object.assign(base, { principals });
    const m = machines.machines[payload.machine];
    if (!m) return denyTicket(res, { ...base, reason: 'unknown machine (not enrolled)' });
    if (!u.safeEqualHex(u.hmac(Buffer.from(m.key, 'hex'), u.canonical(payload)), body.sig)) return denyTicket(res, { ...base, reason: 'claim signature invalid (not signed by this machine\'s runtime gate)' });
    if (m.isolated) return denyTicket(res, { ...base, reason: `machine isolated (${m.isolation_reason || 'tripwire'})` });
    if (Math.abs(o.now() - Number(payload.ts)) > o.skewMs) return denyTicket(res, { ...base, reason: 'claim too old or from the future' });
    if (!markUsed('nonces', `${payload.machine}:${payload.nonce}`, o.now() + 2 * o.skewMs)) return denyTicket(res, { ...base, reason: 'claim replayed' });
    const op = String(payload.operation);
    if (op === 'publish') return denyTicket(res, { ...base, reason: 'publishing needs an organisation-signed grant (use /v1/publish)' });
    if (op !== 'read' && op !== 'write') return denyTicket(res, { ...base, reason: `unknown operation ${op}` });
    const found = credByDestination(payload.destination);
    if (!found) return denyTicket(res, { ...base, reason: `no credential for ${payload.destination}` });
    const [credName] = found;
    Object.assign(base, { credential: credName });
    const al = allowlist();
    const dmap = decisions();
    for (const p of principals) {
      if (!grantFor(al, credName, p, op)) return denyTicket(res, { ...base, reason: `no allowlist entry for ${p} to ${op} with ${credName}` });
      if (p !== 'app') {
        const ev = secretEvidence(dmap, p, credName, payload.destination);
        if (!ev.ok) return denyTicket(res, { ...base, reason: ev.why, need: ev.need, have: ev.have });
      }
    }
    const exp = o.now() + o.ticketTtlMs;
    const jti = crypto.randomBytes(12).toString('hex');
    const ticket = signTicket({ v: 1, sub: principals, cred: credName, dest: payload.destination, op, machine: payload.machine, exp, jti });
    record({ type: 'broker.ticket.issued', ...base, jti, expires: new Date(exp).toISOString() });
    log(`ticket ${op} ${payload.destination} for ${principals.join(',')} on ${payload.machine}`);
    return u.sendJson(res, 200, { ticket, expires: new Date(exp).toISOString(), operation: op, destination: payload.destination });
  }

  function authHeader(c) {
    if (c.scheme === 'token') return `token ${c.token}`;
    if (c.scheme === 'basic') return 'Basic ' + Buffer.from(`${c.username || 'token'}:${c.token}`).toString('base64');
    return `Bearer ${c.token}`;
  }
  const upstreamFor = dest => (o.upstreams[dest] || `http://${dest}`).replace(/\/$/, '');

  async function handleForward(req, res) {
    const body = await u.readJson(req);
    const t = readTicket(body.ticket);
    const deny = (reason, extra = {}) => {
      record({ type: 'broker.forward.denied', reason, machine: t.claims && t.claims.machine, jti: t.claims && t.claims.jti, ...extra });
      log(`DENY forward: ${reason}`);
      return u.sendJson(res, 403, { error: 'denied', reason });
    };
    if (t.error) return deny(t.error);
    const c = t.claims;
    const m = machines.machines[c.machine];
    if (!m || m.isolated) return deny('machine isolated');
    if (!markUsed('jti', c.jti, c.exp + 1000)) return deny('ticket already used');
    const method = String(body.method || 'GET').toUpperCase();
    if (!(c.op === 'read' ? READ : WRITE).has(method)) return deny(`${method} is not allowed by a ${c.op} ticket`);
    const p = String(body.path || '/');
    if (!p.startsWith('/') || p.startsWith('//')) return deny('path must be absolute');
    const cred = vault.credentials[c.cred];
    if (!cred || cred.destination !== c.dest) return deny('credential no longer available');
    const headers = {};
    for (const [k, v] of Object.entries(body.headers || {})) {
      if (/^(accept|content-type|user-agent|npm-command|npm-session|if-none-match)$/i.test(k)) headers[k.toLowerCase()] = String(v);
    }
    headers.authorization = authHeader(cred);
    const payload = body.body_b64 ? Buffer.from(body.body_b64, 'base64') : null;
    if (payload) headers['content-length'] = String(payload.length);
    let r;
    try {
      r = await u.request(upstreamFor(c.dest) + p, { method, headers, body: payload });
    } catch (e) {
      record({ type: 'broker.forward', machine: c.machine, jti: c.jti, method, path: p, status: 502, error: e.message });
      return u.sendJson(res, 502, { error: 'upstream unreachable', reason: e.message });
    }
    let out = r.body;
    if (out.includes(cred.token)) out = Buffer.from(out.toString('utf8').split(cred.token).join('[redacted]'));
    record({ type: 'broker.forward', machine: c.machine, principals: c.sub, credential: c.cred, jti: c.jti, method, path: p, status: r.status });
    return u.sendJson(res, 200, { status: r.status, headers: { 'content-type': r.headers['content-type'] || null }, body_b64: out.toString('base64') });
  }

  // ---- publish with an organisation-signed grant ---------------------------
  async function handlePublish(req, res) {
    const body = await u.readJson(req);
    const grant = body.grant || {};
    const gp = grant.payload || {};
    const deny = (reason, status = 403) => {
      record({ type: 'broker.publish.denied', reason, package: gp.package, version: gp.version });
      log(`DENY publish ${gp.package || '?'}@${gp.version || '?'}: ${reason}`);
      return u.sendJson(res, status, { error: 'denied', reason });
    };
    let pem;
    try { pem = fs.readFileSync(F.orgKey, 'utf8'); } catch { return deny('no organisation key configured'); }
    let ok = false;
    try { ok = crypto.verify(null, Buffer.from(u.canonical(gp)), crypto.createPublicKey(pem), Buffer.from(String(grant.sig || ''), 'base64')); } catch {}
    if (!ok) return deny('grant signature invalid (not signed by the organisation key)');
    if (gp.type !== 'publish-grant') return deny('not a publish grant');
    if (!(Number(gp.exp) > o.now())) return deny('grant expired');
    const al = allowlist();
    const pub = al.publish || {};
    const required = Number(pub.approvers_required || 1);
    const approvers = [...new Set([].concat(gp.approvers || []).map(String))];
    if (approvers.length < required) return deny(`grant needs ${required} approver(s), has ${approvers.length}`);
    if (![].concat(pub.packages || []).some(p => globToRegExp(String(p)).test(String(gp.package)))) return deny(`${gp.package} is not on the organisation publish allowlist`);
    let tarball;
    try { tarball = Buffer.from(String(body.tarball_b64 || ''), 'base64'); } catch { return deny('tarball missing'); }
    if (!tarball.length) return deny('tarball missing');
    if (u.sha256(tarball) !== gp.sha256) return deny('tarball does not match the grant (sha256 differs)');
    let manifest;
    try { manifest = tar.packageJson(tarball); } catch (e) { return deny(`unreadable tarball: ${e.message}`); }
    if (manifest.name !== gp.package || manifest.version !== gp.version) return deny(`tarball is ${manifest.name}@${manifest.version}, grant is for ${gp.package}@${gp.version}`);
    if (!markUsed('jti', `grant:${gp.jti}`, Number(gp.exp) + 1000)) return deny('grant already used');
    const credName = pub.credential || 'npm';
    const cred = vault.credentials[credName];
    if (!cred) return deny(`no ${credName} credential in the vault`);
    const m = gp.machine && machines.machines[gp.machine];
    if (m && m.isolated) return deny('publishing machine is isolated');

    const doc = npmDoc.publishDocument(tarball, { registryUrl: `http://${cred.destination}`, tag: body.tag || 'latest', manifest });
    const payload = Buffer.from(JSON.stringify(doc));
    let r;
    try {
      r = await u.request(`${upstreamFor(cred.destination)}/${npmDoc.encodeName(gp.package)}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'content-length': String(payload.length), authorization: authHeader(cred), 'npm-command': 'publish' },
        body: payload,
        timeout: 60000,
      });
    } catch (e) {
      return deny(`registry unreachable: ${e.message}`, 502);
    }
    const okStatus = r.status >= 200 && r.status < 300;
    record({ type: okStatus ? 'broker.publish' : 'broker.publish.failed', package: gp.package, version: gp.version, approvers, status: r.status, sha256: gp.sha256 });
    log(`publish ${gp.package}@${gp.version} -> ${r.status}`);
    return u.sendJson(res, okStatus ? 200 : 502, { published: okStatus, status: r.status, package: gp.package, version: gp.version, registry: r.body.toString('utf8').slice(0, 300) });
  }

  // ---- tripwire -----------------------------------------------------------
  function findDecoy(hash) {
    for (const [id, m] of Object.entries(machines.machines)) {
      const d = (m.decoys || []).find(x => x.sha256 === hash);
      if (d) return { id, m, d };
    }
    return null;
  }
  function isolate(id, reason) {
    const m = machines.machines[id];
    if (!m) return false;
    if (!m.isolated) {
      m.isolated = true;
      m.isolated_at = new Date(o.now()).toISOString();
      m.isolation_reason = reason;
      writeJson(F.machines, machines);
      record({ type: 'machine.isolated', machine: id, reason });
    }
    return true;
  }

  async function handleTripwire(req, res) {
    if (!u.safeEqualHex(String(req.headers['x-tripwire-key'] || ''), keys.tripwire_key)) return u.sendJson(res, 401, { error: 'unauthorised' });
    const body = await u.readJson(req);
    const hit = findDecoy(String(body.sha256 || ''));
    if (!hit) return u.sendJson(res, 200, { decoy: false });
    record({ type: 'tripwire.fired', machine: hit.id, decoy_kind: hit.d.kind, where: body.where, method: body.method, path: body.path, remote: body.remote });
    isolate(hit.id, `decoy ${hit.d.kind} used at ${body.where}`);
    if (!o.quiet) {
      console.log(`\n[broker] *** TRIPWIRE: decoy ${hit.d.kind} from machine "${hit.id}" was used at ${body.where} (${body.method} ${body.path}).`);
      console.log(`[broker] *** Machine "${hit.id}" is isolated: no tickets, no forwarding, no publish. Incident mode: isolate, clean, revoke, report (CERT-In 6 h / CRA 24 h).\n`);
    }
    return u.sendJson(res, 200, { decoy: true, machine: hit.id, isolated: true });
  }

  // ---- admin plane --------------------------------------------------------
  function enroll(id) {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(String(id || ''))) throw Object.assign(new Error('bad machine id'), { status: 400 });
    const shapes = {};
    for (const [name, c] of Object.entries(vault.credentials)) shapes[name] = c.token;
    const set = decoys.mintSet(shapes);
    const key = crypto.randomBytes(32).toString('hex');
    machines.machines[id] = {
      key,
      enrolled_at: new Date(o.now()).toISOString(),
      isolated: false,
      decoys: Object.entries(set).map(([kind, value]) => ({ ...decoys.fingerprint(kind, value), value })),
    };
    writeJson(F.machines, machines);
    record({ type: 'machine.enrolled', machine: id, decoys: Object.keys(set) });
    return { machine: id, key, decoys: set };
  }

  function status() {
    return {
      machines: Object.fromEntries(Object.entries(machines.machines).map(([id, m]) => [id, {
        enrolled_at: m.enrolled_at, isolated: !!m.isolated, isolated_at: m.isolated_at, reason: m.isolation_reason,
        decoys: (m.decoys || []).map(d => `${d.kind}:${d.hint}`),
      }])),
      vault: Object.fromEntries(Object.entries(vault.credentials).map(([k, c]) => [k, { destination: c.destination, scheme: c.scheme, token: `${String(c.token).slice(0, 3)}…(${String(c.token).length})` }])),
      org_key: fs.existsSync(F.orgKey),
      ledger: ledger.headOf(o.ledgerFile),
    };
  }

  function scan(text) {
    text = String(text || '');
    const real = Object.entries(vault.credentials).filter(([, c]) => c.token && text.includes(c.token)).map(([k]) => k);
    const decoyHits = [];
    for (const [id, m] of Object.entries(machines.machines)) for (const d of m.decoys || []) if (d.value && text.includes(d.value)) decoyHits.push({ machine: id, kind: d.kind });
    return { real_secrets_found: real.length, real_credentials: real, decoys_found: decoyHits.length, decoys: decoyHits };
  }

  async function handleAdmin(req, res, url) {
    if (!u.safeEqualHex(String(req.headers.authorization || '').replace(/^Bearer /, ''), keys.admin_token)) return u.sendJson(res, 401, { error: 'unauthorised' });
    const body = req.method === 'POST' ? await u.readJson(req) : {};
    switch (`${req.method} ${url.pathname}`) {
      case 'POST /admin/vault': {
        if (!body.name || !body.destination || !body.token) return u.sendJson(res, 400, { error: 'name, destination and token are required' });
        vault.credentials[body.name] = { destination: body.destination, scheme: body.scheme || 'bearer', username: body.username, token: String(body.token).trim() };
        writeJson(F.vault, vault);
        record({ type: 'broker.vault.updated', credential: body.name, destination: body.destination });
        return u.sendJson(res, 200, { stored: body.name });
      }
      case 'POST /admin/org-key': {
        crypto.createPublicKey(String(body.pem)); // throws if invalid
        fs.writeFileSync(F.orgKey, String(body.pem), { mode: 0o644 });
        record({ type: 'broker.org_key.updated', fingerprint: u.sha256(String(body.pem)).slice(0, 16) });
        return u.sendJson(res, 200, { stored: true });
      }
      case 'POST /admin/enroll': return u.sendJson(res, 200, enroll(body.machine));
      case 'POST /admin/isolate': return u.sendJson(res, isolate(body.machine, body.reason || 'manual') ? 200 : 404, { machine: body.machine });
      case 'POST /admin/restore': {
        const m = machines.machines[body.machine];
        if (!m) return u.sendJson(res, 404, { error: 'unknown machine' });
        m.isolated = false;
        writeJson(F.machines, machines);
        record({ type: 'machine.restored', machine: body.machine, reason: body.reason || 'cleaned and re-enrolled' });
        return u.sendJson(res, 200, { machine: body.machine, isolated: false });
      }
      case 'POST /admin/scan': return u.sendJson(res, 200, scan(body.text));
      case 'GET /admin/status': return u.sendJson(res, 200, status());
      default: return u.sendJson(res, 404, { error: 'not found' });
    }
  }

  // ---- routing ------------------------------------------------------------
  const wrap = handler => (req, res) => {
    const url = new URL(req.url, 'http://broker');
    Promise.resolve(handler(req, res, url)).catch(e => {
      if (!res.headersSent) u.sendJson(res, e.status || 500, { error: e.status ? e.message : 'internal error' });
      if (!e.status) log('error:', e.stack || e.message);
    });
  };

  const data = http.createServer(wrap(async (req, res, url) => {
    const route = `${req.method} ${url.pathname}`;
    if (route === 'GET /health') return u.sendJson(res, 200, { ok: true, service: 'warrant-broker' });
    if (route === 'POST /v1/ticket') return handleTicket(req, res);
    if (route === 'POST /v1/forward') return handleForward(req, res);
    if (route === 'POST /v1/publish') return handlePublish(req, res);
    if (route === 'POST /v1/tripwire/check') return handleTripwire(req, res);
    if (route === 'POST /v1/ledger/flush') { const n = ingestSpool(); return u.sendJson(res, 200, { ingested: n, head: ledger.headOf(o.ledgerFile) }); }
    if (route === 'GET /v1/ledger/checkpoint') return u.sendJson(res, 200, jsonFile(F.checkpoint, { seq: 0, hash: ledger.GENESIS }));
    if (route === 'GET /v1/machines') {
      return u.sendJson(res, 200, Object.fromEntries(Object.entries(machines.machines).map(([id, m]) => [id, { isolated: !!m.isolated, reason: m.isolation_reason || null }])));
    }
    return u.sendJson(res, 404, { error: 'not found' });
  }));
  const admin = http.createServer(wrap(handleAdmin));

  let timer = null;
  return {
    options: o,
    events,
    keys: { admin: keys.admin_token, tripwire: keys.tripwire_key },
    enroll,
    isolate,
    scan,
    status,
    ingestSpool,
    record,
    data,
    admin,
    async listen(port = 7700, adminPort = 7701, host = '0.0.0.0') {
      await new Promise(r => data.listen(port, host, r));
      await new Promise(r => admin.listen(adminPort, '127.0.0.1', r));
      timer = setInterval(ingestSpool, 1000);
      timer.unref();
      return { port: data.address().port, adminPort: admin.address().port };
    },
    close() {
      if (timer) clearInterval(timer);
      return Promise.all([new Promise(r => data.close(r)), new Promise(r => admin.close(r))]);
    },
  };
}

module.exports = { createBroker };

if (require.main === module) {
  const b = createBroker();
  const port = Number(process.env.BROKER_PORT || 7700);
  const adminPort = Number(process.env.BROKER_ADMIN_PORT || 7701);
  b.listen(port, adminPort).then(p => {
    console.log(`[broker] data plane on :${p.port}, admin plane on 127.0.0.1:${p.adminPort}, state ${b.options.stateDir}, ledger ${b.options.ledgerFile}`);
  });
  const stop = () => b.close().then(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
