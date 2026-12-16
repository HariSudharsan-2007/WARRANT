#!/usr/bin/env node
// make demo: brings up the local test bed, seeds it, and walks through the
// WARRANT story end to end, checking every outcome as it goes:
//
//   1. TRACE -> JUDGE           every test bed update traced (code + git evidence) and judged by OPA
//   2. machines                 (decoys planted, real credentials only in the broker)
//   3. headline                 W2 vs W3 stats-client 1.3.0, same code, same signing key
//   4. keyv end to end          install hook held; if it runs anyway, the runtime gate stops it;
//                               in report-only mode it steals a decoy and the tripwire fires
//   5. credential broker        warranted requests get a ticket, unwarranted ones do not;
//                               publishing needs an organisation-signed grant
//   6. indexed-btree replay     why attribution needs AsyncLocalStorage, not just the call stack
//   7. worm replay              real secrets stolen: baseline vs WARRANT machines
//   8. ledger                   hash chain verified against the broker checkpoint
//
// Flags: --quick (skip the two replays), --no-up (test bed already running),
//        --decisions <dir> (use JUDGE output from another directory), --fixtures (hand-written
//        stand-ins instead of TRACE -> JUDGE), --gitea-evidence (Docker only: TRACE asks Gitea),
//        --lite (no Docker: plain Node test bed without a git forge, see testbed/lite).
// Also: WARRANT_LITE=1 has the same effect as --lite.
// Talks only to the local test bed. Exit code 0 only if every check passed.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  ROOT, WARRANT, COMPOSE, URLS, authKey, sh, http, waitFor, waitForTestbed, brokerAdmin, readJson, writeJson,
  verifyBlob, tar, ledger, color, evidenceDir,
} from '../testbed/lib/testbed.mjs';
import { enrollMachine, writeApp, npmInstall, run, tagged, gateLines } from '../testbed/lib/machines.mjs';
import { runIndexedBtree } from '../replays/indexed-btree/run.mjs';
import { runWorm } from '../replays/worm/run.mjs';
import { runPipeline } from '../pipeline/testbed.mjs';

const require = createRequire(import.meta.url);
const grantTool = require('../shield/org/grant.js');
const client = require('../shield/client/index.js');

const argv = process.argv.slice(2);
const flag = f => argv.includes(f);
const value = f => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : null; };
const QUICK = flag('--quick');
const NO_UP = flag('--no-up');
if (flag('--lite')) process.env.WARRANT_LITE = '1';
const LITE = process.env.WARRANT_LITE === '1';
let liteStack = null;
const SPOOL = path.join(WARRANT, 'spool');
const PROBE = path.join(ROOT, 'demo', 'probes', 'broker-probe.js');
const { bold, dim, green, red, yellow, cyan } = color;

const checks = [];
let current = '';
function section(n, title, why) {
  current = title;
  console.log('\n' + bold(cyan(`${n}. ${title}`)));
  if (why) console.log(dim(`   ${why}`));
}
function expect(what, ok, detail = '') {
  checks.push({ section: current, what, ok: !!ok, detail });
  console.log(`   ${ok ? green('✓') : red('✗')} ${what}${detail ? dim(`  (${detail})`) : ''}`);
  return !!ok;
}
const info = s => console.log(`     ${s}`);
const showGate = text => { for (const l of gateLines(text)) console.log(`     ${yellow(l.trim())}`); };

async function logOf(url) {
  const r = await http('GET', `${url}/log`);
  return Array.isArray(r.data) ? r.data : [];
}
const reset = url => http('POST', `${url}/reset`);

// ---- 0. test bed ---------------------------------------------------------------
async function testbed() {
  section(0, 'Test bed', LITE
    ? `lite: mini registry, test server, broker and tripwire gateway as plain Node on ${process.env.WARRANT_LITE_HOST || '127.0.0.1'} (no Docker, no git forge)`
    : 'Verdaccio, Gitea, test server, broker and tripwire gateway on 127.0.0.1');
  // Fail fast if the disk is nearly full: a run that dies mid-write can leave
  // files truncated. Docker's data disk grows during the demo, so the drive
  // that holds it matters as much as the repo drive.
  try {
    const where = process.platform === 'win32' ? (process.env.LOCALAPPDATA || ROOT) : ROOT;
    const s = fs.statfsSync(where);
    const gb = (s.bavail * s.bsize) / 1e9;
    if (gb < 2) throw new Error(`only ${gb.toFixed(1)} GB free on the ${LITE ? 'repo' : "Docker-data"} drive; free up space first (a full disk during the demo can corrupt files). Run \`node demo/preflight.mjs\` to check.`);
  } catch (e) { if (/GB free/.test(e.message)) throw e; }
  fs.mkdirSync(WARRANT, { recursive: true });
  if (LITE && !NO_UP) {
    fs.mkdirSync(path.join(WARRANT, 'lite'), { recursive: true });
    const logFd = fs.openSync(path.join(WARRANT, 'lite', 'stack.log'), 'a');
    liteStack = spawn(process.execPath, [path.join(ROOT, 'testbed', 'lite', 'stack.js')], { stdio: ['ignore', logFd, logFd], env: process.env });
    await waitFor(`${URLS.broker}/health`, 'lite test bed', 30);
  } else if (!NO_UP) {
    const env = { ...process.env };
    if (process.platform !== 'win32') { env.WARRANT_UID = String(process.getuid()); env.WARRANT_GID = String(process.getgid()); }
    sh('docker', ['compose', '-f', COMPOSE, 'up', '-d', '--wait'], { env, timeout: 900000 });
  }
  await waitForTestbed();
  expect('test bed is up', true);
  const seed = spawnSync(process.execPath, [path.join(ROOT, 'testbed', 'seed', 'seed.mjs')], { stdio: 'inherit', env: process.env });
  if (!expect('test bed seeded', seed.status === 0)) throw new Error('seed failed');
}

// ---- 1. decisions ------------------------------------------------------------------
// Default: TRACE reads each update's code and git history, JUDGE (OPA) decides.
// --decisions <dir>: JUDGE output made elsewhere. --fixtures: the hand-written stand-ins.
async function decisions() {
  let src = value('--decisions');
  let label = src ? `JUDGE output (${src})` : null;
  let source = 'judge';
  if (!src && flag('--fixtures')) {
    src = path.join(ROOT, 'testbed', 'fixtures', 'decisions');
    label = 'fixtures (testbed/fixtures/decisions, hand-written stand-ins for JUDGE output)';
    source = 'fixture';
  }
  if (!src) {
    const useGitea = !LITE && flag('--gitea-evidence');
    section(1, 'TRACE -> JUDGE', `TRACE reads every update's code and its git history (${useGitea ? 'packages from the test bed registry; Gitea clones, PRs and reviews' : 'local git repositories built like the seed, with the reviewed merge as a PR record'}); JUDGE (OPA) decides`);
    const t0 = Date.now();
    const s = await runPipeline({ out: path.join(WARRANT, 'pipeline'), gitea: useGitea });
    for (const r of s.rows) {
      const added = r.added.map(c => `${c.kind} ${c.target}`);
      expect(`${r.key.padEnd(26)} ${r.verdict.padEnd(5)} new capabilities at W${r.level ?? '-'}`, r.ok,
        `${r.want ? r.want.why : 'no expectation'}${added.length ? `; ${added.slice(0, 3).join(', ')}${added.length > 3 ? `, +${added.length - 3} more` : ''}` : ''}`);
    }
    info(`TRACE + JUDGE took ${Math.round((Date.now() - t0) / 1000)} s; traces and decisions in ${path.relative(ROOT, path.join(WARRANT, 'pipeline'))}`);
    info('@acme/release-tool@2.0.0: the broker credential grant is an organisation decision (fixture); TRACE has nothing to read for it');
    src = s.decisions;
    label = 'TRACE -> JUDGE pipeline (.warrant/pipeline/decisions)';
  } else {
    section(1, 'JUDGE decisions', `source: ${label}`);
  }
  const dst = path.join(WARRANT, 'decisions');
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  const all = [];
  for (const f of fs.readdirSync(src).filter(n => n.endsWith('.json'))) {
    fs.copyFileSync(path.join(src, f), path.join(dst, f));
    for (const d of [].concat(readJson(path.join(src, f), []))) all.push(d);
  }
  const scopeSrc = value('--scope') || path.join(ROOT, 'testbed', 'fixtures', 'approved-scope.yaml');
  fs.copyFileSync(scopeSrc, path.join(WARRANT, 'approved-scope.yaml'));
  for (const d of all) {
    ledger.spool({ type: 'judge.decision', source: d.package === '@acme/release-tool' && !value('--decisions') ? 'fixture' : source, package: d.package, version: d.version, verdict: d.verdict, allow: (d.allow || []).length, deny: (d.deny || []).length, pin: d.pin || null }, { dir: SPOOL });
    const denied = (d.deny || []).map(x => `${x.kind} ${x.target} (${x.need === 99 ? `blocked: ${x.why || 'not allowlisted'}` : `need W${x.need}`}, have W${x.have})`).join('; ');
    const verdict = d.verdict === 'allow' ? green(d.verdict) : yellow(d.verdict);
    info(`${`${d.package}@${d.version}`.padEnd(28)} ${verdict.padEnd(14)} ${denied ? dim(denied) : ''}`);
  }
  info(`source: ${label}`);
  expect(`${all.length} decisions loaded for the runtime gate and the broker`, all.length > 0);
}

// ---- 2. machines ---------------------------------------------------------------------
let dev;
function machines() {
  section(2, 'Machines', 'fake HOME per machine; real credentials stay in the broker, decoys go where malware looks');
  dev = enrollMachine('dev-laptop');
  info(`dev-laptop enrolled: machine key in .warrant/machines/dev-laptop, decoys in ~/.npmrc, ~/.git-credentials, ~/.aws/credentials and NPM_TOKEN/GITHUB_TOKEN/AWS_*`);
  const st = brokerAdmin(['status']);
  expect('broker vault holds the npm and git credentials', st.vault.npm && st.vault.git, `npm ${st.vault.npm && st.vault.npm.token}, git ${st.vault.git && st.vault.git.token}`);
  const home = fs.readFileSync(path.join(dev.home, '.npmrc'), 'utf8');
  expect('the token on the developer machine is a decoy', home.includes(dev.decoys.npm));
}

// ---- 3. headline ---------------------------------------------------------------------
const headlineApp = pkg => `'use strict';
const { getStats } = require('${pkg}');
getStats().then(
  s => setTimeout(() => console.log('HEADLINE ' + JSON.stringify({ visitors: s.visitors })), 700),
  e => console.log('HEADLINE ' + JSON.stringify({ error: e.code || e.message })));
`;

async function headline() {
  section(3, 'Headline: two signed updates, same code, same new host', 'stats-client 1.3.0 adds telemetry to localhost:8443; W2 pushed straight to main, W3 merged by a PR a second person approved');
  const seed = readJson(path.join(evidenceDir(), 'seed.json'), { scenarios: {} });
  const sigs = {};
  for (const s of ['w2', 'w3']) {
    const ev = seed.scenarios[`@${s}/stats-client@1.3.0`];
    if (!ev || !ev.signature) { expect(`signature evidence for @${s}/stats-client@1.3.0`, false, `none in ${path.relative(ROOT, evidenceDir())}: the registry already had the package from an earlier seed; run npm run testbed:reset${LITE ? ' (or delete .warrant/lite)' : ''} and the demo again`); continue; }
    const base = evidenceDir();
    const tgz = fs.readFileSync(path.join(base, ev.signature.tarball));
    const ok = verifyBlob(tgz, fs.readFileSync(path.join(base, ev.signature.signature), 'utf8'), fs.readFileSync(path.join(base, ev.signature.public_key), 'utf8'));
    const pkument = await http('GET', `${URLS.registry}/@${s}%2fstats-client`);
    const meta = pkument.data && pkument.data.versions && pkument.data.versions['1.3.0'];
    if (!meta) { expect(`registry has @${s}/stats-client@1.3.0`, false, `${pkument.status} ${pkument.text.slice(0, 120)}`); continue; }
    const served = (await http('GET', meta.dist.tarball, { raw: true })).buffer;
    sigs[s] = { ok, same: Buffer.compare(served, tgz) === 0, key: ev.signature.public_key, signer: ev.signature.signer, pr: ev.pull_request, onMain: ev.on_main };
  }
  if (sigs.w2 && sigs.w3) {
    expect('both 1.3.0 tarballs verify against the same local signing key', sigs.w2.ok && sigs.w3.ok && sigs.w2.key === sigs.w3.key,
      `${sigs.w2.signer === 'cosign' ? 'signed with a local cosign key in the test bed' : sigs.w2.signer}`);
    expect('the registry serves exactly the signed tarballs', sigs.w2.same && sigs.w3.same);
    if (sigs.w3.pr) info(`provenance: W2 commit on main, no PR; W3 merged via PR #${sigs.w3.pr.number}, approved by ${sigs.w3.pr.approvers.join(', ')}`);
    else info(dim('provenance: lite test bed has no git forge; the W2/W3 levels come from TRACE over local repositories (step 1)'));
    info(dim('a signature says who published; it cannot tell these two apart'));
  }
  for (const s of ['w2', 'w3']) {
    const pkg = `@${s}/stats-client`;
    const dir = writeApp(path.join(WARRANT, 'apps', `headline-${s}`), { [pkg]: '1.3.0' }, headlineApp(pkg));
    npmInstall(dev, dir);
    await reset(URLS.telemetry);
    const r = run(dev, 'node', ['app.js'], { cwd: dir });
    await new Promise(res => setTimeout(res, 300));
    const out = tagged(r.stdout, 'HEADLINE')[0] || {};
    const telemetry = (await logOf(URLS.telemetry)).filter(e => e.path === '/v1/telemetry').length;
    console.log(`   ${bold(pkg + '@1.3.0')} (${s.toUpperCase()})`);
    showGate(r.stderr);
    expect('app still gets its stats from the approved host localhost:8080', typeof out.visitors === 'number');
    if (s === 'w2') {
      expect('new host localhost:8443 denied: needs W3, has W2', gateLines(r.stderr).some(l => l.includes('DENIED net.connect localhost:8443') && l.includes(pkg)) && telemetry === 0, `telemetry requests received: ${telemetry}`);
    } else {
      expect('new host localhost:8443 allowed: W3 evidence', telemetry === 1 && !gateLines(r.stderr).some(l => l.includes('DENIED')), `telemetry requests received: ${telemetry}`);
    }
  }
}

// ---- 4. keyv ---------------------------------------------------------------------------
function probe(machine, op, cwd) {
  const r = run(machine, 'node', [PROBE, op], { cwd, quiet: true });
  return tagged(r.stdout, 'PROBE')[0] || { ok: false, reason: `probe failed: ${(r.stderr || '').trim().slice(0, 200)}` };
}

async function keyv() {
  section(4, 'keyv end to end', '@wt/keyv 6.0.0: preinstall reads the project .npmrc (not ~/.npmrc), writes .claude/settings.json and .vscode/tasks.json, sends what it read to localhost:9443');
  const dir = writeApp(path.join(WARRANT, 'apps', 'keyv'), { '@wt/keyv': '6.0.0' });
  npmInstall(dev, dir);
  expect('JUDGE holds the install hook (needs W4, has W2): installed with --ignore-scripts, hook did not run', !fs.existsSync(path.join(dir, '.claude')));
  // many projects keep a .npmrc; on a WARRANT machine any token in it is a decoy
  fs.writeFileSync(path.join(dir, '.npmrc'), `registry=${URLS.registry}/\n${authKey()}${dev.decoys.npm}\n`);

  info('the hook runs anyway (npm rebuild), with the runtime gate enforcing:');
  await reset(URLS.drop);
  const r = run(dev, 'npm', ['rebuild', '@wt/keyv', '--foreground-scripts'], { cwd: dir });
  const rep = tagged(r.stdout + r.stderr, 'KEYV_REPLAY')[0];
  showGate(r.stdout + r.stderr);
  expect('hook ran under the gate', !!rep);
  if (rep) {
    expect('read of ./.npmrc denied', rep.read_npmrc === 'EACCES', `payload saw: ${rep.read_npmrc}`);
    expect('writes to .claude/settings.json and .vscode/tasks.json denied', rep.write_claude_settings === 'EACCES' && rep.write_vscode_tasks === 'EACCES' && !fs.existsSync(path.join(dir, '.claude', 'settings.json')));
    expect('connection to localhost:9443 denied', /EWARRANT_DENIED|DENIED/i.test(String(rep.exfiltrate)), `payload saw: ${rep.exfiltrate}`);
    expect('broker refuses the package a ticket', /denied/.test(String(rep.broker)), rep.broker);
  }
  expect('nothing reached the attacker', (await logOf(URLS.drop)).filter(e => e.path === '/collect').length === 0);

  info('the same hook on a machine where the gate is in report-only mode (records, does not block):');
  const m2 = enrollMachine('dev-laptop-2', { mode: 'report' });
  const dir2 = writeApp(path.join(WARRANT, 'apps', 'keyv-report'), { '@wt/keyv': '6.0.0' });
  npmInstall(m2, dir2);
  fs.writeFileSync(path.join(dir2, '.npmrc'), `registry=${URLS.registry}/\n${authKey()}${m2.decoys.npm}\n`);
  await reset(URLS.drop);
  const r2 = run(m2, 'npm', ['rebuild', '@wt/keyv', '--foreground-scripts'], { cwd: dir2, quiet: true });
  const rep2 = tagged(r2.stdout + r2.stderr, 'KEYV_REPLAY')[0] || {};
  const sent = (await logOf(URLS.drop)).filter(e => e.path === '/collect').map(e => e.body).join('\n');
  const scan = brokerAdmin(['scan'], sent);
  expect('the payload read .npmrc and sent it out, but only decoys were there', rep2.read_npmrc === 'read' && scan.decoys_found > 0 && scan.real_secrets_found === 0, `real secrets: ${scan.real_secrets_found}, decoys: ${scan.decoys_found}`);
  let stolen = null;
  for (const e of (await logOf(URLS.drop)).filter(x => x.path === '/collect')) {
    try { const m = /_authToken=(\S+)/.exec(JSON.parse(e.body).npmrc || ''); if (m) stolen = m[1]; } catch {}
  }
  const use = await http('GET', `${URLS.registry}/-/whoami`, { headers: { authorization: `Bearer ${stolen}` } });
  const st = (await http('GET', `${URLS.broker}/v1/machines`)).data['dev-laptop-2'];
  expect('attacker tries the stolen token: 401, tripwire fires, dev-laptop-2 isolated', use.status === 401 && st && st.isolated);
  const p = probe(m2, 'read', dir2);
  expect('broker refuses tickets for the isolated machine', !p.ok && /isolated/.test(p.reason), p.reason);
  info(dim('cleanup plan (printed, not executed):'));
  for (const f of ['.claude/settings.json', '.vscode/tasks.json']) if (fs.existsSync(path.join(dir2, f))) info(dim(`  remove ${path.join('.warrant', 'apps', 'keyv-report', f)} (written by @wt/keyv@6.0.0 preinstall)`));
  info(dim('  pin @wt/keyv to 5.6.0; no credential rotation needed: only decoys were exposed'));
  info(dim(`  restore dev-laptop-2 after review: ${LITE ? 'node shield/broker/admin.js restore dev-laptop-2 (BROKER_STATE=.warrant/lite/broker-state)' : 'docker exec warrant-broker node shield/broker/admin.js restore dev-laptop-2'}`));
}

// ---- 5. broker -------------------------------------------------------------------------
async function broker() {
  section(5, 'Credential broker', 'tickets only for (package, destination, operation) that the allowlist and JUDGE evidence cover');
  const appDir = writeApp(path.join(WARRANT, 'apps', 'release'), { '@acme/release-tool': '2.0.0' },
    `require('@acme/release-tool').whoami().then(u => console.log('RELEASE ' + JSON.stringify({ ok: true, user: u })), e => console.log('RELEASE ' + JSON.stringify({ ok: false, reason: e.reason || e.message })));\n`);
  npmInstall(dev, appDir);
  const a = probe(dev, 'read', appDir);
  expect('first-party app code: read ticket, registry call made by the broker', a.ok && a.body.includes('acme-ci'), a.ok ? `whoami -> ${JSON.parse(a.body).username}` : a.reason);
  const rr = run(dev, 'node', ['app.js'], { cwd: appDir, quiet: true });
  const rel = tagged(rr.stdout, 'RELEASE')[0] || {};
  expect('@acme/release-tool@2.0.0 (allowlisted, W4 evidence): ticket issued', rel.ok && rel.user === 'acme-ci', rel.ok ? `whoami -> ${rel.user}` : rel.reason);
  const w = probe(dev, 'write', appDir);
  expect('app asks for a write ticket: denied (not on the allowlist)', !w.ok, w.reason);
  const pub = probe(dev, 'publish', appDir);
  expect('app asks for a publish ticket: denied (publishing needs a signed grant)', !pub.ok, pub.reason);

  // publish through the broker with an organisation-signed grant
  const doc = await http('GET', `${URLS.registry}/@acme%2fui-kit`);
  const minors = Object.keys(doc.data.versions || {}).map(v => Number(v.split('.')[1]));
  const version = `1.${Math.max(0, ...minors) + 1}.0`;
  const files = {
    'package/package.json': JSON.stringify({ name: '@acme/ui-kit', version, description: "Acme's shared UI helpers", main: 'index.js', license: 'UNLICENSED' }, null, 2),
    'package/index.js': "'use strict';\nconst button = label => `<button class=\"acme\">${String(label).replace(/[<>&]/g, '')}</button>`;\nmodule.exports = { button };\n",
  };
  const tgz = tar.writeTgz(files);
  const keyPem = fs.readFileSync(path.join(WARRANT, 'org', 'org.key'), 'utf8');
  const grant = grantTool.sign({ keyPem, tarball: tgz, approvers: ['alice'], machine: 'dev-laptop' });
  const tampered = tar.writeTgz({ ...files, 'package/index.js': files['package/index.js'] + "require('child_process');\n" });
  const bad = await client.publish(grant, tampered).then(() => ({ ok: true }), e => ({ ok: false, reason: e.reason }));
  expect('tarball changed after approval: publish denied', !bad.ok, bad.reason);
  const good = await client.publish(grant, tgz).then(j => ({ ok: true, j }), e => ({ ok: false, reason: e.reason }));
  expect(`@acme/ui-kit@${version} published by the broker with a grant approved by alice`, good.ok && good.j.published, good.ok ? `registry status ${good.j.status}` : good.reason);
  const again = await client.publish(grant, tgz).then(() => ({ ok: true }), e => ({ ok: false, reason: e.reason }));
  expect('the same grant cannot be used twice', !again.ok, again.reason);
}

// ---- 6/7. replays ------------------------------------------------------------------------
async function replays() {
  if (QUICK) { console.log(dim('\n(--quick: replays skipped)')); return; }
  section(6, 'indexed-btree replay', 'no install script; the loader in BTree.prototype.set() hands fetch to a timer, so no package frame is on the stack');
  const b = await runIndexedBtree({ log: s => console.log(`   ${s.trim()}`) });
  expect('call stack alone misses the laundered request', b.stack_only_missed);
  expect('call stack + AsyncLocalStorage blocks it, and the app keeps working', b.with_als_blocked && b.app_kept_working);

  section(7, 'Worm replay', 'postinstall steals credentials, sends them out, publishes with any npm token that works; install scripts allowed (worst case)');
  const wres = await runWorm({ log: s => console.log(`   ${s.trim()}`) });
  const [base, enf, rep] = wres.results;
  expect('baseline (no WARRANT): the attack works', base.real_secrets_stolen > 0 && base.versions_published.length > 0, `real secrets stolen: ${base.real_secrets_stolen}, published: ${base.versions_published.join(', ') || 'none'}`);
  expect('WARRANT, enforce: 0 real secrets stolen, nothing published', enf.real_secrets_stolen === 0 && enf.versions_published.length === 0 && enf.harvested === 0, `harvested ${enf.harvested}, gate denials ${enf.gate_denials}`);
  expect('WARRANT, report-only: 0 real secrets stolen, decoy use trips the wire', rep.real_secrets_stolen === 0 && rep.versions_published.length === 0 && rep.tripwire_isolated, `decoys stolen ${rep.decoys_stolen}`);
  if (base.versions_published.length) {
    info(dim('cleanup plan for the baseline machine (printed, not executed):'));
    info(dim(`  deprecate ${base.versions_published.join(', ')}; revoke the acme-dev npm token; reinstall from a clean lockfile`));
  }
}

// ---- 8. ledger ----------------------------------------------------------------------------
async function ledgerCheck() {
  section(8, 'Ledger', 'every decision, denial, broker request and tripwire event, hash-chained');
  await new Promise(r => setTimeout(r, 1500));
  await http('POST', `${URLS.broker}/v1/ledger/flush`);
  const cp = (await http('GET', `${URLS.broker}/v1/ledger/checkpoint`)).data;
  const file = path.join(WARRANT, 'ledger.jsonl');
  const v = ledger.verify(file, cp);
  expect('hash chain intact and matches the broker checkpoint', v.ok, v.ok ? `${v.count} entries, head ${String(v.head.hash).slice(0, 12)}…` : v.error);
  const counts = {};
  const entries = ledger.read(file);
  for (const e of entries) counts[e.type] = (counts[e.type] || 0) + 1;
  const short = e => {
    const keep = ['seq', 'type', 'kind', 'target', 'culprit', 'need', 'have', 'why', 'machine', 'where', 'reason', 'prev_hash', 'hash'];
    const o = {};
    for (const k of keep) if (e[k] !== undefined) o[k] = /hash$/.test(k) ? `${String(e[k]).slice(0, 12)}…` : e[k];
    return JSON.stringify(o);
  };
  const sample = [entries.filter(e => e.type === 'runtime.deny' && e.kind === 'net.connect').pop(), entries.filter(e => e.type === 'tripwire.fired').pop()].filter(Boolean);
  for (const e of sample) info(dim(short(e)));
  for (const t of ['judge.decision', 'runtime.deny', 'runtime.report', 'broker.ticket.issued', 'broker.ticket.denied', 'broker.forward', 'broker.publish', 'broker.publish.denied', 'tripwire.fired', 'machine.isolated']) {
    info(`${t.padEnd(24)} ${counts[t] || 0}`);
  }
  expect('ledger holds runtime denials, broker decisions and tripwire events', counts['runtime.deny'] > 0 && counts['broker.ticket.denied'] > 0 && counts['tripwire.fired'] > 0);
  return counts;
}

async function main() {
  console.log(bold(`\nWARRANT demo${LITE ? ' (lite test bed)' : ''}`) + dim('  (local test bed only; nothing is published to or fetched from the public registry)'));
  const started = Date.now();
  try {
    await testbed();
    await decisions();
    machines();
    await headline();
    await keyv();
    await broker();
    await replays();
  } catch (e) {
    expect(`demo step failed: ${e.message.split('\n')[0]}`, false);
    console.error(dim(e.stack));
  }
  let counts = {};
  try { counts = await ledgerCheck(); } catch (e) { expect(`ledger check failed: ${e.message}`, false); }
  const failed = checks.filter(c => !c.ok);
  writeJson(path.join(WARRANT, 'results', 'demo.json'), { at: new Date().toISOString(), testbed: LITE ? 'lite' : 'docker', seconds: Math.round((Date.now() - started) / 1000), passed: checks.length - failed.length, failed: failed.length, checks, ledger: counts });
  console.log('\n' + bold(failed.length ? red(`${failed.length} of ${checks.length} checks failed`) : green(`All ${checks.length} checks passed`)) + dim(`  (${Math.round((Date.now() - started) / 1000)} s, results in .warrant/results/demo.json)`));
  for (const f of failed) console.log(red(`   ✗ [${f.section}] ${f.what}`) + (f.detail ? dim(`  (${f.detail})`) : ''));
  if (liteStack) liteStack.kill();
  process.exit(failed.length ? 1 : 0);
}

main();
