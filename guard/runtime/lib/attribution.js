'use strict';
// Per-package attribution: which packages caused the current operation?
//
// Two sources, combined:
//   1. The call stack. Every frame whose file sits under node_modules/<pkg>
//      names a package. Frames come from two captures: Error callsites (which
//      include async frames after `await`) and util.getCallSites (which a
//      package cannot tamper with through Error.prepareStackTrace or
//      Error.stackTraceLimit).
//   2. AsyncLocalStorage. Code that runs later (timers, promise callbacks,
//      nextTick, event listeners) may have no package frame left on the
//      stack, for example `setTimeout(fetch, 2000, url)`. So:
//        - a package's top-level code runs with the package in the store,
//          and everything it schedules inherits it;
//        - when code schedules a callback, the packages on the stack at that
//          moment are added to the store the callback runs with.
//
// The attribution of an operation is the union of both. The gate allows an
// operation only if every package in it is allowed.

const { AsyncLocalStorage } = require('async_hooks');
const fs = require('fs');
const path = require('path');
const util = require('util');
const Module = require('module');
const { fileURLToPath } = require('url');

const als = new AsyncLocalStorage();
const SELF = Object.freeze({ self: true });

const realReadFile = fs.readFileSync;
const realExists = fs.existsSync;
const getCallSites = typeof util.getCallSites === 'function' ? util.getCallSites : null;
const OrigError = Error;
const captureStackTrace = Error.captureStackTrace;
const fnToString = Function.prototype.toString;
const IS_WIN = process.platform === 'win32';

let selfDirs = [];
let bundled = new Set();
let onFirstLoad = null;

const norm = p => {
  let s = String(p).replace(/\\/g, '/');
  if (IS_WIN) s = s.toLowerCase();
  return s;
};

function configure(opts = {}) {
  selfDirs = (opts.selfDirs || []).map(d => norm(path.resolve(d)).replace(/\/$/, '') + '/');
  bundled = new Set(opts.bundled || []);
  onFirstLoad = opts.onFirstLoad || null;
}

// ---- file -> package -------------------------------------------------------

const rootCache = new Map(); // package root -> {name, version, key, root}
const fileCache = new Map(); // file -> package | null | SELF
const NM = '/node_modules/';

function readPkg(root, name) {
  let pkg = rootCache.get(root);
  if (pkg) return pkg;
  let version = '0.0.0';
  try {
    const j = JSON.parse(realReadFile(path.join(root, 'package.json'), 'utf8'));
    if (j && j.version) version = String(j.version);
    if (j && j.name) name = String(j.name);
  } catch {}
  pkg = Object.freeze({ name, version, key: `${name}@${version}`, root });
  rootCache.set(root, pkg);
  if (onFirstLoad) { try { onFirstLoad(pkg); } catch {} }
  return pkg;
}

function fileToPath(file) {
  if (!file) return null;
  if (file.startsWith('file://')) { try { return fileURLToPath(file); } catch { return null; } }
  if (file.startsWith('node:') || file.startsWith('internal/') || file.startsWith('evalmachine')) return null;
  if (!file.includes('/') && !file.includes('\\')) return null;
  return file;
}

function packageOfFile(file) {
  const p = fileToPath(file);
  if (!p) return null;
  if (fileCache.has(p)) return fileCache.get(p);
  const n = norm(p);
  let result = null;
  if (selfDirs.some(d => n.startsWith(d))) {
    result = SELF;
  } else if (n.includes(NM)) {
    // Walk node_modules segments from the outermost. A package marked
    // "bundled" (for example npm itself) owns everything nested inside it.
    const orig = p.replace(/\\/g, '/');
    let idx = n.indexOf(NM);
    while (idx >= 0) {
      const rest = orig.slice(idx + NM.length).split('/');
      const name = rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
      const root = orig.slice(0, idx + NM.length) + name;
      const next = n.indexOf(NM, idx + NM.length + name.length);
      if (bundled.has(name) || next < 0) { result = readPkg(root, name); break; }
      idx = next;
    }
  }
  fileCache.set(p, result);
  return result;
}

// ---- stack capture ---------------------------------------------------------

let capturing = false;
let userPrepare = Error.prepareStackTrace;
const asCallSites = (err, cs) => cs;

// While the gate captures a stack, Error.prepareStackTrace is ours; at all
// other times it is whatever the application set.
function lockErrorGlobals() {
  Object.defineProperty(OrigError, 'prepareStackTrace', {
    configurable: false,
    enumerable: false,
    get() { return capturing ? asCallSites : userPrepare; },
    set(v) { userPrepare = v; },
  });
  // Node reads globalThis.Error.prepareStackTrace, so pin the global.
  try { Object.defineProperty(globalThis, 'Error', { value: OrigError, writable: false, configurable: false }); } catch {}
}

function evalOriginFile(cs) {
  try {
    if (cs.isEval && cs.isEval()) {
      const origin = String(cs.getEvalOrigin() || '');
      const m = origin.match(/\(([^()]+?):\d+:\d+\)\s*$/) || origin.match(/at ([^\s()]+?):\d+:\d+/);
      if (m) return m[1];
    }
  } catch {}
  return null;
}

function errorFrames(limit) {
  const saved = OrigError.stackTraceLimit;
  let out = [];
  try {
    OrigError.stackTraceLimit = limit;
    capturing = true;
    const holder = {};
    captureStackTrace(holder, errorFrames);
    const cs = holder.stack;
    if (Array.isArray(cs)) {
      for (const c of cs) {
        let f = null;
        try { f = c.getFileName() || c.getScriptNameOrSourceURL(); } catch {}
        out.push(f || evalOriginFile(c));
      }
    }
  } catch {
    out = [];
  } finally {
    capturing = false;
    try { OrigError.stackTraceLimit = saved; } catch {}
  }
  return out;
}

function siteFrames(limit) {
  if (!getCallSites) return [];
  try { return getCallSites(Math.min(limit, 200)).map(s => s.scriptName); } catch { return []; }
}

function packagesInFrames(files, into) {
  for (const f of files) {
    const p = packageOfFile(f);
    if (p && p !== SELF) into.add(p.key);
  }
  return into;
}

function stackPackages(limit = 200, { tamperProof = true } = {}) {
  const set = packagesInFrames(errorFrames(limit), new Set());
  if (tamperProof) packagesInFrames(siteFrames(limit), set);
  return set;
}

// ---- store helpers ---------------------------------------------------------

function union(store, keys) {
  if (!keys || (Array.isArray(keys) ? keys.length === 0 : keys.size === 0)) return store || null;
  const s = new Set(store || []);
  for (const k of keys) s.add(k);
  if (store && s.size === store.length) return store;
  return Object.freeze([...s].sort());
}

function current() {
  return als.getStore() || null;
}

function attributeNow() {
  const fromStack = stackPackages(200);
  const store = current() || [];
  const keys = new Set(fromStack);
  let viaAls = false;
  for (const k of store) { if (!keys.has(k)) viaAls = true; keys.add(k); }
  const via = fromStack.size && viaAls ? 'stack+als' : viaAls ? 'als' : fromStack.size ? 'stack' : 'none';
  return { packages: [...keys].sort(), via, stack: [...fromStack].sort(), store: [...store] };
}

function runWith(keys, fn, thisArg, args) {
  const store = union(current(), keys);
  if (store === current()) return Reflect.apply(fn, thisArg, args || []);
  return als.run(store, () => Reflect.apply(fn, thisArg, args || []));
}

// ---- scheduling: carry the scheduler's packages into the callback ----------

const SCHED_LIMIT = 16;

// Cost: one stack capture per scheduled callback (about 4-25 µs depending on
// the machine and depth; see bench/gate-overhead.mjs). Tagging the async
// context when execution enters a package would remove this capture; that is
// the planned optimisation.
function taintFor() {
  const keys = packagesInFrames(errorFrames(SCHED_LIMIT), new Set());
  if (keys.size === 0) return null;
  const cur = current();
  if (cur && [...keys].every(k => cur.includes(k))) return null;
  return union(cur, keys);
}

function bindStore(fn, store) {
  const wrapped = function warrantBound(...args) {
    return als.run(store, () => Reflect.apply(fn, this, args));
  };
  wrapped.listener = fn; // lets EventEmitter#removeListener find the original
  return wrapped;
}

// The gate's own wrappers (fetch, setTimeout, http.get, ...) stand in for
// built-ins, so they count as native too.
const standIns = new WeakSet();

function isNativeOrBound(fn) {
  if (standIns.has(fn)) return true;
  try { return /\{\s*\[native code\]\s*\}\s*$/.test(fnToString.call(fn)); } catch { return false; }
}

function copyProps(from, to) {
  standIns.add(to);
  for (const k of Reflect.ownKeys(from)) {
    if (k === 'length' || k === 'name' || k === 'prototype') continue;
    try { Object.defineProperty(to, k, Object.getOwnPropertyDescriptor(from, k)); } catch {}
  }
  return to;
}

function wrapScheduler(orig, cbIndex = 0) {
  return copyProps(orig, function (...args) {
    if (typeof args[cbIndex] === 'function') {
      const t = taintFor();
      if (t) args[cbIndex] = bindStore(args[cbIndex], t);
    }
    return Reflect.apply(orig, this, args);
  });
}

let schedulingInstalled = false;
function installScheduling() {
  if (schedulingInstalled) return;
  schedulingInstalled = true;
  const timers = require('timers');
  for (const name of ['setTimeout', 'setInterval', 'setImmediate']) {
    const orig = globalThis[name];
    const w = wrapScheduler(orig, 0);
    Object.defineProperty(w, 'name', { value: name });
    globalThis[name] = w;
    if (timers[name] === orig) timers[name] = w;
  }
  const origNextTick = process.nextTick;
  process.nextTick = wrapScheduler(origNextTick, 0);
  const origQM = globalThis.queueMicrotask;
  globalThis.queueMicrotask = wrapScheduler(origQM, 0);

  const origThen = Promise.prototype.then;
  Object.defineProperty(Promise.prototype, 'then', {
    configurable: true,
    writable: true,
    value: function then(onFulfilled, onRejected) {
      if (typeof onFulfilled === 'function' || typeof onRejected === 'function') {
        const t = taintFor();
        if (t) {
          if (typeof onFulfilled === 'function') onFulfilled = bindStore(onFulfilled, t);
          if (typeof onRejected === 'function') onRejected = bindStore(onRejected, t);
        }
      }
      return Reflect.apply(origThen, this, [onFulfilled, onRejected]);
    },
  });

  // Listeners defined in a package's own code show up on the stack when they
  // run. Native or bound listeners (e.g. emitter.on('x', fetch)) do not, so
  // those carry the registering packages with them.
  const EE = require('events');
  for (const m of ['on', 'addListener', 'prependListener', 'once', 'prependOnceListener']) {
    const orig = EE.prototype[m];
    EE.prototype[m] = copyProps(orig, function (type, listener) {
      if (typeof listener === 'function' && isNativeOrBound(listener)) {
        const t = taintFor();
        if (t) listener = bindStore(listener, t);
      }
      return Reflect.apply(orig, this, [type, listener]);
    });
  }
}

// ---- module load: a package's top-level code runs with its own store -------

let moduleInstalled = false;
function installModuleTaint() {
  if (moduleInstalled) return;
  moduleInstalled = true;
  const origCompile = Module.prototype._compile;
  Module.prototype._compile = function (content, filename, ...rest) {
    const p = packageOfFile(filename);
    if (!p || p === SELF) return Reflect.apply(origCompile, this, [content, filename, ...rest]);
    const store = union(current(), [p.key]);
    return als.run(store, () => Reflect.apply(origCompile, this, [content, filename, ...rest]));
  };
}

// A child process started by a package carries that package's attribution.
function seedFromParent(keys) {
  if (!keys || !keys.length) return;
  als.enterWith(union(current(), keys));
}

module.exports = {
  als,
  SELF,
  configure,
  packageOfFile,
  stackPackages,
  attributeNow,
  runWith,
  union,
  current,
  installScheduling,
  installModuleTaint,
  lockErrorGlobals,
  seedFromParent,
  isNativeOrBound,
  copyProps,
  _caches: { rootCache, fileCache },
};
