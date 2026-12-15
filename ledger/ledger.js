'use strict';
// Append-only, hash-chained ledger (ledger.jsonl).
//
// One JSON object per line. Every entry carries:
//   seq        position in the chain, starting at 1
//   at         ISO time the entry was appended
//   prev_hash  hash of the previous entry ("0" x 64 for the first)
//   hash       sha256 of the canonical JSON of the entry without `hash`
// Editing, deleting or reordering any line breaks every later hash, so
// `verify` shows where tampering happened. Recomputing the whole chain is
// caught by comparing against a checkpoint kept elsewhere (the broker keeps
// one, see shield/broker); Rekor anchoring is future work.
//
// Writers:
//   append(event)  appends one entry under a lock file (single host).
//   spool(event)   writes the event to a per-process spool file without a
//                  lock; a single ingester (the broker, or `ingest`) moves
//                  spooled events into the chain. GUARD uses this, so a
//                  denial is recorded synchronously even when the broker is
//                  down.
//
// CLI:
//   node ledger/ledger.js verify [ledger.jsonl]
//   node ledger/ledger.js ingest [spool-dir] [ledger.jsonl]
//   node ledger/ledger.js tail [n] [ledger.jsonl]
//
// Uses Node built-ins only.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const GENESIS = '0'.repeat(64);

// Keep references to the real fs functions: GUARD patches fs exports, and the
// ledger must never be blocked or recorded by its own gate.
const real = {
  openSync: fs.openSync,
  closeSync: fs.closeSync,
  writeSync: fs.writeSync,
  readSync: fs.readSync,
  fstatSync: fs.fstatSync,
  statSync: fs.statSync,
  existsSync: fs.existsSync,
  mkdirSync: fs.mkdirSync,
  readFileSync: fs.readFileSync,
  writeFileSync: fs.writeFileSync,
  appendFileSync: fs.appendFileSync,
  unlinkSync: fs.unlinkSync,
  readdirSync: fs.readdirSync,
  renameSync: fs.renameSync,
};

function defaultHome() {
  return process.env.WARRANT_HOME || path.join(process.cwd(), '.warrant');
}
function defaultLedger() {
  return process.env.WARRANT_LEDGER || path.join(defaultHome(), 'ledger.jsonl');
}
function defaultSpool() {
  return process.env.WARRANT_SPOOL || path.join(defaultHome(), 'spool');
}

function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v === undefined ? null : v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  return '{' + Object.keys(v)
    .filter(k => v[k] !== undefined)
    .sort()
    .map(k => JSON.stringify(k) + ':' + canonical(v[k]))
    .join(',') + '}';
}

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function hashOf(entry) {
  const { hash, ...rest } = entry;
  return sha256(canonical(rest));
}

const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
function sleepMs(ms) { Atomics.wait(sleepBuf, 0, 0, ms); }

function withLock(file, fn) {
  const lock = file + '.lock';
  const deadline = Date.now() + 10000;
  for (;;) {
    try {
      const fd = real.openSync(lock, 'wx');
      real.writeSync(fd, String(process.pid));
      real.closeSync(fd);
      break;
    } catch (e) {
      // Windows reports EPERM/EACCES while another process is deleting the lock
      if (e.code !== 'EEXIST' && e.code !== 'EPERM' && e.code !== 'EACCES') throw e;
      try {
        // A lock older than 5 s belongs to a writer that died mid-append.
        if (Date.now() - real.statSync(lock).mtimeMs > 5000) real.unlinkSync(lock);
      } catch {}
      if (Date.now() > deadline) throw new Error(`ledger lock busy: ${lock}`);
      sleepMs(5);
    }
  }
  try { return fn(); } finally { try { real.unlinkSync(lock); } catch {} }
}

// Read the last non-empty line without loading the whole file.
function lastLine(file) {
  if (!real.existsSync(file)) return null;
  const fd = real.openSync(file, 'r');
  try {
    const size = real.fstatSync(fd).size;
    if (size === 0) return null;
    let pos = size;
    let tail = '';
    const chunk = Buffer.alloc(8192);
    while (pos > 0) {
      const len = Math.min(chunk.length, pos);
      pos -= len;
      real.readSync(fd, chunk, 0, len, pos);
      tail = chunk.toString('utf8', 0, len) + tail;
      const trimmed = tail.replace(/\s+$/, '');
      const nl = trimmed.lastIndexOf('\n');
      if (nl >= 0) return trimmed.slice(nl + 1);
      if (pos === 0) return trimmed || null;
    }
    return null;
  } finally {
    real.closeSync(fd);
  }
}

function headOf(file) {
  const line = lastLine(file);
  if (!line) return { seq: 0, hash: GENESIS };
  const e = JSON.parse(line);
  return { seq: e.seq, hash: e.hash };
}

// Caller holds the lock.
function appendLocked(events, file) {
  let { seq, hash } = headOf(file);
  const out = [];
  let text = '';
  for (const ev of events) {
    const entry = { ...ev, seq: seq + 1, at: ev.at || new Date().toISOString(), prev_hash: hash };
    delete entry.hash;
    entry.hash = hashOf(entry);
    seq = entry.seq;
    hash = entry.hash;
    text += JSON.stringify(entry) + '\n';
    out.push(entry);
  }
  if (text) real.appendFileSync(file, text);
  return out;
}

function appendMany(events, opts = {}) {
  const file = opts.file || defaultLedger();
  real.mkdirSync(path.dirname(file), { recursive: true });
  return withLock(file, () => appendLocked(events, file));
}

function append(event, opts = {}) {
  return appendMany([event], opts)[0];
}

// Spool: one file per process, append-only, no lock needed.
const spoolFiles = new Map();
function spool(event, opts = {}) {
  const dir = path.resolve(opts.dir || defaultSpool());
  let f = spoolFiles.get(dir);
  if (!f) {
    real.mkdirSync(dir, { recursive: true });
    f = path.join(dir, `${os.hostname()}-${process.pid}-${Date.now()}.jsonl`);
    spoolFiles.set(dir, f);
  }
  real.appendFileSync(f, JSON.stringify({ ...event, spooled_at: new Date().toISOString() }) + '\n');
  return f;
}

// Move spooled events into the chain. Offsets are remembered per file, so a
// spool file that is still being written is picked up where it left off.
// The whole read-offsets, append, write-offsets step runs under the ledger
// lock, so two ingesters on the same spool never append an event twice.
function ingest(opts = {}) {
  const dir = opts.spool || defaultSpool();
  const file = opts.file || defaultLedger();
  if (!real.existsSync(dir)) return 0;
  real.mkdirSync(path.dirname(file), { recursive: true });
  return withLock(file, () => ingestLocked(dir, file));
}

function ingestLocked(dir, file) {
  const offFile = path.join(dir, '.offsets.json');
  let offsets = {};
  if (real.existsSync(offFile)) offsets = JSON.parse(real.readFileSync(offFile, 'utf8')); // corrupt: stop, never re-ingest from 0
  const names = real.readdirSync(dir).filter(n => n.endsWith('.jsonl')).sort();
  const batch = [];
  for (const n of names) {
    const p = path.join(dir, n);
    const buf = real.readFileSync(p);
    const from = offsets[n] || 0;
    if (buf.length <= from) continue;
    const text = buf.subarray(from).toString('utf8');
    const end = text.lastIndexOf('\n');
    if (end < 0) continue; // partial line; wait for the writer
    for (const line of text.slice(0, end).split('\n')) {
      if (!line.trim()) continue;
      try { batch.push({ ...JSON.parse(line), spool: n }); } catch { batch.push({ type: 'spool.unparsable', spool: n }); }
    }
    offsets[n] = from + Buffer.byteLength(text.slice(0, end + 1));
  }
  if (batch.length) {
    batch.sort((a, b) => String(a.spooled_at || '').localeCompare(String(b.spooled_at || '')));
    appendLocked(batch, file);
  }
  const tmp = `${offFile}.${process.pid}.tmp`;
  real.writeFileSync(tmp, JSON.stringify(offsets));
  real.renameSync(tmp, offFile);
  return batch.length;
}

function read(file = defaultLedger()) {
  if (!real.existsSync(file)) return [];
  return real.readFileSync(file, 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l));
}

// Returns { ok, count, head, error?, line? }. With `checkpoint` ({seq, hash}
// from a store the host cannot write), also detects a fully recomputed chain.
function verify(file = defaultLedger(), checkpoint = null) {
  if (!real.existsSync(file)) return { ok: true, count: 0, head: { seq: 0, hash: GENESIS } };
  const lines = real.readFileSync(file, 'utf8').split('\n');
  let prev = GENESIS;
  let count = 0;
  let bySeq = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    let e;
    try { e = JSON.parse(raw); } catch { return { ok: false, count, line: i + 1, error: 'not JSON' }; }
    count++;
    if (e.seq !== count) return { ok: false, count, line: i + 1, error: `seq ${e.seq}, expected ${count}` };
    if (e.prev_hash !== prev) return { ok: false, count, line: i + 1, error: 'prev_hash does not match the previous entry' };
    if (hashOf(e) !== e.hash) return { ok: false, count, line: i + 1, error: 'hash does not match the entry (edited?)' };
    if (checkpoint && e.seq === checkpoint.seq) bySeq = e.hash;
    prev = e.hash;
  }
  if (checkpoint && checkpoint.seq > 0) {
    if (bySeq === null) return { ok: false, count, error: `ledger is shorter than the checkpoint (seq ${checkpoint.seq})` };
    if (bySeq !== checkpoint.hash) return { ok: false, count, error: `entry ${checkpoint.seq} differs from the checkpoint (chain rewritten?)` };
  }
  return { ok: true, count, head: { seq: count, hash: prev } };
}

module.exports = { append, appendMany, spool, ingest, verify, read, headOf, hashOf, canonical, sha256, GENESIS, defaultLedger, defaultSpool };

if (require.main === module) {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === 'verify') {
    const r = verify(a || defaultLedger());
    console.log(r.ok ? `ledger OK: ${r.count} entries, head ${r.head.hash.slice(0, 16)}` : `ledger BROKEN at line ${r.line ?? '-'}: ${r.error}`);
    process.exit(r.ok ? 0 : 1);
  } else if (cmd === 'ingest') {
    const n = ingest({ spool: a || defaultSpool(), file: b || defaultLedger() });
    console.log(`ingested ${n} spooled events`);
  } else if (cmd === 'tail') {
    const n = Number(a) || 10;
    for (const e of read(b || defaultLedger()).slice(-n)) console.log(JSON.stringify(e));
  } else {
    console.log('usage: node ledger/ledger.js verify|ingest|tail ...');
    process.exit(2);
  }
}
