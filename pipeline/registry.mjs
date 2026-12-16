// Fetching package versions from an npm registry (the test bed's Verdaccio or the public
// registry) for TRACE: version metadata, the tarball (integrity checked) and unpacking it.
// Nothing fetched here is ever run: TRACE only parses it.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import nodeHttp from 'node:http';
import nodeHttps from 'node:https';
import { createRequire } from 'node:module';

const { readTgz } = createRequire(import.meta.url)('../shield/lib/tar.js');

export const NPM = 'https://registry.npmjs.org';
const MAX_BYTES = 200 * 1024 * 1024;

// GET with redirects; a fresh connection per request (keep-alive reuse caused ECONNRESET
// through the test bed's tripwire proxy).
export function get(url, { accept, timeout = 60000, redirects = 5 } = {}) {
  const u = new URL(url);
  const lib = u.protocol === 'https:' ? nodeHttps : nodeHttp;
  return new Promise((resolve, reject) => {
    const req = lib.request(u, { method: 'GET', agent: false, timeout, headers: { 'user-agent': 'warrant-check-update', ...(accept ? { accept } : {}) } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        resolve(get(new URL(res.headers.location, u).href, { accept, timeout, redirects: redirects - 1 }));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => { size += c.length; if (size > MAX_BYTES) req.destroy(new Error('response too large')); else chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode, buffer: Buffer.concat(chunks), headers: res.headers }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', (e) => reject(new Error(`GET ${url}: ${e.code || ''} ${e.message}`.replace(/\s+/g, ' ').trim())));
    req.end();
  });
}

const json = (r) => { try { return JSON.parse(r.buffer.toString('utf8')); } catch { return null; } };
const encodeName = (name) => name.replace('/', '%2f');

// The manifest of one version, or null if the registry does not have it.
// Tries the per-version document first (small), then the whole packument.
export async function versionManifest(registry, name, version) {
  const base = registry.replace(/\/$/, '');
  const one = await get(`${base}/${encodeName(name)}/${encodeURIComponent(version)}`, { accept: 'application/json' });
  if (one.status === 200) { const m = json(one); if (m && m.version === version) return m; }
  const doc = await get(`${base}/${encodeName(name)}`, { accept: 'application/json' });
  if (doc.status === 404) return null;
  if (doc.status !== 200) throw new Error(`${base}: ${name} -> HTTP ${doc.status}`);
  const d = json(doc);
  return (d && d.versions && d.versions[version]) || null;
}

// Does this registry answer at all? (the test bed may not be running)
export async function reachable(registry) {
  try { const r = await get(`${registry.replace(/\/$/, '')}/-/ping`, { timeout: 3000 }); return r.status < 500; } catch { return false; }
}

// Check the tarball against the manifest's integrity (sha512 etc.) or legacy shasum.
export function checkIntegrity(buf, dist = {}) {
  for (const entry of String(dist.integrity || '').split(/\s+/).filter(Boolean)) {
    const [algo, want] = [entry.slice(0, entry.indexOf('-')), entry.slice(entry.indexOf('-') + 1)];
    if (!['sha512', 'sha384', 'sha256', 'sha1'].includes(algo)) continue;
    return { ok: crypto.createHash(algo).update(buf).digest('base64') === want, algo };
  }
  if (dist.shasum) return { ok: crypto.createHash('sha1').update(buf).digest('hex') === dist.shasum, algo: 'sha1 (shasum)' };
  return { ok: null, algo: 'none published' };
}

// Download a version's tarball. Tarball URLs carry the address the registry was published
// under; if that does not answer (a container name, a different port), ask the registry
// itself for the same path. The integrity check makes the source irrelevant.
export async function fetchTarball(registry, manifest) {
  const url = manifest && manifest.dist && manifest.dist.tarball;
  if (!url) throw new Error(`${manifest && manifest.name}@${manifest && manifest.version}: no tarball in the registry metadata`);
  let r;
  try { r = await get(url); } catch { r = null; }
  if (!r || r.status !== 200) {
    const u = new URL(url), reg = new URL(registry);
    u.protocol = reg.protocol; u.host = reg.host;
    r = await get(u.href);
  }
  if (r.status !== 200) throw new Error(`${manifest.name}@${manifest.version}: tarball download failed (HTTP ${r.status})`);
  const integrity = checkIntegrity(r.buffer, manifest.dist);
  if (integrity.ok === false) throw new Error(`${manifest.name}@${manifest.version}: tarball does not match the registry's ${integrity.algo} integrity`);
  return { buffer: r.buffer, integrity };
}

// Unpack a .tgz into dst, dropping the top folder ("package/"); entries that would leave
// dst are skipped. Returns the number of files written.
export function unpackTgz(buf, dst) {
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  let n = 0;
  for (const [entry, data] of readTgz(buf)) {
    const rel = entry.replace(/^[^/]+\//, '');
    if (!rel || path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.split(/[\\/]/).includes('..')) continue;
    fs.mkdirSync(path.dirname(path.join(dst, rel)), { recursive: true });
    fs.writeFileSync(path.join(dst, rel), data);
    n++;
  }
  return n;
}
