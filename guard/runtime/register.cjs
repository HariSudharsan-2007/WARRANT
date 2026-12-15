'use strict';
// WARRANT runtime gate. Preload it into a Node process:
//
//   node --require ./guard/runtime/register.cjs app.js
//   node guard/runtime/run.js --config warrant.runtime.json -- node app.js
//
// Configuration (env overrides the JSON file named by WARRANT_CONFIG):
//   WARRANT_CONFIG     path to warrant.runtime.json
//   WARRANT_MODE       enforce (default) | report
//   WARRANT_MACHINE    machine id used in events and broker requests
//   WARRANT_DECISIONS  decision.json file or directory (path-list allowed)
//   WARRANT_SCOPE      approved-scope.yaml
//   WARRANT_SPOOL      directory for event spool files (ledger input)
//   WARRANT_QUIET=1    do not print denials to stderr
//
// With no configuration at all the gate still runs, fail closed: first-party
// code is allowed and every package is denied network, process, secret and
// config-write capabilities.

(function main() {
  const KEY = Symbol.for('warrant.runtime');
  if (globalThis[KEY]) return;
  Object.defineProperty(globalThis, KEY, { value: true, enumerable: false });

  const fs = require('fs');
  const path = require('path');
  const os = require('os');
  const crypto = require('crypto');
  const ROOT = path.resolve(__dirname, '..', '..');
  const ledger = require('../../ledger/ledger');
  const attribution = require('./lib/attribution');
  const { loadPolicy, Policy, splitKey } = require('./lib/policy');
  const { Gate } = require('./lib/gate');
  const hooks = require('./lib/hooks');

  const env = process.env;
  const say = msg => { try { fs.writeSync(2, `[WARRANT] ${msg}\n`); } catch {} };

  let cfg = {};
  let cfgDir = process.cwd();
  if (env.WARRANT_CONFIG) {
    try {
      cfg = JSON.parse(fs.readFileSync(env.WARRANT_CONFIG, 'utf8'));
      cfgDir = path.dirname(path.resolve(env.WARRANT_CONFIG));
    } catch (e) {
      say(`could not read ${env.WARRANT_CONFIG} (${e.message}); continuing fail-closed`);
      cfg = {};
    }
  }
  const abs = p => (p ? path.resolve(cfgDir, p) : p);
  const list = (envVal, cfgVal) => (envVal ? envVal.split(path.delimiter).filter(Boolean) : [].concat(cfgVal || []).map(abs));

  const mode = env.WARRANT_MODE || cfg.mode || 'enforce';
  const machine = env.WARRANT_MACHINE || cfg.machine || os.hostname();
  const decisions = list(env.WARRANT_DECISIONS, cfg.decisions);
  const scope = list(env.WARRANT_SCOPE, cfg.approved_scope);
  const spool = env.WARRANT_SPOOL || abs(cfg.spool) || null;

  const brokerUrl = env.WARRANT_BROKER_URL || cfg.broker_url || null;
  let policy;
  try {
    policy = loadPolicy({ ...cfg, broker_url: brokerUrl, decisions, approved_scope: scope });
  } catch (e) {
    say(`policy failed to load (${e.message}); every package is denied`);
    policy = new Policy();
    try { policy.loadConfig({ app: cfg.app, transport: cfg.transport, bundled: cfg.bundled, broker_url: brokerUrl }); } catch {}
  }

  let machineKey = null;
  const keyFile = env.WARRANT_MACHINE_KEY_FILE || abs(cfg.machine_key_file);
  if (keyFile) {
    try { machineKey = Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex'); } catch (e) { say(`machine key not readable (${e.message})`); }
  }
  delete env.WARRANT_MACHINE_KEY_FILE;

  const gate = new Gate({ policy, mode, machine, spool, quiet: env.WARRANT_QUIET === '1', verbose: env.WARRANT_VERBOSE === '1' });

  attribution.configure({
    selfDirs: [path.join(ROOT, 'guard', 'runtime'), path.join(ROOT, 'shield', 'client'), path.join(ROOT, 'ledger')],
    bundled: cfg.bundled || [],
    onFirstLoad: pkg => gate.emit({ type: 'run.loaded', package: pkg.name, version: pkg.version }),
  });
  attribution.lockErrorGlobals();
  // WARRANT_ATTRIBUTION=stack turns off the AsyncLocalStorage half. It exists
  // only so tests and the demo can show what stack-only attribution misses.
  const stackOnly = (env.WARRANT_ATTRIBUTION || cfg.attribution) === 'stack';
  if (!stackOnly) attribution.installModuleTaint();

  const regPath = __filename.replace(/\\/g, '/');
  const requireFlag = `--require "${regPath}"`;
  const home = os.homedir();
  const project = abs(cfg.project) || env.INIT_CWD || process.cwd();
  // WARRANT's own files: packages may not write them, wherever they are
  const protect = [env.WARRANT_CONFIG && path.resolve(env.WARRANT_CONFIG), spool, ...decisions, ...scope, keyFile].filter(Boolean);
  hooks.installAll(gate, { requireFlag, labelContext: { project, home }, env: cfg.env_gate !== false, protect });

  // A child started by a package carries that package's attribution.
  const taint = (env.WARRANT_TAINT || '').split(',').filter(Boolean);
  delete env.WARRANT_TAINT;
  if (!stackOnly) attribution.installScheduling();
  if (taint.length) attribution.seedFromParent(taint);

  const api = Object.freeze({
    version: 1,
    machine,
    mode,
    root: ROOT,
    attribution() {
      const a = attribution.attributeNow();
      return { packages: a.packages, via: a.via };
    },
    // Signed claim for the credential broker: who (by attribution) wants which
    // credential operation. Packages cannot forge it without the machine key.
    attest(destination, operation) {
      if (!machineKey) throw new Error('WARRANT: no machine key; this machine is not enrolled with the broker');
      const a = attribution.attributeNow();
      const packages = a.packages.filter(k => !policy.transport.has(splitKey(k).name));
      const payload = {
        machine,
        pid: process.pid,
        packages,
        destination: String(destination),
        operation: String(operation),
        ts: Date.now(),
        nonce: crypto.randomBytes(12).toString('hex'),
      };
      const sig = crypto.createHmac('sha256', machineKey).update(ledger.canonical(payload)).digest('hex');
      return { payload, sig };
    },
    stats() { return { ...gate.stats }; },
  });
  Object.defineProperty(process, 'warrant', { value: api, enumerable: false, configurable: false, writable: false });

  // A denied capability fails that operation, not the whole process. Package
  // code that drops the error (e.g. `setTimeout(fetch, 0, url)`) would
  // otherwise crash the application through an unhandled rejection or an
  // unhandled 'error' event. Errors that WARRANT did not cause keep Node's
  // default behaviour.
  if (cfg.contain_denials !== false) {
    const ours = e => !!e && (e.code === 'EWARRANT_DENIED' || !!e.warrant || (e.cause && e.cause.code === 'EWARRANT_DENIED'));
    const fatal = err => {
      try { fs.writeSync(2, `${(err && err.stack) || err}\n`); } catch {}
      process.exit(typeof process.exitCode === 'number' && process.exitCode ? process.exitCode : 1);
    };
    process.on('unhandledRejection', reason => {
      if (ours(reason)) return;
      if (process.listenerCount('unhandledRejection') === 1) {
        if (process.listenerCount('uncaughtException') <= 1) fatal(reason);
        else process.emit('uncaughtException', reason, 'unhandledRejection');
      }
    });
    process.on('uncaughtException', err => {
      if (ours(err)) return;
      if (process.listenerCount('uncaughtException') === 1) fatal(err);
    });
  }

  gate.emit({ type: 'runtime.start', mode: gate.mode, script: process.argv[1] ? path.basename(process.argv[1]) : null, inherited: taint });
  if (env.WARRANT_VERBOSE === '1') say(`gate on (${gate.mode}) machine=${machine} decisions=${policy.decisions.size} scope=${policy.scope.size}`);
})();
