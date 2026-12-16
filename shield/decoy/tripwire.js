'use strict';
// Tripwire gateway: a reverse proxy in front of the registry and the git host.
// Every credential presented to it (Authorization: Bearer / token / Basic,
// or ?token= / ?access_token=) is hashed and checked with the broker. A decoy
// gets the same 401 a wrong token would get, and the broker isolates the
// machine that decoy was minted for. Requests without credentials pass.
// If the broker cannot answer, credentialed requests fail closed (503).
//
// In production this role is played by the provider (registry or forge token
// scanning) or an organisation egress gateway; in the test bed it fronts
// Verdaccio and Gitea.
//
// Env:
//   TRIPWIRE_ROUTES   JSON [{ "name", "listen", "upstream" }]
//   BROKER_URL        http://broker:7700
//   TRIPWIRE_KEY_FILE file with the key the broker shares with the gateway

const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const { postJson } = require('../lib/util');

// Hop-by-hop headers describe one connection, not the message (RFC 9110
// 7.6.1). Passing the registry's "keep-alive: timeout=60" to clients made
// them reuse sockets this server had already closed after 5 s.
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'te', 'trailer', 'upgrade']);
function endToEnd(headers) {
  const drop = new Set(HOP);
  for (const t of String(headers.connection || '').split(',')) if (t.trim()) drop.add(t.trim().toLowerCase());
  const out = {};
  for (const [k, v] of Object.entries(headers)) if (!drop.has(k.toLowerCase())) out[k] = v;
  return out;
}

function credentialsIn(req) {
  const out = [];
  const h = String(req.headers.authorization || '');
  const m = /^(Bearer|token)\s+(.+)$/i.exec(h);
  if (m) out.push(m[2].trim());
  const b = /^Basic\s+(.+)$/i.exec(h);
  if (b) {
    const dec = Buffer.from(b[1], 'base64').toString('utf8');
    const i = dec.indexOf(':');
    if (i >= 0) { out.push(dec.slice(i + 1)); out.push(dec.slice(0, i)); }
  }
  try {
    const url = new URL(req.url, 'http://x');
    for (const k of ['token', 'access_token']) if (url.searchParams.get(k)) out.push(url.searchParams.get(k));
  } catch {}
  return [...new Set(out.filter(s => s && s.length >= 8))];
}

function createTripwire({ routes, brokerUrl, key, quiet = false, cacheMs = 60000 }) {
  const cache = new Map(); // sha256 -> { decoy, until }
  const log = (...a) => { if (!quiet) console.log('[tripwire]', ...a); };
  const stats = { checked: 0, fired: 0, passed: 0, failedClosed: 0 };

  async function isDecoy(hash, info) {
    const c = cache.get(hash);
    if (c && c.until > Date.now() && !c.decoy) return false;
    const r = await postJson(`${brokerUrl}/v1/tripwire/check`, { sha256: hash, ...info }, { 'x-tripwire-key': key });
    if (r.status !== 200 || !r.json) throw new Error(`broker answered ${r.status}`);
    cache.set(hash, { decoy: !!r.json.decoy, until: Date.now() + cacheMs });
    return !!r.json.decoy;
  }

  function serverFor(route) {
    const up = new URL(route.upstream);
    return http.createServer(async (req, res) => {
      const creds = credentialsIn(req);
      if (creds.length) {
        stats.checked++;
        const info = { where: route.name, method: req.method, path: req.url.split('?')[0], remote: req.socket.remoteAddress };
        try {
          for (const cred of creds) {
            const hash = crypto.createHash('sha256').update(cred).digest('hex');
            if (await isDecoy(hash, info)) {
              stats.fired++;
              log(`decoy credential used at ${route.name}: ${req.method} ${info.path} -> 401, machine isolated`);
              req.resume();
              if (route.name === 'git') res.writeHead(401, { 'www-authenticate': 'Basic realm="Gitea"', 'content-type': 'text/plain' });
              else res.writeHead(401, { 'content-type': 'application/json' });
              return res.end(route.name === 'git' ? 'Unauthorized\n' : JSON.stringify({ error: 'bad username/password, access denied' }));
            }
          }
        } catch (e) {
          stats.failedClosed++;
          log(`broker unavailable (${e.message}); refusing credentialed request`);
          req.resume();
          res.writeHead(503, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ error: 'credential check unavailable' }));
        }
      }
      stats.passed++;
      const headers = { ...endToEnd(req.headers), 'x-forwarded-host': req.headers.host || '', 'x-forwarded-proto': 'http' };
      const preq = http.request({ hostname: up.hostname, port: up.port || 80, path: req.url, method: req.method, headers, agent: false }, pres => { // new connection each time (see shield/lib/util.js)
        res.writeHead(pres.statusCode, endToEnd(pres.headers));
        pres.pipe(res);
      });
      preq.on('error', e => {
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'upstream unreachable', reason: e.message }));
      });
      req.pipe(preq);
    });
  }

  const servers = routes.map(r => ({ route: r, server: serverFor(r) }));
  return {
    stats,
    servers,
    async listen(host = '0.0.0.0') {
      for (const s of servers) await new Promise(r => s.server.listen(s.route.listen, host, r));
      return servers.map(s => ({ name: s.route.name, port: s.server.address().port }));
    },
    close() { return Promise.all(servers.map(s => new Promise(r => s.server.close(r)))); },
  };
}

module.exports = { createTripwire, credentialsIn };

if (require.main === module) {
  const routes = JSON.parse(process.env.TRIPWIRE_ROUTES || '[]');
  const brokerUrl = process.env.BROKER_URL || 'http://broker:7700';
  const keyFile = process.env.TRIPWIRE_KEY_FILE || '/shared/tripwire.key';
  const start = () => {
    let key;
    try { key = fs.readFileSync(keyFile, 'utf8').trim(); } catch { console.log('[tripwire] waiting for the broker key...'); return setTimeout(start, 1000); }
    const t = createTripwire({ routes, brokerUrl, key });
    t.listen().then(ls => console.log(`[tripwire] watching ${ls.map(l => `${l.name}:${l.port}`).join(', ')} via ${brokerUrl}`));
  };
  start();
}
