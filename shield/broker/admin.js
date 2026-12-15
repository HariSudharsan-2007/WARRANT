#!/usr/bin/env node
'use strict';
// Broker admin CLI. Runs next to the broker (in the test bed:
// `docker exec -i warrant-broker node shield/broker/admin.js ...`), reads the admin
// token from the broker's state and talks to the loopback-only admin plane.
// Secrets arrive on stdin, so they never sit in shell history or argv.
//
//   vault-put <name> <destination> [bearer|token|basic] [username]   (token on stdin)
//   org-key-put                                                       (PEM on stdin)
//   enroll <machine>
//   isolate <machine> [reason]
//   restore <machine>
//   status
//   scan                                                              (text on stdin)

const fs = require('fs');
const path = require('path');
const { postJson, request } = require('../lib/util');

const STATE = process.env.BROKER_STATE || path.join(process.cwd(), '.warrant', 'broker-state');
const PORT = Number(process.env.BROKER_ADMIN_PORT || 7701);

function stdin() {
  return new Promise(resolve => {
    if (process.stdin.isTTY) return resolve('');
    let s = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', d => (s += d));
    process.stdin.on('end', () => resolve(s));
  });
}

async function main([cmd, ...args]) {
  const keys = JSON.parse(fs.readFileSync(path.join(STATE, 'keys.json'), 'utf8'));
  const auth = { authorization: `Bearer ${keys.admin_token}` };
  const url = p => `http://127.0.0.1:${PORT}${p}`;
  const call = async (p, body) => {
    const r = await postJson(url(p), body, auth);
    if (r.status >= 300) throw new Error(`${p} -> ${r.status} ${JSON.stringify(r.json)}`);
    return r.json;
  };
  switch (cmd) {
    case 'vault-put': {
      const [name, destination, scheme = 'bearer', username] = args;
      const token = (await stdin()).trim();
      if (!name || !destination || !token) throw new Error('usage: vault-put <name> <destination> [scheme] [username] < token');
      return call('/admin/vault', { name, destination, scheme, username, token });
    }
    case 'org-key-put': return call('/admin/org-key', { pem: await stdin() });
    case 'enroll': return call('/admin/enroll', { machine: args[0] });
    case 'isolate': return call('/admin/isolate', { machine: args[0], reason: args.slice(1).join(' ') || 'manual' });
    case 'restore': return call('/admin/restore', { machine: args[0] });
    case 'scan': return call('/admin/scan', { text: await stdin() });
    case 'status': {
      const r = await request(url('/admin/status'), { headers: auth });
      return JSON.parse(r.body.toString('utf8'));
    }
    default:
      throw new Error('commands: vault-put, org-key-put, enroll, isolate, restore, scan, status');
  }
}

main(process.argv.slice(2)).then(
  out => { process.stdout.write(JSON.stringify(out, null, 2) + '\n'); },
  e => { process.stderr.write(`admin: ${e.message}\n`); process.exit(1); },
);
