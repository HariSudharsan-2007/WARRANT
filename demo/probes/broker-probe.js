'use strict';
// First-party app code asking the broker for a ticket (run under the gate).
// Usage: node broker-probe.js <read|write|publish>
const client = require('../../shield/client');

const op = process.argv[2] || 'read';
const method = op === 'read' ? 'GET' : 'PUT';
client.brokeredFetch('http://localhost:4873/-/whoami', { operation: op, method }).then(
  r => console.log('PROBE ' + JSON.stringify({ ok: true, status: r.status, body: r.body.toString('utf8') })),
  e => console.log('PROBE ' + JSON.stringify({ ok: false, reason: e.reason || e.message })),
);
