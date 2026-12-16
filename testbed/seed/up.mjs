#!/usr/bin/env node
// Starts the test bed. Creates .warrant/ first (the broker writes the ledger
// there) and, on Linux and macOS, runs the broker as the current user so the
// files it writes stay yours.
import fs from 'node:fs';
import { WARRANT, COMPOSE, sh } from '../lib/testbed.mjs';

fs.mkdirSync(WARRANT, { recursive: true });
const env = { ...process.env };
if (process.platform !== 'win32') { env.WARRANT_UID = String(process.getuid()); env.WARRANT_GID = String(process.getgid()); }
console.log('starting the test bed (first run pulls images)...');
sh('docker', ['compose', '-f', COMPOSE, 'up', '-d', '--wait'], { env, timeout: 900000 });
console.log('test bed is up: registry localhost:4873, git localhost:3000, broker localhost:7700, test server 8080/8443/9443');
