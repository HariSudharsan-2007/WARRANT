'use strict';
// Interception points for the runtime gate (MVP fallback for the LavaMoat /
// OS-sandbox design): network (net, tls, http, https, fetch, dns), child
// processes, secret reads (files and environment) and IDE / AI-agent config
// writes. Each hook asks the gate before doing the real work.

const net = require('net');
const http = require('http');
const https = require('https');
const dns = require('dns');
const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const { Readable, Writable } = require('stream');
const { fileURLToPath } = require('url');
const attribution = require('./attribution');
const { netTarget, urlTarget, cmdTarget, pathLabel, normHost } = require('./targets');

// Originals, captured before the scheduling wrappers are installed.
const origSetImmediate = setImmediate;
const later = fn => origSetImmediate(fn);

// ---- network ---------------------------------------------------------------

function connectTarget(args) {
  let a0 = args[0];
  if (Array.isArray(a0)) a0 = a0[0]; // net.connect passes normalised args
  if (a0 && typeof a0 === 'object') {
    if (a0.path) return 'ipc:' + a0.path;
    return netTarget(a0.host || 'localhost', a0.port);
  }
  if (typeof a0 === 'number' || (typeof a0 === 'string' && /^\d+$/.test(a0))) {
    return netTarget(typeof args[1] === 'string' ? args[1] : 'localhost', a0);
  }
  if (typeof a0 === 'string') return 'ipc:' + a0;
  return null;
}

function installNet(gate) {
  const origConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function connect(...args) {
    const target = connectTarget(args);
    if (target) {
      const d = gate.decide('net.connect', target, { api: 'net.Socket.connect' });
      if (!d.allowed) {
        // Look like a connection attempt that fails: writes made before the
        // failure are buffered, then the socket errors with the WARRANT error.
        const sock = this;
        sock.connecting = true;
        later(() => { sock.connecting = false; sock.destroy(d.error); });
        return this;
      }
    }
    return Reflect.apply(origConnect, this, args);
  };
}

function httpTarget(defaultPort, args) {
  let url = null;
  let opts = {};
  if (typeof args[0] === 'string' || args[0] instanceof URL) {
    try { url = new URL(String(args[0])); } catch { return null; }
    if (args[1] && typeof args[1] === 'object') opts = args[1];
  } else if (args[0] && typeof args[0] === 'object') {
    opts = args[0];
  }
  if (opts.socketPath) return 'ipc:' + opts.socketPath;
  const host = opts.hostname || (opts.host && String(opts.host).replace(/:\d+$/, '')) || (url && url.hostname) || 'localhost';
  const port = opts.port || (url && url.port) || opts.defaultPort || (opts.agent && opts.agent.defaultPort) ||
    (url && url.protocol === 'https:' ? 443 : url && url.protocol === 'http:' ? 80 : defaultPort);
  return netTarget(host, port);
}

function deniedRequest(orig, args, err) {
  // ClientRequest emits 'error' when createConnection reports a failure.
  const createConnection = (opts, oncreate) => { oncreate(err); return undefined; };
  const a = [...args];
  // agent must be undefined, not false: `false` makes a fresh Agent, which
  // ignores createConnection.
  const extra = { agent: undefined, createConnection };
  if (typeof a[0] === 'string' || a[0] instanceof URL) {
    if (a[1] && typeof a[1] === 'object') a[1] = { ...a[1], ...extra };
    else a.splice(1, 0, extra);
  } else if (a[0] && typeof a[0] === 'object') {
    a[0] = { ...a[0], ...extra };
  }
  return Reflect.apply(orig, null, a);
}

function installHttp(gate) {
  for (const [mod, port, label] of [[http, 80, 'http'], [https, 443, 'https']]) {
    const origRequest = mod.request;
    mod.request = attribution.copyProps(origRequest, function request(...args) {
      const target = httpTarget(port, args);
      if (!target) return Reflect.apply(origRequest, this, args);
      const d = gate.decide('net.connect', target, { api: `${label}.request` });
      if (!d.allowed) return deniedRequest(origRequest, args, d.error);
      return attribution.runWith(d.keys, origRequest, this, args);
    });
    mod.get = attribution.copyProps(mod.get, function get(...args) {
      const req = mod.request(...args);
      req.end();
      return req;
    });
  }
}

function installFetch(gate) {
  const origFetch = globalThis.fetch;
  if (typeof origFetch !== 'function') return;
  globalThis.fetch = attribution.copyProps(origFetch, function fetch(input, init) {
    let target = null;
    try {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input && input.url;
      const url = new URL(u);
      if (/^(https?|wss?):$/.test(url.protocol)) target = urlTarget(url);
    } catch {}
    if (!target) return Reflect.apply(origFetch, this, [input, init]);
    const d = gate.decide('net.connect', target, { api: 'fetch' });
    if (!d.allowed) return Promise.reject(new TypeError('fetch failed', { cause: d.error }));
    return attribution.runWith(d.keys, origFetch, this, [input, init]);
  });
}

const DNS_FNS = ['lookup', 'lookupService', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCname', 'resolveMx',
  'resolveNs', 'resolveTxt', 'resolveSrv', 'resolvePtr', 'resolveNaptr', 'resolveSoa', 'resolveCaa'];

function installDns(gate) {
  const wrap = (obj, name, promised) => {
    const orig = obj[name];
    if (typeof orig !== 'function') return;
    obj[name] = attribution.copyProps(orig, function (...args) {
      const host = args[0];
      // Resolving a loopback name cannot carry data out; the connection
      // itself is checked with its real port by the socket hook.
      if (typeof host === 'string' && host && normHost(host) !== 'localhost') {
        const d = gate.decide('net.connect', netTarget(host, '*'), { api: `dns.${name}` });
        if (!d.allowed) {
          if (promised) return Promise.reject(d.error);
          const cb = args[args.length - 1];
          if (typeof cb === 'function') { later(() => cb(d.error)); return undefined; }
          throw d.error;
        }
      }
      return Reflect.apply(orig, this, args);
    });
  };
  for (const n of DNS_FNS) wrap(dns, n, false);
  if (dns.promises) for (const n of DNS_FNS) wrap(dns.promises, n, true);
  for (const R of [dns.Resolver && dns.Resolver.prototype, dns.promises && dns.promises.Resolver && dns.promises.Resolver.prototype]) {
    if (!R) continue;
    const promised = dns.promises && dns.promises.Resolver && R === dns.promises.Resolver.prototype;
    for (const n of DNS_FNS) if (Object.prototype.hasOwnProperty.call(R, n)) wrap(R, n, promised);
  }
}

// ---- child processes -------------------------------------------------------

const CP_FNS = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];

function optsIndex(name, args) {
  if (name === 'exec' || name === 'execSync') return 1;
  if (Array.isArray(args[1]) || ((args[1] === undefined || args[1] === null) && args.length > 2)) return 2;
  return 1;
}

function cpTarget(name, args) {
  if (name === 'fork') return 'node';
  if (name === 'exec' || name === 'execSync') return cmdTarget(args[0], true);
  const o = args.find((a, i) => i > 0 && a && typeof a === 'object' && !Array.isArray(a));
  return cmdTarget(args[0], !!(o && o.shell));
}

function installChildProcess(gate, opts) {
  const requireFlag = opts.requireFlag;
  for (const name of CP_FNS) {
    const orig = cp[name];
    if (typeof orig !== 'function') continue;
    cp[name] = attribution.copyProps(orig, function (...args) {
      const target = cpTarget(name, args);
      const d = gate.decide('proc.spawn', target, { api: `child_process.${name}` });
      if (!d.allowed) throw d.error;
      // The child runs under the gate too, and carries this attribution.
      const i = optsIndex(name, args);
      let o = args[i];
      if (typeof o === 'function') { o = {}; args.splice(i, 0, o); }
      else if (o === undefined || o === null) { o = {}; args[i] = o; }
      else if (typeof o !== 'object' || Array.isArray(o)) return Reflect.apply(orig, this, args);
      const env = { ...(o.env || process.env) };
      const no = String(env.NODE_OPTIONS || '');
      if (requireFlag && !no.includes(requireFlag)) env.NODE_OPTIONS = `${no} ${requireFlag}`.trim();
      if (d.keys.length) env.WARRANT_TAINT = d.keys.join(',');
      else delete env.WARRANT_TAINT;
      args[i] = { ...o, env };
      return Reflect.apply(orig, this, args);
    });
  }
}

// ---- files: secret reads and config writes ---------------------------------

const SECRET_BASENAMES = new Set(['.npmrc', '.yarnrc', '.yarnrc.yml', '.pypirc', '.netrc', '_netrc', '.git-credentials',
  '.pgpass', '.dockercfg', 'machine.key', 'admin.token', 'org.key', 'cosign.key']);
const SECRET_RES = [
  /\/\.env(\.[^/]*)?$/i,
  /\/\.ssh\/(id_[^/]*|[^/]*\.pem|[^/]*_key)$/i,
  /\/\.aws\/(credentials|config)$/i,
  /\/\.docker\/config\.json$/i,
  /\/\.config\/gh\/hosts\.yml$/i,
  /\/\.kube\/config$/i,
  /\/\.gnupg\//i,
  /\/\.config\/gcloud\//i,
  /\/\.azure\//i,
  /\/proc\/(self|\d+)\/environ$/i,
  /\/\.terraform\.d\/credentials/i,
];
const CONFIG_RES = [
  /\/\.(claude|vscode|cursor|idea|windsurf|continue|gemini|codex|zed)\//i,
  /\/\.github\/workflows\//i,
  /\/\.git\/hooks\//i,
  /\/\.husky\//i,
  /\/\.mcp\.json$/i,
  /\/(\.bashrc|\.zshrc|\.profile|\.bash_profile|\.zprofile|\.gitconfig|\.npmrc|\.yarnrc|\.yarnrc\.yml)$/i,
  /\/\.config\/(autostart|fish|systemd)\//i,
  /\/(Microsoft\.PowerShell_profile|profile)\.ps1$/i,
  /\/Start Menu\/Programs\/Startup\//i,
  /\/ledger\.jsonl(\.lock)?$/i,
  /\/warrant\.runtime\.json$/i,
  /\/\.warrant\/(decisions|spool)\//i,
];

function toPath(p) {
  if (p === undefined || p === null || typeof p === 'number') return null;
  try {
    if (Buffer.isBuffer(p)) p = p.toString();
    else if (p instanceof URL) p = fileURLToPath(p);
    return path.resolve(String(p)).replace(/\\/g, '/');
  } catch { return null; }
}

function isSecretPath(abs) {
  const base = abs.slice(abs.lastIndexOf('/') + 1).toLowerCase();
  return SECRET_BASENAMES.has(base) || SECRET_RES.some(r => r.test(abs));
}
function isConfigPath(abs) { return CONFIG_RES.some(r => r.test(abs)); }

function writeFlags(flags) {
  if (flags === undefined || flags === null) return false;
  if (typeof flags === 'number') return (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_TRUNC)) !== 0;
  return /[wa+]/.test(String(flags));
}

function installFs(gate, opts) {
  const ctx = opts.labelContext;
  const label = abs => pathLabel(abs, ctx);
  const win = process.platform === 'win32';
  const fold = p => (win ? p.toLowerCase() : p);
  const guarded = (opts.protect || []).map(p => fold(path.resolve(p).replace(/\\/g, '/')));
  const isProtected = abs => { const a = fold(abs); return guarded.some(g => a === g || a.startsWith(g + '/')); };
  // a recursive delete of a parent directory also removes what is under it
  const holdsProtected = abs => { const a = fold(abs) + '/'; return guarded.some(g => g.startsWith(a)); };
  const permError = (d, syscall, p) => {
    const e = new Error(`EACCES: permission denied (WARRANT), ${syscall} '${p}'`);
    e.code = 'EACCES';
    e.errno = -13;
    e.syscall = syscall;
    e.path = p;
    e.warrant = d.error.warrant;
    return e;
  };

  // kind: 'fs.read.secret' | 'config.write' | 'config.delete' (checked as config.write;
  // also matches a directory that contains config or WARRANT files)
  // style: 'sync' | 'cb' | 'promise' | 'stream-r' | 'stream-w'
  const check = (how, rawPath, api) => {
    const abs = toPath(rawPath);
    if (!abs) return null;
    let kind = how;
    if (how === 'fs.read.secret') {
      if (!isSecretPath(abs)) return null;
    } else if (how === 'config.delete') {
      kind = 'config.write';
      if (!(isConfigPath(abs) || isConfigPath(abs + '/') || isProtected(abs) || holdsProtected(abs))) return null;
    } else if (!(isConfigPath(abs) || isProtected(abs))) return null;
    const d = gate.decide(kind, label(abs), { api });
    return d.allowed ? null : d;
  };

  const wrap = (obj, name, style, plan) => {
    const orig = obj[name];
    if (typeof orig !== 'function') return;
    obj[name] = attribution.copyProps(orig, function (...args) {
      for (const [kind, idx] of plan(args)) {
        const d = check(kind, args[idx], `fs.${name}`);
        if (d) {
          const err = permError(d, name, String(args[idx]));
          if (style === 'sync') throw err;
          if (style === 'promise') return Promise.reject(err);
          if (style === 'cb') {
            const cb = args[args.length - 1];
            if (typeof cb === 'function') { later(() => cb(err)); return undefined; }
            throw err;
          }
          if (style === 'stream-r') { const s = new Readable({ read() {} }); later(() => s.destroy(err)); return s; }
          if (style === 'stream-w') { const s = new Writable({ write(c, e, cb) { cb(err); } }); later(() => s.destroy(err)); return s; }
        }
      }
      return Reflect.apply(orig, this, args);
    });
  };

  const R = [['fs.read.secret', 0]];
  const W = [['config.write', 0]];
  const openPlan = a => (writeFlags(a[1]) ? [['config.write', 0]] : [['fs.read.secret', 0]]);
  const copyPlan = () => [['fs.read.secret', 0], ['config.write', 1]];
  const linkPlan = () => [['config.write', 1]];
  const P = fs.promises;

  wrap(fs, 'readFileSync', 'sync', () => R);
  wrap(fs, 'readFile', 'cb', () => R);
  wrap(P, 'readFile', 'promise', () => R);
  wrap(fs, 'openSync', 'sync', openPlan);
  wrap(fs, 'open', 'cb', openPlan);
  wrap(P, 'open', 'promise', openPlan);
  wrap(fs, 'createReadStream', 'stream-r', () => R);
  for (const n of ['writeFileSync', 'appendFileSync']) wrap(fs, n, 'sync', () => W);
  for (const n of ['writeFile', 'appendFile']) { wrap(fs, n, 'cb', () => W); wrap(P, n, 'promise', () => W); }
  wrap(fs, 'createWriteStream', 'stream-w', () => W);
  wrap(fs, 'copyFileSync', 'sync', copyPlan);
  wrap(fs, 'copyFile', 'cb', copyPlan);
  wrap(P, 'copyFile', 'promise', copyPlan);
  wrap(fs, 'cpSync', 'sync', copyPlan);
  wrap(fs, 'cp', 'cb', copyPlan);
  wrap(P, 'cp', 'promise', copyPlan);
  // moving a file away modifies its old location too
  const renamePlan = () => [['fs.read.secret', 0], ['config.delete', 0], ['config.write', 1]];
  wrap(fs, 'renameSync', 'sync', renamePlan);
  wrap(fs, 'rename', 'cb', renamePlan);
  wrap(P, 'rename', 'promise', renamePlan);
  const D = [['config.delete', 0]];
  for (const n of ['unlink', 'rm', 'rmdir', 'truncate']) {
    wrap(fs, `${n}Sync`, 'sync', () => D);
    wrap(fs, n, 'cb', () => D);
    wrap(P, n, 'promise', () => D);
  }
  wrap(fs, 'symlinkSync', 'sync', linkPlan);
  wrap(fs, 'symlink', 'cb', linkPlan);
  wrap(P, 'symlink', 'promise', linkPlan);
  wrap(fs, 'linkSync', 'sync', linkPlan);
}

// ---- environment secrets ---------------------------------------------------

const SECRET_ENV = /(^|_)(TOKEN|SECRET|PASSWORD|PASSWD|PASS|APIKEY|API_KEY|ACCESS_KEY|SECRET_KEY|PRIVATE_KEY|CREDENTIALS?|AUTH|AUTHTOKEN)(_|$)|(^|_)KEY$|_authtoken/i;

function installEnv(gate) {
  const realEnv = process.env;
  const secretName = new Map(); // key -> looks like a secret (cached; most reads are PATH, NODE_ENV, ...)
  const isSecretName = key => {
    let s = secretName.get(key);
    if (s === undefined) { s = SECRET_ENV.test(key); if (secretName.size < 4096) secretName.set(key, s); }
    return s;
  };
  const denied = key => {
    if (typeof key !== 'string' || !isSecretName(key) || !Object.prototype.hasOwnProperty.call(realEnv, key)) return false;
    return !gate.decide('fs.read.secret', 'env:' + key, { api: 'process.env' }).allowed;
  };
  // The proxy target is an empty object, not the real environment: V8 checks
  // proxy invariants against the target after every trap, and reading the
  // real environment costs an OS call. It also means util.inspect (which
  // looks at a proxy's target directly) cannot print hidden secrets.
  const shadow = {};
  const proxy = new Proxy(shadow, {
    get(_, k) { return denied(k) ? undefined : realEnv[k]; },
    set(_, k, v) { realEnv[k] = v; return true; },
    has(_, k) { return k in realEnv; },
    deleteProperty(_, k) { return delete realEnv[k]; },
    ownKeys() { return Reflect.ownKeys(realEnv); },
    getOwnPropertyDescriptor(_, k) {
      if (denied(k)) return undefined;
      const d = Reflect.getOwnPropertyDescriptor(realEnv, k);
      if (d) d.configurable = true;
      return d;
    },
    defineProperty(_, k, d) { return Reflect.defineProperty(realEnv, k, d); },
  });
  // console.log(process.env) inspects the target: show the filtered view.
  const util = require('util');
  Object.defineProperty(shadow, util.inspect.custom, {
    configurable: true,
    value: (depth, options, inspect) => (inspect || util.inspect)({ ...proxy }, options),
  });
  try {
    Object.defineProperty(process, 'env', { value: proxy, writable: true, configurable: true, enumerable: true });
  } catch {
    process.env = proxy;
  }
}

function installAll(gate, opts) {
  installNet(gate);
  installHttp(gate);
  installFetch(gate);
  installDns(gate);
  installChildProcess(gate, opts);
  installFs(gate, opts);
  if (opts.env !== false) installEnv(gate);
}

module.exports = { installAll, connectTarget, httpTarget, isSecretPath, isConfigPath, SECRET_ENV, writeFlags };
