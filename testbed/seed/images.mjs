#!/usr/bin/env node
// Offline copy of the test bed images, for a venue with a slow network.
//   node testbed/seed/images.mjs save   -> .warrant/images/warrant-images.tar
//   node testbed/seed/images.mjs load
import fs from 'node:fs';
import path from 'node:path';
import { WARRANT, sh } from '../lib/testbed.mjs';

const IMAGES = ['verdaccio/verdaccio:6', 'gitea/gitea:1.22', 'node:22-alpine', 'ghcr.io/sigstore/cosign/cosign:v2.4.1'];
const file = path.join(WARRANT, 'images', 'warrant-images.tar');
const cmd = process.argv[2];
if (cmd === 'save') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const i of IMAGES) sh('docker', ['pull', i], { timeout: 900000 });
  sh('docker', ['save', '-o', file, ...IMAGES], { timeout: 900000 });
  console.log(`saved ${IMAGES.length} images to ${path.relative(process.cwd(), file)} (${Math.round(fs.statSync(file).size / 1e6)} MB)`);
} else if (cmd === 'load') {
  sh('docker', ['load', '-i', file], { timeout: 900000 });
  console.log('images loaded');
} else {
  console.log('usage: node testbed/seed/images.mjs save|load');
  process.exit(1);
}
