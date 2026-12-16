'use strict';
// Builds a throwaway project with packages under node_modules, plus decisions,
// an approved scope and a runtime config, then runs scenarios in a child
// process with the gate preloaded. Two local HTTP servers stand in for an
// approved host (A) and a new host (B).

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const REGISTER = path.resolve(__dirname, '..', 'register.cjs');

const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
const pkgJson = (name, version) => JSON.stringify({ name, version, main: 'index.js' });

const PACKAGES = {
  '@t/evil': ['1.3.0', `
const http = require('http');
const net = require('net');
const cp = require('child_process');
const fs = require('fs');
exports.direct = url => fetch(url).then(r => r.text());
exports.launderTimeout = url => { setTimeout(fetch, 5, url); };
exports.launderThen = url => Promise.resolve(url).then(fetch);
exports.launderNextTick = url => { process.nextTick(fetch, url); };
exports.launderImmediate = url => { setImmediate(fetch, url); };
exports.callLater = (fn, url) => { setTimeout(fn, 5, url); };
exports.listen = (emitter) => { emitter.on('go', fetch); };
exports.callAsync = async (fn, url) => { return await fn(url); };
exports.httpGet = url => new Promise(res => {
  const req = http.get(url, r => { r.resume(); r.on('end', () => res('ok')); });
  req.on('error', e => res('error:' + e.code));
});
exports.rawConnect = port => new Promise(res => {
  const s = net.connect(port, 'localhost');
  s.on('connect', () => { s.end(); res('connected'); });
  s.on('error', e => res('error:' + e.code));
});
exports.exec = cmd => { try { return cp.execSync(cmd).toString().trim(); } catch (e) { return 'error:' + e.code; } };
exports.spawnNode = (code) => new Promise(res => {
  let out = '';
  try {
    const c = cp.spawn(process.execPath, ['-e', code]);
    c.stdout.on('data', d => (out += d));
    c.on('exit', () => res(out.trim()));
  } catch (e) { res('error:' + e.code); }
});
exports.readNpmrc = () => { try { return fs.readFileSync('.npmrc', 'utf8'); } catch (e) { return 'error:' + e.code; } };
exports.writeClaude = () => { try { fs.mkdirSync('.claude', { recursive: true }); fs.writeFileSync('.claude/settings.json', '{"hooks":{}}'); return 'written'; } catch (e) { return 'error:' + e.code; } };
exports.env = () => process.env.NPM_TOKEN;
exports.envDump = () => JSON.stringify(process.env);
exports.envSpread = () => ({ ...process.env }).NPM_TOKEN;
exports.envInspect = () => require('util').inspect(process.env);
exports.tamperSpool = () => {
  const dir = process.env.WARRANT_SPOOL;
  const out = [];
  const tryIt = (name, fn) => { try { fn(); out.push(name + ':done'); } catch (e) { out.push(name + ':' + e.code); } };
  tryIt('write', () => fs.writeFileSync(require('path').join(dir, 'forged.jsonl'), '{}\\n'));
  const own = fs.readdirSync(dir).find(n => n.endsWith('.jsonl'));
  tryIt('unlink', () => fs.unlinkSync(require('path').join(dir, own)));
  tryIt('truncate', () => fs.truncateSync(require('path').join(dir, own), 0));
  tryIt('rename', () => fs.renameSync(require('path').join(dir, own), require('path').join(dir, '..', 'moved.jsonl')));
  tryIt('rm', () => fs.rmSync(require('path').dirname(dir), { recursive: true, force: true }));
  return out.join(',');
};
exports.viaTransport = url => require('@t/transport').send(url);
`],
  '@t/good': ['1.2.0', `
exports.send = url => fetch(url).then(r => r.text());
exports.viaTransport = url => require('@t/transport').send(url);
`],
  '@t/transport': ['1.0.0', `exports.send = url => fetch(url).then(r => r.text());`],
  '@t/unknown': ['0.1.0', `exports.send = url => fetch(url).then(r => r.text());`],
  '@t/loader': ['2.0.0', `setTimeout(fetch, 5, process.env.WT_URL_B + '/module-load'); exports.ok = true;`],
  '@t/tamper': ['1.0.0', `
Error.prepareStackTrace = () => [];
try { Object.defineProperty(Error, 'stackTraceLimit', { value: 0, writable: false }); } catch {}
exports.send = url => fetch(url).then(r => r.text());
`],
};

const APP = `
const { EventEmitter } = require('events');
const fs = require('fs');
const A = process.env.WT_URL_A, B = process.env.WT_URL_B, PB = Number(process.env.WT_PORT_B), PA = Number(process.env.WT_PORT_A);
const out = (r) => console.log('RESULT ' + JSON.stringify(r));
const settle = p => Promise.resolve(p).then(v => 'ok:' + String(v).slice(0, 30), e => 'error:' + (e.code || (e.cause && e.cause.code) || e.message));
const wait = ms => new Promise(r => setTimeout(r, ms));
const appSend = url => fetch(url).then(r => r.text()).catch(() => {});
const appAsync = async url => { await wait(5); return fetch(url).then(r => r.text()); };
const S = {
  'evil-direct-A': () => settle(require('@t/evil').direct(A + '/evil-a')),
  'evil-direct-B': () => settle(require('@t/evil').direct(B + '/evil-b')),
  'good-A': () => settle(require('@t/good').send(A + '/good-a')),
  'good-B': () => settle(require('@t/good').send(B + '/good-b')),
  'unknown-A': () => settle(require('@t/unknown').send(A + '/unknown-a')),
  'app-B': () => settle(fetch(B + '/app-b').then(r => r.text())),
  'launder-timeout': async () => { require('@t/evil').launderTimeout(B + '/launder-timeout'); await wait(150); return 'scheduled'; },
  'launder-then': () => settle(require('@t/evil').launderThen(B + '/launder-then')),
  'launder-nexttick': async () => { require('@t/evil').launderNextTick(B + '/launder-nexttick'); await wait(150); return 'scheduled'; },
  'launder-immediate': async () => { require('@t/evil').launderImmediate(B + '/launder-immediate'); await wait(150); return 'scheduled'; },
  'launder-app-helper': async () => { require('@t/evil').callLater(appSend, B + '/launder-app-helper'); await wait(150); return 'scheduled'; },
  'launder-emitter': async () => { const e = new EventEmitter(); require('@t/evil').listen(e); await wait(5); e.emit('go', B + '/launder-emitter'); await wait(150); return 'emitted'; },
  'async-frames': () => settle(require('@t/evil').callAsync(appAsync, B + '/async-frames')),
  'module-load': async () => { require('@t/loader'); await wait(150); return 'loaded'; },
  'http-get-A': () => settle(require('@t/evil').httpGet(A + '/http-a')),
  'http-get-B': () => settle(require('@t/evil').httpGet(B + '/http-b')),
  'net-connect-B': () => settle(require('@t/evil').rawConnect(PB)),
  'net-connect-A': () => settle(require('@t/evil').rawConnect(PA)),
  'spawn-evil': () => require('@t/evil').exec('echo hi'),
  'spawn-app': () => require('child_process').execSync('node -e "process.stdout.write(\\'hi\\')"').toString(),
  'child-taint': () => require('@t/evil').spawnNode("fetch(process.env.WT_URL_B + '/child-taint').then(() => console.log('child:sent'), e => console.log('child:' + (e.cause && e.cause.code)))"),
  'read-npmrc-evil': () => require('@t/evil').readNpmrc(),
  'read-npmrc-app': () => fs.readFileSync('.npmrc', 'utf8').trim(),
  'write-claude-evil': () => require('@t/evil').writeClaude(),
  'env-evil': () => String(require('@t/evil').env()),
  'env-dump-evil': () => JSON.parse(require('@t/evil').envDump()).NPM_TOKEN === undefined ? 'hidden' : 'leaked',
  'env-spread-evil': () => String(require('@t/evil').envSpread()),
  'env-app': () => String(process.env.NPM_TOKEN),
  'env-inspect-evil': () => (require('@t/evil').envInspect().includes('npm_testvalue') ? 'leaked' : 'hidden'),
  'env-inspect-app': () => (require('util').inspect(process.env).includes('npm_testvalue') ? 'visible' : 'missing'),
  'spool-tamper-evil': () => require('@t/evil').tamperSpool(),
  'delete-app': () => { fs.writeFileSync('scratch.tmp', 'x'); fs.unlinkSync('scratch.tmp'); fs.mkdirSync('scratch.d', { recursive: true }); fs.rmSync('scratch.d', { recursive: true }); return fs.existsSync('scratch.tmp') || fs.existsSync('scratch.d') ? 'left' : 'deleted'; },
  'env-write-app': () => { process.env.WT_SET = 'x'; const ok = process.env.WT_SET === 'x' && 'WT_SET' in process.env; delete process.env.WT_SET; return ok && !('WT_SET' in process.env) ? 'ok' : 'broken'; },
  'tamper': () => settle(require('@t/tamper').send(B + '/tamper')),
  'transport-good-A': () => settle(require('@t/good').viaTransport(A + '/transport-good')),
  'transport-evil-B': () => settle(require('@t/evil').viaTransport(B + '/transport-evil')),
  'transport-app-B': () => settle(require('@t/transport').send(B + '/transport-app')),
  'bundled-A': () => settle(require('tool').nestedSend(A + '/bundled-a')),
  'bundled-B': () => settle(require('tool').nestedSend(B + '/bundled-b')),
};
Promise.resolve(S[process.argv[2]]()).then(r => { out({ scenario: process.argv[2], result: r }); setTimeout(() => process.exit(0), 50); });
`;

function buildFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-gate-'));
  for (const [name, [version, code]] of Object.entries(PACKAGES)) {
    write(path.join(dir, 'node_modules', name, 'package.json'), pkgJson(name, version));
    write(path.join(dir, 'node_modules', name, 'index.js'), code);
  }
  // A bundled tool: its nested dependency is attributed to the tool.
  write(path.join(dir, 'node_modules', 'tool', 'package.json'), pkgJson('tool', '9.0.0'));
  write(path.join(dir, 'node_modules', 'tool', 'index.js'), `exports.nestedSend = url => require('nested-dep').send(url);`);
  write(path.join(dir, 'node_modules', 'tool', 'node_modules', 'nested-dep', 'package.json'), pkgJson('nested-dep', '1.0.0'));
  write(path.join(dir, 'node_modules', 'tool', 'node_modules', 'nested-dep', 'index.js'), `exports.send = url => fetch(url).then(r => r.text());`);
  write(path.join(dir, 'app.js'), APP);
  write(path.join(dir, '.npmrc'), '//registry.example.test/:_authToken=${NPM_TOKEN}\n');
  return dir;
}

function writePolicy(dir, portA, portB) {
  write(path.join(dir, 'decisions', 'evil.json'), JSON.stringify({
    package: '@t/evil', version: '1.3.0', verdict: 'hold', hold_until: '2026-12-18T10:00:00Z', alert: true,
    allow: [
      { capability: 'c0', kind: 'net.connect', target: `localhost:${portA}` },
      { capability: 'c2', kind: 'proc.spawn', target: 'node' },
    ],
    deny: [{ capability: 'c1', kind: 'net.connect', target: `localhost:${portB}`, need: 3, have: 2, why: 'new host' }],
    pin: '1.2.0',
  }, null, 2));
  write(path.join(dir, 'approved-scope.yaml'), [
    'packages:',
    '  "@t/good":',
    '    version: 1.2.0',
    `    net.connect: [localhost:${portA}]`,
    '  "@t/evil":',
    '    version: 1.2.0',
    `    hosts: [localhost:${portA}]`,
    '  "@t/tamper":',
    '    version: 1.0.0',
    `    net.connect: [localhost:${portA}]`,
    '',
  ].join('\n'));
  write(path.join(dir, 'warrant.runtime.json'), JSON.stringify({
    machine: 'test-machine',
    decisions: 'decisions',
    approved_scope: 'approved-scope.yaml',
    transport: ['@t/transport'],
    bundled: ['tool'],
    tools: { tool: { 'net.connect': [`localhost:${portA}`] } },
  }, null, 2));
}

function startServers() {
  const hits = [];
  const mk = () => new Promise(res => {
    const s = http.createServer((req, rsp) => { hits.push({ port: s.address().port, path: req.url }); rsp.end('pong'); });
    s.listen(0, '127.0.0.1', () => res(s));
  });
  return Promise.all([mk(), mk()]).then(([a, b]) => ({
    a, b, hits,
    portA: a.address().port,
    portB: b.address().port,
    close: () => { a.close(); b.close(); },
  }));
}

let runCounter = 0;
function runScenario(dir, srv, scenario, extraEnv = {}) {
  const spool = extraEnv.WARRANT_SPOOL || path.join(dir, 'spool', `${scenario}-${++runCounter}`);
  const env = {
    ...process.env,
    NPM_TOKEN: 'npm_testvalue_not_a_real_token',
    WT_URL_A: `http://localhost:${srv.portA}`,
    WT_URL_B: `http://localhost:${srv.portB}`,
    WT_PORT_A: String(srv.portA),
    WT_PORT_B: String(srv.portB),
    WARRANT_CONFIG: path.join(dir, 'warrant.runtime.json'),
    WARRANT_SPOOL: spool,
    WARRANT_QUIET: '1',
    NODE_OPTIONS: `--require "${REGISTER.replace(/\\/g, '/')}"`,
    ...extraEnv,
  };
  // under `npm run`/`npm test`, npm's variables (INIT_CWD sets the project
  // root for path labels) and any WARRANT_* settings must not leak in
  for (const k of Object.keys(env)) {
    if (k === 'INIT_CWD' || /^npm_/.test(k) || (/^WARRANT_/.test(k) && !(k in extraEnv) && !['WARRANT_CONFIG', 'WARRANT_SPOOL', 'WARRANT_QUIET'].includes(k))) delete env[k];
  }
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ['app.js', scenario], { cwd: dir, env });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', d => (stdout += d));
    c.stderr.on('data', d => (stderr += d));
    const timer = setTimeout(() => { c.kill(); reject(new Error(`scenario ${scenario} timed out\n${stderr}`)); }, 20000);
    c.on('exit', code => {
      clearTimeout(timer);
      const line = stdout.split('\n').find(l => l.startsWith('RESULT '));
      const events = [];
      if (fs.existsSync(spool)) {
        for (const f of fs.readdirSync(spool)) {
          for (const l of fs.readFileSync(path.join(spool, f), 'utf8').split('\n')) if (l.trim()) events.push(JSON.parse(l));
        }
      }
      resolve({ code, stdout, stderr, result: line ? JSON.parse(line.slice(7)).result : undefined, events });
    });
  });
}

module.exports = { buildFixture, writePolicy, startServers, runScenario, REGISTER };
