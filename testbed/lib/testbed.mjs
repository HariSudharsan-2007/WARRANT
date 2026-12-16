// Shared helpers for the test bed seed, the demo and the replays.
// Everything here talks only to the local test bed (localhost ports below).

import { spawnSync } from 'node:child_process';
import nodeHttp from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const WARRANT = process.env.WARRANT_HOME || path.join(ROOT, '.warrant');
export const COMPOSE = path.join(ROOT, 'testbed', 'docker-compose.yml');
// Lite test bed (testbed/lite/stack.js): plain Node, no Docker, no git forge.
// Read when used, so `run-demo.mjs --lite` can switch it on after import.
export const isLite = () => process.env.WARRANT_LITE === '1';
export const LITE = isLite();
// Seed evidence (seed.json, signed tarballs). The lite and Docker test beds keep their
// own: they are different registries and forges, so one must never show the other's
// provenance. A function, because --lite sets WARRANT_LITE after this module loads.
export const evidenceDir = () => path.join(WARRANT, isLite() ? path.join('lite', 'evidence') : 'evidence');
export const tar = require('../../shield/lib/tar.js');
export const npmDoc = require('../../shield/lib/npm.js');
export const ledger = require('../../ledger/ledger.js');

// Normally "localhost". WARRANT_LITE_HOST (see testbed/lite/stack.js) makes
// the demo's own calls go to the lite test bed's address instead.
const LITE_HOST = process.env.WARRANT_LITE_HOST;
export const TB_HOST = LITE_HOST ? (LITE_HOST.includes(':') ? `[${LITE_HOST}]` : LITE_HOST) : 'localhost';
export const URLS = {
  registry: `http://${TB_HOST}:4873`,
  git: `http://${TB_HOST}:3000`,
  stats: `http://${TB_HOST}:8080`,
  telemetry: `http://${TB_HOST}:8443`,
  drop: `http://${TB_HOST}:9443`,
  broker: `http://${TB_HOST}:7700`,
};
// npmrc auth key for the registry, e.g. //localhost:4873/:_authToken=
export const authKey = () => `//${new URL(URLS.registry).host}/:_authToken=`;

// Test bed accounts. These passwords exist only inside the local containers.
export const ACCOUNTS = {
  gitea: {
    maintainer: { password: 'Maintainer2026', email: 'maintainer@warrant.test', admin: true },
    reviewer: { password: 'Reviewer2026', email: 'reviewer@warrant.test' },
    'acme-ci': { password: 'AcmeCi2026', email: 'ci@acme.test' },
  },
  npm: {
    publisher: 'Publisher2026',
    'acme-ci': 'AcmeCi2026',
    'acme-dev': 'AcmeDev2026',
  },
};

export const sleep = ms => new Promise(r => setTimeout(r, ms));

export function sh(cmd, args, { cwd, input, timeout = 120000, env } = {}) {
  const r = spawnSync(cmd, args, { cwd, input, timeout, env: env || process.env, encoding: 'utf8', windowsHide: true });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    const e = new Error(`${cmd} ${args.join(' ')} -> exit ${r.status}: ${(r.stderr || r.stdout || '').trim().slice(0, 600)}`);
    e.stdout = r.stdout; e.stderr = r.stderr; e.status = r.status;
    throw e;
  }
  return (r.stdout || '').trim();
}

export function docker(args, opts = {}) { return sh('docker', args, opts); }

// Broker admin plane: reachable only inside the broker container.
export function brokerAdmin(args, input) {
  const out = isLite()
    ? sh(process.execPath, [path.join(ROOT, 'shield', 'broker', 'admin.js'), ...args], { input: input || '', env: { ...process.env, BROKER_STATE: path.join(WARRANT, 'lite', 'broker-state') } })
    : docker(['exec', '-i', 'warrant-broker', 'node', 'shield/broker/admin.js', ...args], { input: input || '' });
  return JSON.parse(out);
}

// One fresh connection per request (no keep-alive pool). The demo runs npm and
// the seed with spawnSync, which blocks this process for up to minutes; a
// pooled socket that the server closed meanwhile would fail on reuse
// ("other side closed").
export function http(method, url, { headers = {}, body, json, raw = false, timeout = 60000 } = {}) {
  const h = { ...headers };
  let b = body;
  if (json !== undefined) { h['content-type'] = 'application/json'; b = JSON.stringify(json); }
  if (b !== undefined && b !== null) { b = Buffer.isBuffer(b) ? b : Buffer.from(String(b)); h['content-length'] = b.length; }
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = nodeHttp.request({ hostname: u.hostname.replace(/^\[|\]$/g, ''), port: u.port || 80, path: u.pathname + u.search, method, headers: h, agent: false, timeout }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const text = raw ? '' : buf.toString('utf8');
        let data = null;
        if (!raw) { try { data = text ? JSON.parse(text) : null; } catch { data = text; } }
        resolve({ status: res.statusCode, data, text, headers: res.headers, buffer: buf });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', e => reject(new Error(`${method} ${url}: ${e.code || ''} ${e.message}`.replace(/\s+/g, ' ').trim())));
    req.end(b);
  });
}

export async function waitFor(url, name, tries = 90) {
  for (let i = 0; i < tries; i++) {
    try { const r = await http('GET', url, { raw: true, timeout: 5000 }); if (r.status >= 200 && r.status < 300) return true; } catch {}
    await sleep(2000);
  }
  throw new Error(`${name} did not answer at ${url}`);
}

export async function waitForTestbed(log = () => {}) {
  await waitFor(`${URLS.registry}/-/ping`, 'registry (tripwire -> Verdaccio)');
  if (!isLite()) await waitFor(`${URLS.git}/api/healthz`, 'git forge (tripwire -> Gitea)');
  await waitFor(`${URLS.stats}/health`, 'test server');
  await waitFor(`${URLS.broker}/health`, 'broker');
  log('test bed is up');
}

// npm login against Verdaccio; creates the user the first time.
// Like `npm login` (legacy couch flow): the first PUT registers the user; for
// a user that exists, Verdaccio answers 409 and the PUT is repeated with
// Basic auth, which logs in and returns a new token.
export async function npmLogin(name, password) {
  const url = `${URLS.registry}/-/user/org.couchdb.user:${encodeURIComponent(name)}`;
  const json = { name, password, type: 'user', roles: [] };
  let r = await http('PUT', url, { json });
  if (r.status === 409) {
    r = await http('PUT', url, { json, headers: { authorization: `Basic ${Buffer.from(`${name}:${password}`).toString('base64')}` } });
  }
  if (!r.data || !r.data.token) throw new Error(`registry login for ${name} failed (${r.status} ${r.text.slice(0, 200)})`);
  return r.data.token;
}

export async function isPublished(name, version) {
  const r = await http('GET', `${URLS.registry}/${npmDoc.encodeName(name)}`);
  return r.status === 200 && !!(r.data && r.data.versions && r.data.versions[version]);
}

export async function publishTarball(tarball, token, tag = 'latest') {
  const doc = npmDoc.publishDocument(tarball, { registryUrl: URLS.registry, tag });
  const r = await http('PUT', `${URLS.registry}/${npmDoc.encodeName(doc.name)}`, {
    headers: { authorization: `Bearer ${token}`, 'npm-command': 'publish' }, json: doc,
  });
  if (r.status < 200 || r.status >= 300) throw new Error(`publish ${doc.name} -> ${r.status} ${r.text.slice(0, 300)}`);
  return doc;
}

// Packs a directory the way npm would (package/<file>), skipping .git and node_modules.
export function packDir(dir, extra = {}) {
  const entries = {};
  const walk = rel => {
    for (const ent of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (['.git', 'node_modules'].includes(ent.name)) continue;
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(r);
      else entries[`package/${r}`] = fs.readFileSync(path.join(dir, r));
    }
  };
  walk('');
  for (const [k, v] of Object.entries(extra)) entries[`package/${k}`] = v;
  const sorted = Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b)));
  return tar.writeTgz(sorted, Date.UTC(2026, 11, 1) / 1000);
}

export function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n');
}
export function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// cosign sign-blob with a key gives a base64 ECDSA P-256 / SHA-256 signature
// over the blob; the Ed25519 fallback gives a plain Ed25519 signature. Node
// checks both against the public key, so verifying needs no container.
export function verifyBlob(blob, sigB64, pubPem) {
  const key = crypto.createPublicKey(pubPem);
  const alg = key.asymmetricKeyType === 'ed25519' ? null : 'sha256';
  try { return crypto.verify(alg, blob, key, Buffer.from(String(sigB64).trim(), 'base64')); } catch { return false; }
}

// Output helpers for the demo and the replays.
const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = code => s => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const color = { red: c('31'), green: c('32'), yellow: c('33'), cyan: c('36'), dim: c('2'), bold: c('1') };
