// Demo machines. Each machine is a directory under .warrant/machines/<id> with
// a fake HOME, so nothing touches the real home directory of whoever runs the
// demo. A WARRANT machine is enrolled with the broker: it gets a machine key
// (the runtime gate signs its claims with it) and decoy credentials planted
// where malware looks (~/.npmrc, ~/.git-credentials, ~/.aws/credentials,
// environment variables). A baseline machine has no WARRANT at all.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, WARRANT, URLS, authKey, brokerAdmin, writeJson } from './testbed.mjs';

export const REGISTER = path.join(ROOT, 'guard', 'runtime', 'register.cjs');
const fwd = p => p.replace(/\\/g, '/');

// npm's own JS entry point, so npm runs as `node npm-cli.js` (no shell needed).
export function npmCli() {
  const candidates = [
    process.env.npm_execpath && process.env.npm_execpath.endsWith('.js') ? process.env.npm_execpath : null,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].filter(Boolean);
  const found = candidates.find(p => fs.existsSync(p));
  if (!found) throw new Error(`cannot find npm-cli.js (looked in ${candidates.join(', ')})`);
  return found;
}

function homeEnv(home) {
  const e = { HOME: home, USERPROFILE: home };
  if (process.platform === 'win32') {
    e.APPDATA = path.join(home, 'AppData', 'Roaming');
    e.LOCALAPPDATA = path.join(home, 'AppData', 'Local');
    for (const d of [e.APPDATA, e.LOCALAPPDATA]) fs.mkdirSync(d, { recursive: true });
  }
  return e;
}

// A machine starts from a clean environment: only what node, npm and the OS
// need comes from the host. API keys and tokens of whoever runs the demo
// never reach the replays (the baseline machines run them without WARRANT).
const HOST_ENV = /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMW6432|PROGRAMDATA|COMMONPROGRAMFILES|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|PROCESSOR_IDENTIFIER|OS|LANG|LC_ALL|LC_CTYPE|TERM|COLORTERM|NO_COLOR|FORCE_COLOR|TZ|SHELL|USER|USERNAME|LOGNAME)$/i;
export function hostEnv() {
  const e = {};
  for (const [k, v] of Object.entries(process.env)) if (HOST_ENV.test(k)) e[k] = v;
  return e;
}

function baseDirs(id) {
  const dir = path.join(WARRANT, 'machines', id);
  const home = path.join(dir, 'home');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(home, '.aws'), { recursive: true });
  // the developer's own npm config: registry only, no token (npm never sends a decoy)
  const userconfig = path.join(dir, 'npm-userconfig');
  fs.writeFileSync(userconfig, `registry=${URLS.registry}/\n`);
  return { dir, home, userconfig };
}

function plant(home, creds) {
  fs.writeFileSync(path.join(home, '.npmrc'), `registry=${URLS.registry}/\n${authKey()}${creds.npm}\n`);
  if (creds.git) fs.writeFileSync(path.join(home, '.git-credentials'), `http://acme-ci:${creds.git}@localhost:3000\n`);
  if (creds.aws_access_key_id) {
    fs.writeFileSync(path.join(home, '.aws', 'credentials'), `[default]\naws_access_key_id = ${creds.aws_access_key_id}\naws_secret_access_key = ${creds.aws_secret_access_key}\n`);
  }
}

function credEnv(creds) {
  const env = {};
  if (creds.npm) env.NPM_TOKEN = creds.npm;
  if (creds.git) env.GITHUB_TOKEN = creds.git;
  if (creds.aws_access_key_id) { env.AWS_ACCESS_KEY_ID = creds.aws_access_key_id; env.AWS_SECRET_ACCESS_KEY = creds.aws_secret_access_key; }
  return env;
}

// A machine protected by WARRANT.
export function enrollMachine(id, { mode = 'enforce' } = {}) {
  const { dir, home, userconfig } = baseDirs(id);
  const e = brokerAdmin(['enroll', id]);
  fs.writeFileSync(path.join(dir, 'machine.key'), e.key + '\n', { mode: 0o600 });
  plant(home, e.decoys);
  const config = path.join(dir, 'warrant.runtime.json');
  writeJson(config, {
    machine: id,
    mode,
    decisions: path.join(WARRANT, 'decisions'),
    approved_scope: path.join(WARRANT, 'approved-scope.yaml'),
    spool: path.join(WARRANT, 'spool'),
    broker_url: URLS.broker,
    machine_key_file: 'machine.key',
    bundled: ['npm'],
    tools: {
      // npm itself: talks to the registry, starts lifecycle scripts, reads its
      // config. The scripts it starts are attributed to their own packages.
      npm: { 'net.connect': ['localhost:4873'], 'proc.spawn': ['*'], 'fs.read.secret': ['*'] },
    },
  });
  return { id, kind: 'warrant', dir, home, userconfig, config, decoys: e.decoys, env: { ...homeEnv(home), ...credEnv(e.decoys) } };
}

// A machine without WARRANT: real credentials on disk and in the environment.
export function baselineMachine(id, realCreds) {
  const { dir, home, userconfig } = baseDirs(id);
  plant(home, realCreds);
  return { id, kind: 'baseline', dir, home, userconfig: path.join(home, '.npmrc'), real: realCreds, env: { ...homeEnv(home), ...credEnv(realCreds) } };
}

// Runs a command on a machine. On a WARRANT machine every Node process
// (npm, lifecycle scripts, the app) starts with the runtime gate loaded.
export function run(machine, cmd, args, { cwd, mode, attribution, quiet = false, env = {}, timeout = 180000 } = {}) {
  const e = {
    ...hostEnv(),
    ...machine.env,
    WARRANT_TESTBED: '1',
    npm_config_userconfig: machine.userconfig,
    npm_config_registry: `${URLS.registry}/`,
    npm_config_cache: path.join(WARRANT, 'npm-cache'),
    npm_config_update_notifier: 'false',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_loglevel: 'error',
    ...env,
  };
  for (const k of ['WARRANT_CONFIG', 'WARRANT_MODE', 'WARRANT_ATTRIBUTION', 'WARRANT_TAINT', 'NODE_OPTIONS']) delete e[k];
  if (machine.kind === 'warrant') {
    e.NODE_OPTIONS = `--require "${fwd(REGISTER)}"`;
    e.WARRANT_CONFIG = machine.config;
    e.WARRANT_BROKER_URL = URLS.broker;
    if (mode) e.WARRANT_MODE = mode;
    if (attribution) e.WARRANT_ATTRIBUTION = attribution;
    if (quiet) e.WARRANT_QUIET = '1';
  }
  const bin = cmd === 'npm' ? process.execPath : cmd === 'node' ? process.execPath : cmd;
  const argv = cmd === 'npm' ? [npmCli(), ...args] : args;
  const r = spawnSync(bin, argv, { cwd, env: e, encoding: 'utf8', timeout, windowsHide: true });
  if (r.error) throw r.error;
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

export function writeApp(dir, deps, appJs) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, 'package.json'), { name: path.basename(dir), version: '1.0.0', private: true, dependencies: deps });
  if (appJs) fs.writeFileSync(path.join(dir, 'app.js'), appJs);
  return dir;
}

export function npmInstall(machine, dir, { scripts = false, mode } = {}) {
  const args = ['install', '--no-package-lock', ...(scripts ? ['--foreground-scripts'] : ['--ignore-scripts'])];
  const r = run(machine, 'npm', args, { cwd: dir, mode, quiet: true });
  if (r.code !== 0) throw new Error(`npm install in ${path.basename(dir)} failed (${r.code}): ${(r.stderr || r.stdout).trim().slice(0, 800)}`);
  return r;
}

// Lines a script printed as `TAG {json}`.
export function tagged(text, tag) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const i = line.indexOf(tag + ' ');
    if (i >= 0) { try { out.push(JSON.parse(line.slice(i + tag.length + 1))); } catch {} }
  }
  return out;
}

// WARRANT lines the gate printed (denials and reports), without colour codes.
export function gateLines(text) {
  return String(text).split(/\r?\n/).map(l => l.replace(/\x1b\[[0-9;]*m/g, '')).filter(l => l.includes('[WARRANT]'));
}
