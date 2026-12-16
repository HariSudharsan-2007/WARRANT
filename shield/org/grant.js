#!/usr/bin/env node
'use strict';
// Organisation-signed publish grants (Ed25519).
//
//   node shield/org/grant.js keygen <dir>
//       writes <dir>/org.key (private, keep it with the approvers) and
//       <dir>/org.pub.pem (give it to the broker: admin.js org-key-put)
//   node shield/org/grant.js sign --key <org.key> --tarball <x.tgz>
//       [--approver name]... [--ttl seconds] [--machine id]
//       prints a grant for exactly that tarball (package, version, sha256)
//
// In production the key would sit in an HSM or be replaced by keyless
// signing; in the test bed it is a local file under .warrant/org (gitignored).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { canonical, sha256 } = require('../lib/util');
const tar = require('../lib/tar');

function keygen(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(path.join(dir, 'org.key'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(path.join(dir, 'org.pub.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
  return { key: path.join(dir, 'org.key'), pub: path.join(dir, 'org.pub.pem') };
}

function sign({ keyPem, tarball, approvers = [], ttlSeconds = 3600, machine, now = Date.now() }) {
  const manifest = tar.packageJson(tarball);
  const payload = {
    type: 'publish-grant',
    package: manifest.name,
    version: manifest.version,
    sha256: sha256(tarball),
    approvers,
    machine: machine || undefined,
    iat: now,
    exp: now + ttlSeconds * 1000,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  if (!payload.machine) delete payload.machine;
  const sig = crypto.sign(null, Buffer.from(canonical(payload)), crypto.createPrivateKey(keyPem)).toString('base64');
  return { payload, sig };
}

module.exports = { keygen, sign };

if (require.main === module) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'keygen') {
    console.log(JSON.stringify(keygen(rest[0] || '.warrant/org'), null, 2));
  } else if (cmd === 'sign') {
    const opts = { approvers: [] };
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (a === '--key') opts.key = rest[++i];
      else if (a === '--tarball') opts.tarball = rest[++i];
      else if (a === '--approver') opts.approvers.push(rest[++i]);
      else if (a === '--ttl') opts.ttl = Number(rest[++i]);
      else if (a === '--machine') opts.machine = rest[++i];
    }
    if (!opts.key || !opts.tarball) { console.error('usage: sign --key org.key --tarball x.tgz [--approver name]...'); process.exit(2); }
    const g = sign({ keyPem: fs.readFileSync(opts.key, 'utf8'), tarball: fs.readFileSync(opts.tarball), approvers: opts.approvers, ttlSeconds: opts.ttl || 3600, machine: opts.machine });
    console.log(JSON.stringify(g, null, 2));
  } else {
    console.error('usage: node shield/org/grant.js keygen <dir> | sign --key k --tarball t [--approver a]');
    process.exit(2);
  }
}
