'use strict';
// Broker client for code that legitimately needs a credential. It never sees
// the credential: it gets a scoped ticket and the broker makes the call.
//
//   const shield = require('<repo>/shield/client');
//   const r = await shield.brokeredFetch('http://localhost:4873/-/whoami', { operation: 'read' });
//
// Works only inside a process with the runtime gate loaded: the gate signs a
// claim naming the packages that made the request (process.warrant.attest).

// No dependencies on the rest of the repo, so the file can be vendored into a
// package (the test bed's @acme/release-tool does this).
const fs = require('fs');
const http = require('http');

function postJson(url, obj) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const body = Buffer.from(JSON.stringify(obj));
    const req = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST', timeout: 30000, agent: false, // no keep-alive reuse races
      headers: { 'content-type': 'application/json', 'content-length': body.length },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); } catch {}
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('broker timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

const BROKER = () => (process.env.WARRANT_BROKER_URL || 'http://localhost:7700').replace(/\/$/, '');

class BrokerDenied extends Error {
  constructor(reason, status) {
    super(`WARRANT broker denied: ${reason}`);
    this.code = 'EWARRANT_BROKER_DENIED';
    this.reason = reason;
    this.status = status;
  }
}

function destinationOf(url) {
  const u = new URL(url);
  const port = u.port || (u.protocol === 'https:' ? 443 : 80);
  const host = ['127.0.0.1', '::1', '[::1]'].includes(u.hostname) ? 'localhost' : u.hostname;
  return `${host}:${port}`;
}

async function requestTicket(destination, operation = 'read') {
  if (!process.warrant || typeof process.warrant.attest !== 'function') {
    throw new BrokerDenied('the runtime gate is not loaded in this process', 0);
  }
  const claim = process.warrant.attest(destination, operation);
  const r = await postJson(`${BROKER()}/v1/ticket`, claim);
  if (r.status !== 200) throw new BrokerDenied((r.json && r.json.reason) || `status ${r.status}`, r.status);
  return r.json;
}

async function forward(ticket, { method = 'GET', path = '/', headers = {}, body = null } = {}) {
  const r = await postJson(`${BROKER()}/v1/forward`, {
    ticket, method, path, headers, body_b64: body ? Buffer.from(body).toString('base64') : undefined,
  });
  if (r.status !== 200) throw new BrokerDenied((r.json && r.json.reason) || `status ${r.status}`, r.status);
  return { status: r.json.status, headers: r.json.headers, body: Buffer.from(r.json.body_b64 || '', 'base64') };
}

async function brokeredFetch(url, { method = 'GET', operation, headers, body } = {}) {
  const u = new URL(url);
  const op = operation || (['GET', 'HEAD'].includes(method.toUpperCase()) ? 'read' : 'write');
  const { ticket } = await requestTicket(destinationOf(url), op);
  return forward(ticket, { method, path: u.pathname + u.search, headers, body });
}

// grant: output of shield/org/grant.js sign; tarball: path or Buffer
async function publish(grant, tarball, { tag } = {}) {
  const buf = Buffer.isBuffer(tarball) ? tarball : fs.readFileSync(tarball);
  const r = await postJson(`${BROKER()}/v1/publish`, { grant, tarball_b64: buf.toString('base64'), tag });
  if (r.status !== 200) throw new BrokerDenied((r.json && r.json.reason) || `status ${r.status}`, r.status);
  return r.json;
}

module.exports = { requestTicket, forward, brokeredFetch, publish, destinationOf, BrokerDenied };
