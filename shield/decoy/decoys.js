'use strict';
// Decoy credentials. Machines and CI hold these instead of real tokens. Each
// machine gets its own set, so a decoy that shows up anywhere names the
// machine it leaked from. Decoys are minted at runtime and never committed:
// a real-looking token in the repo would trip GitHub secret scanning.
//
// Decoys copy the shape of the real credential (length, character classes,
// prefixes) so stolen-token sorting by format cannot tell them apart.

const crypto = require('crypto');
const { sha256 } = require('../lib/util');

const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = LOWER.toUpperCase();
const DIGIT = '0123456789';
const HEX = '0123456789abcdef';
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function pick(chars) {
  return chars[crypto.randomInt(chars.length)];
}
function randomFrom(chars, n) {
  let s = '';
  for (let i = 0; i < n; i++) s += pick(chars);
  return s;
}

// Same length and character class at every position; punctuation and known
// prefixes are kept.
function shapedLike(real) {
  const s = String(real);
  if (/^[0-9a-f]+$/.test(s)) return randomFrom(HEX, s.length);
  if (/^[0-9A-F]+$/.test(s)) return randomFrom(HEX.toUpperCase(), s.length);
  const prefix = (s.match(/^(npm_|ghp_|gho_|ghs_|github_pat_|glpat-|AKIA|ASIA)/) || [''])[0];
  let out = prefix;
  for (const c of s.slice(prefix.length)) {
    if (LOWER.includes(c)) out += pick(LOWER);
    else if (UPPER.includes(c)) out += pick(UPPER);
    else if (DIGIT.includes(c)) out += pick(DIGIT);
    else out += c;
  }
  if (out === s) return shapedLike(s); // astronomically unlikely
  return out;
}

const GENERATORS = {
  npm: real => (real ? shapedLike(real) : 'npm_' + randomFrom(LOWER + UPPER + DIGIT, 36)),
  git: real => (real ? shapedLike(real) : randomFrom(HEX, 40)),
  aws_access_key_id: () => 'AKIA' + randomFrom(B32, 16),
  aws_secret_access_key: () => randomFrom(LOWER + UPPER + DIGIT + '/+', 40),
};

// realByKind: { npm: <real token or undefined>, git: ... } used only for shape.
function mintSet(realByKind = {}) {
  const decoys = {};
  for (const [kind, gen] of Object.entries(GENERATORS)) decoys[kind] = gen(realByKind[kind]);
  return decoys;
}

function fingerprint(kind, value) {
  return { kind, sha256: sha256(value), hint: `${String(value).slice(0, 4)}…(${String(value).length})` };
}

module.exports = { mintSet, shapedLike, fingerprint };
