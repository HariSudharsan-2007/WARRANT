#!/usr/bin/env node
'use strict';
// Lite test bed: the same services as testbed/docker-compose.yml, as plain
// Node in one process, for machines where Docker is not available. No git
// forge: provenance comes from the fixture decisions, and scenarios that need
// git history (TRACE) need the Docker test bed.
//
//   node testbed/lite/stack.js        (Ctrl+C to stop)
//
// Same addresses as the Docker test bed, all on 127.0.0.1:
//   4873 registry (tripwire -> mini registry on 4874)
//   8080 / 8443 / 9443 test server
//   7700 broker data plane, 7701 broker admin plane
// State: .warrant/lite/ (registry, broker state, test server logs).
// WARRANT_LITE_HOST=::1 binds the public ports on IPv6 loopback instead, for
// running next to a Docker test bed that holds them on 127.0.0.1 ("localhost"
// resolves to ::1 first on Windows and most Linux systems).

const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..', '..');
const WARRANT = process.env.WARRANT_HOME || path.join(ROOT, '.warrant');
const LITE = path.join(WARRANT, 'lite');

process.env.DATA_DIR = path.join(LITE, 'testserver');
const HOST = process.env.WARRANT_LITE_HOST || '127.0.0.1';
process.env.LISTEN_HOST = HOST;

const { createRegistry } = require('./registry');
const { createBroker } = require('../../shield/broker/server');
const { createTripwire } = require('../../shield/decoy/tripwire');

async function main() {
  fs.mkdirSync(LITE, { recursive: true });
  require('../testserver/server.js');
  const H = HOST.includes(':') ? `[${HOST}]` : HOST;
  const registry = createRegistry({ dir: path.join(LITE, 'registry'), publicUrl: `http://${HOST === '127.0.0.1' ? 'localhost' : H}:4873` });
  await registry.listen(4874);
  const broker = createBroker({
    stateDir: path.join(LITE, 'broker-state'),
    home: WARRANT,
    upstreams: { 'localhost:4873': 'http://127.0.0.1:4874' },
  });
  await broker.listen(7700, 7701, HOST);
  const tripwire = createTripwire({
    routes: [{ name: 'registry', listen: 4873, upstream: 'http://127.0.0.1:4874' }],
    brokerUrl: `http://${H}:7700`,
    key: broker.keys.tripwire,
  });
  await tripwire.listen(HOST);
  console.log('[lite] test bed up: registry localhost:4873, broker localhost:7700, test server 8080/8443/9443 (no git forge)');
  const stop = async () => { await Promise.allSettled([tripwire.close(), broker.close(), registry.close()]); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch(e => { console.error('[lite] failed to start:', e.message); process.exit(1); });
