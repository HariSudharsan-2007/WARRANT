'use strict';
// Reads files out of an npm tarball (.tgz) without dependencies. Enough for
// the broker to check that a publish grant matches the package.json inside
// the tarball it is asked to publish.

const zlib = require('zlib');

function readTgz(buf) {
  const tar = zlib.gunzipSync(buf);
  const files = new Map();
  let off = 0;
  let longName = null;
  while (off + 512 <= tar.length) {
    const header = tar.subarray(off, off + 512);
    if (header.every(b => b === 0)) break;
    const str = (s, e) => header.subarray(s, e).toString('utf8').replace(/\0.*$/s, '');
    let name = str(0, 100);
    const prefix = str(345, 500);
    if (prefix) name = `${prefix}/${name}`;
    const size = parseInt(str(124, 136).trim() || '0', 8);
    const type = String.fromCharCode(header[156] || 48);
    const data = tar.subarray(off + 512, off + 512 + size);
    if (type === 'L') longName = data.toString('utf8').replace(/\0.*$/s, '');
    else if (type === '0' || type === '\0') { files.set(longName || name, Buffer.from(data)); longName = null; }
    else longName = null;
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

function packageJson(buf) {
  const files = readTgz(buf);
  for (const [name, data] of files) {
    if (/^[^/]+\/package\.json$/.test(name)) return JSON.parse(data.toString('utf8'));
  }
  throw new Error('no package.json in tarball');
}

// Minimal ustar writer: { 'package/package.json': '...', ... } -> .tgz buffer.
// Used by tests and the demo to build tarballs without a tar binary.
function writeTgz(entries, mtime = 0) {
  const blocks = [];
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content));
    if (Buffer.byteLength(name) > 100) throw new Error(`tar name too long: ${name}`);
    const h = Buffer.alloc(512);
    const put = (s, off, len) => h.write(s, off, len, 'utf8');
    put(name, 0, 100);
    put('0000644\0', 100, 8);
    put('0000000\0', 108, 8);
    put('0000000\0', 116, 8);
    put(data.length.toString(8).padStart(11, '0') + '\0', 124, 12);
    put(Math.floor(mtime).toString(8).padStart(11, '0') + '\0', 136, 12);
    h.fill(0x20, 148, 156);
    put('0', 156, 1);
    put('ustar\0', 257, 6);
    put('00', 263, 2);
    let sum = 0;
    for (const b of h) sum += b;
    put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks));
}

module.exports = { readTgz, packageJson, writeTgz };
