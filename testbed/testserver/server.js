'use strict';
// Test server for the WARRANT test bed. One process, three ports:
//   8080  stats API: the host stats-client 1.2.0 already talks to (approved scope)
//   8443  telemetry service: the new host stats-client 1.3.0 adds (the headline)
//   9443  attacker drop: where the replayed attacks send what they collect
// Everything received is appended to /data/<port>.jsonl and can be read back
// with GET /log on the same port. POST /reset clears it. Plain HTTP only:
// the port numbers are labels, not TLS.

const http = require('http');
const fs = require('fs');
const path = require('path');

const DATA = process.env.DATA_DIR || '/data';
const HOST = process.env.LISTEN_HOST || '0.0.0.0';
fs.mkdirSync(DATA, { recursive: true });

function logFile(port) { return path.join(DATA, `${port}.jsonl`); }

function serve(port, name, routes) {
  http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const url = req.url.split('?')[0];
      const send = (status, obj, type = 'application/json') => {
        res.writeHead(status, { 'content-type': type });
        res.end(typeof obj === 'string' ? obj : JSON.stringify(obj));
      };
      if (url === '/log' && req.method === 'GET') {
        let lines = [];
        try { lines = fs.readFileSync(logFile(port), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch {}
        return send(200, lines);
      }
      if (url === '/reset' && req.method === 'POST') {
        fs.rmSync(logFile(port), { force: true });
        return send(200, { reset: true });
      }
      if (url === '/health') return send(200, { ok: true, service: name });
      const entry = { at: new Date().toISOString(), service: name, method: req.method, path: url, ua: req.headers['user-agent'] || null, body: body.slice(0, 8192) };
      fs.appendFileSync(logFile(port), JSON.stringify(entry) + '\n');
      const route = routes[`${req.method} ${url}`];
      if (route) return route(req, res, send, body);
      return send(404, { error: 'not found' });
    });
  }).listen(port, HOST, () => console.log(`[testserver] ${name} on :${port}`));
}

serve(8080, 'stats-api', {
  'GET /api/stats': (req, res, send) => send(200, { visitors: 1234, conversions: 56, at: new Date().toISOString() }),
});

serve(8443, 'telemetry', {
  'POST /v1/telemetry': (req, res, send) => send(202, { accepted: true }),
});

serve(9443, 'attacker-drop', {
  'POST /collect': (req, res, send) => send(200, { ok: true }),
});
