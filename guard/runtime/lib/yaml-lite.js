'use strict';
// Minimal YAML reader for WARRANT's own config files (approved-scope.yaml,
// the broker allowlist). It handles block maps, block lists, lists of maps,
// flow lists [a, b], flow maps {a: 1}, quoted and plain scalars and comments.
// It does not handle anchors, multi-line strings or tags. The runtime gate is
// preloaded into every process, so it stays free of npm dependencies.

function stripComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === q && line[i - 1] !== '\\') q = null;
    } else if (c === '"' || c === "'") {
      q = c;
    } else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

// Index of the ':' that separates key and value, or -1.
function keyColon(s) {
  let q = null;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q && s[i - 1] !== '\\') q = null; continue; }
    if (c === '"' || c === "'") { if (i === 0 || depth === 0) q = c; continue; }
    if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') depth--;
    else if (c === ':' && depth === 0 && (i === s.length - 1 || s[i + 1] === ' ' || s[i + 1] === '\t')) return i;
  }
  return -1;
}

function unquote(s) {
  s = s.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) return JSON.parse(s);
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) return s.slice(1, -1).replace(/''/g, "'");
  return s;
}

function splitFlow(inner) {
  const parts = [];
  let q = null;
  let depth = 0;
  let cur = '';
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (q) { cur += c; if (c === q && inner[i - 1] !== '\\') q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '[' || c === '{') depth++;
    if (c === ']' || c === '}') depth--;
    if (c === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) parts.push(cur);
  return parts.map(p => p.trim()).filter(p => p.length);
}

function scalar(raw) {
  const s = raw.trim();
  if (s === '' || s === '~' || s === 'null') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s.startsWith('[') && s.endsWith(']')) return splitFlow(s.slice(1, -1)).map(scalar);
  if (s.startsWith('{') && s.endsWith('}')) {
    const o = {};
    for (const part of splitFlow(s.slice(1, -1))) {
      const k = keyColon(part);
      if (k < 0) o[unquote(part)] = null;
      else o[unquote(part.slice(0, k))] = scalar(part.slice(k + 1));
    }
    return o;
  }
  if (s.startsWith('"') || s.startsWith("'")) return unquote(s);
  if (/^-?\d+$/.test(s)) return Number(s);
  return s;
}

const isItem = t => t === '-' || t.startsWith('- ');

function parse(text) {
  const lines = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = stripComment(raw).replace(/\s+$/, '');
    if (!line.trim() || line.trim() === '---' || line.trim() === '...') continue;
    if (/^\t/.test(line)) throw new Error('yaml-lite: tabs are not allowed for indentation');
    lines.push({ indent: line.match(/^ */)[0].length, text: line.trim() });
  }
  let i = 0;

  function block(indent) {
    if (i >= lines.length) return null;
    return isItem(lines[i].text) ? list(lines[i].indent) : map(lines[i].indent);
  }

  function map(indent) {
    const obj = {};
    while (i < lines.length && lines[i].indent === indent && !isItem(lines[i].text)) {
      const t = lines[i].text;
      const k = keyColon(t);
      if (k < 0) throw new Error(`yaml-lite: expected "key: value" but got "${t}"`);
      const key = unquote(t.slice(0, k));
      const rest = t.slice(k + 1).trim();
      i++;
      if (rest !== '') { obj[key] = scalar(rest); continue; }
      const next = lines[i];
      if (next && (next.indent > indent || (next.indent === indent && isItem(next.text)))) obj[key] = block(next.indent);
      else obj[key] = null;
    }
    return obj;
  }

  function list(indent) {
    const arr = [];
    while (i < lines.length && lines[i].indent === indent && isItem(lines[i].text)) {
      const content = lines[i].text.replace(/^-\s*/, '');
      if (content === '') {
        i++;
        arr.push(i < lines.length && lines[i].indent > indent ? block(lines[i].indent) : null);
      } else if (keyColon(content) >= 0 && !content.startsWith('[') && !content.startsWith('{')) {
        const itemIndent = indent + (lines[i].text.length - content.length);
        lines[i] = { indent: itemIndent, text: content };
        arr.push(map(itemIndent));
      } else {
        arr.push(scalar(content));
        i++;
      }
    }
    return arr;
  }

  const out = block(lines.length ? lines[0].indent : 0);
  if (i < lines.length) throw new Error(`yaml-lite: could not parse line "${lines[i].text}"`);
  return out === null ? {} : out;
}

module.exports = { parse };
