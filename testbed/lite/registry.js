'use strict';
// Minimal npm registry for the lite test bed (no Docker). Enough of the
// registry API for npm install, npm login and publishing: packuments,
// tarballs, users and tokens, whoami, search, ping. Publish rules mirror
// testbed/verdaccio/config.yaml. State is kept in a directory so it survives
// restarts. Local use only; binds to 127.0.0.1.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const RULES = [
  [/^@acme\//, ['acme-ci', 'acme-dev']],
  [/^@(w2|w3|wt)\//, ['publisher']],
  [/./, null], // anyone logged in
];

function createRegistry({ dir, publicUrl = 'http://localhost:4873' }) {
  fs.mkdirSync(path.join(dir, 'tarballs'), { recursive: true });
  const dbFile = path.join(dir, 'registry.json');
  let db = { users: {}, tokens: {}, packages: {} };
  try { db = JSON.parse(fs.readFileSync(dbFile, 'utf8')); } catch {}
  const save = () => { const t = `${dbFile}.tmp`; fs.writeFileSync(t, JSON.stringify(db)); fs.renameSync(t, dbFile); };
  const hash = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');

  function send(res, status, obj) {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': body.length });
    res.end(body);
  }
  function userOf(req) {
    const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
    return m ? db.tokens[m[1].trim()] || null : null;
  }
  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let n = 0;
      req.on('data', c => { n += c.length; if (n > 50e6) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      const p = decodeURIComponent(url.pathname);
      if (p === '/-/ping') return send(res, 200, {});
      if (p === '/-/whoami') { const u = userOf(req); return u ? send(res, 200, { username: u }) : send(res, 401, { error: 'unauthorized' }); }
      if (p.startsWith('/-/user/org.couchdb.user:') && req.method === 'PUT') {
        const name = p.slice('/-/user/org.couchdb.user:'.length);
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const u = db.users[name];
        if (u && u.hash !== hash(String(body.password), u.salt)) return send(res, 401, { error: 'bad username/password, access denied' });
        if (!u) { const salt = crypto.randomBytes(8).toString('hex'); db.users[name] = { salt, hash: hash(String(body.password), salt) }; }
        const token = crypto.randomBytes(24).toString('base64url');
        db.tokens[token] = name;
        save();
        return send(res, 201, { ok: `you are authenticated as '${name}'`, token });
      }
      if (p === '/-/v1/search') {
        const text = url.searchParams.get('text') || '';
        const size = Number(url.searchParams.get('size') || 20);
        const objects = Object.keys(db.packages).filter(n => n.includes(text)).slice(0, size)
          .map(n => ({ package: { name: n, version: db.packages[n]['dist-tags'].latest } }));
        return send(res, 200, { objects, total: objects.length, time: new Date().toUTCString() });
      }
      const tgz = /^\/(.+)\/-\/([^/]+\.tgz)$/.exec(p);
      if (tgz && req.method === 'GET') {
        const file = path.join(dir, 'tarballs', `${tgz[1].replace('/', '__')}__${tgz[2]}`);
        if (!fs.existsSync(file)) return send(res, 404, { error: 'not found' });
        const data = fs.readFileSync(file);
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': data.length });
        return res.end(data);
      }
      const name = p.slice(1);
      if (!/^(@[^/]+\/)?[^/@]+$/.test(name)) return send(res, 404, { error: 'not found' });
      if (req.method === 'GET') {
        const doc = db.packages[name];
        return doc ? send(res, 200, doc) : send(res, 404, { error: 'not found' });
      }
      if (req.method === 'PUT') {
        const user = userOf(req);
        if (!user) return send(res, 401, { error: 'authorization required to publish' });
        const allowed = RULES.find(([re]) => re.test(name))[1];
        if (allowed && !allowed.includes(user)) return send(res, 403, { error: `user ${user} is not allowed to publish package ${name}` });
        const doc = JSON.parse((await readBody(req)).toString('utf8'));
        const cur = db.packages[name] || { _id: name, name, 'dist-tags': {}, versions: {}, time: {} };
        for (const [v, meta] of Object.entries(doc.versions || {})) {
          if (cur.versions[v]) return send(res, 409, { error: 'this package is already present' });
          const file = `${name.split('/').pop()}-${v}.tgz`;
          const att = (doc._attachments || {})[file] || Object.values(doc._attachments || {})[0];
          if (!att) return send(res, 400, { error: 'tarball missing' });
          fs.writeFileSync(path.join(dir, 'tarballs', `${name.replace('/', '__')}__${file}`), Buffer.from(att.data, 'base64'));
          cur.versions[v] = { ...meta, dist: { ...meta.dist, tarball: `${publicUrl}/${name}/-/${file}` }, _npmUser: { name: user } };
          cur.time[v] = new Date().toISOString();
        }
        Object.assign(cur['dist-tags'], doc['dist-tags'] || {});
        db.packages[name] = cur;
        save();
        return send(res, 201, { ok: 'created new package', success: true });
      }
      return send(res, 405, { error: 'method not allowed' });
    } catch (e) {
      return send(res, 500, { error: e.message });
    }
  });
  return {
    server,
    listen: (port, host = '127.0.0.1') => new Promise(r => server.listen(port, host, () => r(server.address().port))),
    close: () => new Promise(r => server.close(r)),
  };
}

module.exports = { createRegistry };
