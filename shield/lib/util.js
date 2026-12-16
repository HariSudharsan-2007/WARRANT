'use strict';
// Small helpers shared by the broker, the tripwire gateway and the client.

const crypto = require('crypto');
const http = require('http');
const { canonical } = require('../../ledger/ledger');

const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest('hex');
const b64u = buf => Buffer.from(buf).toString('base64url');
const fromB64u = s => Buffer.from(String(s), 'base64url');

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !/^[0-9a-f]*$/i.test(a + b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function readBody(req, limit = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('body too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req, limit) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw Object.assign(new Error('invalid JSON'), { status: 400 }); }
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

// Plain HTTP client that bypasses nothing: inside a gated process it is gated
// like any other code. One connection per request (agent: false): Node 22's global
// agent keeps sockets alive, and reusing one just as the server closes it gives
// ECONNRESET on an otherwise good request.
function request(url, { method = 'GET', headers = {}, body = null, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers, timeout, agent: false }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`timeout calling ${u.host}`)));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function postJson(url, obj, headers = {}) {
  const body = Buffer.from(JSON.stringify(obj));
  const r = await request(url, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': body.length, ...headers }, body });
  let json = null;
  try { json = JSON.parse(r.body.toString('utf8') || 'null'); } catch {}
  return { status: r.status, json, raw: r.body };
}

module.exports = { sha256, hmac, b64u, fromB64u, safeEqualHex, readBody, readJson, sendJson, request, postJson, canonical };
