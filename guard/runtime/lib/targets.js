'use strict';
// Target normalisation and matching for the capability kinds the runtime gate
// enforces: net.connect, proc.spawn, fs.read.secret and config.write.

const path = require('path');

const LOOPBACK = new Set(['localhost', '::1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1', 'ip6-localhost']);

function normHost(h) {
  h = String(h || '').trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.endsWith('.')) h = h.slice(0, -1);
  if (LOOPBACK.has(h) || /^127\.\d+\.\d+\.\d+$/.test(h) || h.endsWith('.localhost')) return 'localhost';
  return h;
}

// "host:port", "[v6]:port", "host" -> [host, port|undefined]
function splitHostPort(t) {
  t = String(t).trim();
  if (t.startsWith('[')) {
    const end = t.indexOf(']');
    const host = t.slice(1, end);
    const rest = t.slice(end + 1);
    return [host, rest.startsWith(':') ? rest.slice(1) : undefined];
  }
  const colons = (t.match(/:/g) || []).length;
  if (colons === 1) {
    const [h, p] = t.split(':');
    return [h, p];
  }
  return [t, undefined]; // bare host or bare IPv6
}

function netTarget(host, port) {
  const h = normHost(host);
  const hostPart = h.includes(':') ? `[${h}]` : h;
  return `${hostPart}:${port === undefined || port === null || port === '' ? '*' : String(port)}`;
}

const DEFAULT_PORT = { 'http:': 80, 'https:': 443, 'ws:': 80, 'wss:': 443 };
function urlTarget(u) {
  const url = u instanceof URL ? u : new URL(String(u));
  return netTarget(url.hostname, url.port || DEFAULT_PORT[url.protocol]);
}

// strict: a host-only target ("host:*", from a DNS lookup) matches only
// patterns that cover every port. Deny rules use strict matching, so denying
// one port does not block the lookup an allowed port needs.
function matchNet(pattern, target, strict = false) {
  if (pattern === '*' || pattern === '*:*') return true;
  const [ph, pp] = splitHostPort(pattern);
  const [th, tp] = splitHostPort(target);
  const p = ph === '*' ? '*' : normHost(ph);
  const hostOk = p === '*' || p === th || (p.startsWith('*.') && th.endsWith(p.slice(1)));
  if (!hostOk) return false;
  if (pp === undefined || pp === '*') return true;
  if (tp === '*' || tp === undefined) return !strict;
  return String(pp) === String(tp);
}

// shell: the string is a shell command line ("curl -d @x host"), so the
// program is its first word. Otherwise it is a file path, which may contain
// spaces ("C:\\Program Files\\nodejs\\node.exe").
function cmdTarget(cmd, shell = false) {
  let c = String(cmd || '').trim();
  if (!c) return '';
  if (shell) {
    if (c.startsWith('"')) c = c.slice(1, c.indexOf('"', 1) > 0 ? c.indexOf('"', 1) : undefined);
    else c = c.split(/\s+/)[0];
  }
  c = c.replace(/\\/g, '/');
  c = c.slice(c.lastIndexOf('/') + 1).toLowerCase();
  return c.replace(/\.(exe|cmd|bat|com|ps1)$/, '');
}

function matchCmd(pattern, target) {
  return pattern === '*' || cmdTarget(pattern) === target;
}

// Turn a filesystem path into a stable label: "./x" inside the project,
// "~/x" inside the home directory, otherwise the absolute path.
function pathLabel(p, ctx) {
  let abs = path.resolve(String(p)).replace(/\\/g, '/');
  const cmp = s => (process.platform === 'win32' ? s.toLowerCase() : s);
  const within = (root) => {
    if (!root) return null;
    const r = path.resolve(root).replace(/\\/g, '/').replace(/\/$/, '');
    if (cmp(abs) === cmp(r)) return '';
    if (cmp(abs).startsWith(cmp(r) + '/')) return abs.slice(r.length + 1);
    return null;
  };
  let rel = within(ctx && ctx.project);
  if (rel !== null) return './' + rel;
  rel = within(ctx && ctx.home);
  if (rel !== null) return '~/' + rel;
  return abs;
}

const globCache = new Map();
function globToRegExp(glob) {
  let re = globCache.get(glob);
  if (re) return re;
  let src = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') { src += '.*'; i++; if (glob[i + 1] === '/') i++; }
      else src += '[^/]*';
    } else if (c === '?') src += '[^/]';
    else src += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  re = new RegExp('^' + src + '$', process.platform === 'win32' ? 'i' : '');
  globCache.set(glob, re);
  return re;
}

// Patterns without "/" match the basename anywhere ("**/.npmrc").
function matchPath(pattern, label) {
  if (pattern === '*' || pattern === '**') return true;
  if (pattern.startsWith('env:') || label.startsWith('env:')) {
    return globToRegExp(pattern).test(label);
  }
  if (!pattern.includes('/')) {
    const base = label.slice(label.lastIndexOf('/') + 1);
    return globToRegExp(pattern).test(base);
  }
  return globToRegExp(pattern).test(label);
}

// Targets in decision.json and approved-scope.yaml come from TRACE, which
// writes them as they appear in the source: a URL ("https://h:8443/x"), an
// environment read ("process.env.NPM_TOKEN"), a whole command line
// ("curl http://h/sh | sh") or a relative path (".claude/settings.json").
// Bring them to the runtime's target shapes. A pattern that cannot be read
// is returned unchanged, so it matches nothing (fail closed for allow rules).
// strict is true for deny rules: a relative path then matches under any
// directory (wider deny), and only under the project for allow rules.
const IS_ABS = /^(?:[A-Za-z]:[\\/]|[\\/]|~[\\/]|\.{1,2}[\\/]|\*|env:)/;
function normPattern(kind, pattern, strict = false) {
  const p = String(pattern).trim();
  switch (kind) {
    case 'net.connect': {
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) return p;
      try {
        const u = new URL(p);
        if (!u.hostname || u.hostname.includes('*')) return p; // template host: no wildcard grant
        return urlTarget(u);
      } catch { return p; }
    }
    case 'proc.spawn': {
      // A command line names its program first; a path may contain spaces.
      if (/\s/.test(p) && !/^(?:[A-Za-z]:[\\/]|\/)/.test(p)) return cmdTarget(p, true);
      return p;
    }
    case 'fs.read.secret':
    case 'config.write': {
      const env = /^process\.env\.(.+)$/.exec(p);
      if (env) return `env:${env[1]}`;
      if (p.includes('/') && !IS_ABS.test(p)) return (strict ? '**/' : './') + p;
      return p;
    }
    default: return p;
  }
}

function match(kind, pattern, target, strict = false) {
  const p = normPattern(kind, pattern, strict);
  switch (kind) {
    case 'net.connect': return matchNet(p, target, strict);
    case 'proc.spawn': return matchCmd(p, target);
    case 'fs.read.secret':
    case 'config.write': return matchPath(p, target);
    default: return false;
  }
}

module.exports = { normHost, splitHostPort, netTarget, urlTarget, matchNet, cmdTarget, matchCmd, pathLabel, matchPath, globToRegExp, normPattern, match };
