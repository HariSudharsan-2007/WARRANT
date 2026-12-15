'use strict';
// Builds the document npm sends on `npm publish` (PUT /<name>), so the broker
// and the test bed seed can publish a tarball without the npm CLI.

const crypto = require('crypto');
const tar = require('./tar');

function publishDocument(tarball, { registryUrl, tag = 'latest', manifest } = {}) {
  const m = manifest || tar.packageJson(tarball);
  const base = m.name.startsWith('@') ? m.name.split('/')[1] : m.name;
  const file = `${base}-${m.version}.tgz`;
  const reg = String(registryUrl || 'http://localhost:4873').replace(/\/$/, '');
  return {
    _id: m.name,
    name: m.name,
    description: m.description || '',
    'dist-tags': { [tag]: m.version },
    versions: {
      [m.version]: {
        ...m,
        _id: `${m.name}@${m.version}`,
        dist: {
          shasum: crypto.createHash('sha1').update(tarball).digest('hex'),
          integrity: 'sha512-' + crypto.createHash('sha512').update(tarball).digest('base64'),
          tarball: `${reg}/${m.name}/-/${file}`,
        },
      },
    },
    _attachments: { [file]: { content_type: 'application/octet-stream', data: tarball.toString('base64'), length: tarball.length } },
  };
}

const encodeName = name => name.replace('/', '%2f');

module.exports = { publishDocument, encodeName };
