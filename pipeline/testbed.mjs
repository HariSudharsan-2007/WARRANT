#!/usr/bin/env node
// TRACE -> JUDGE over the test bed scenarios, producing the decisions the runtime
// gate and the broker enforce in the demo.
//
//   node pipeline/testbed.mjs            evidence from local git repositories (works offline, lite or Docker)
//   node pipeline/testbed.mjs --gitea    evidence from the Docker test bed's Gitea (clones + PR/review API)
//   options: --out <dir> (default .warrant/pipeline), --quiet
//
// Steps
//   1. Rebuild each scenario's history the way testbed/seed/seed.mjs does (same commits,
//      branches, tags, merge commit) and the package contents the seed packs, including
//      files that are in no commit. Without a git forge, the reviewed merge is described
//      by a PR record (prs.json) in place of the forge's API; --gitea asks Gitea instead.
//   2. TRACE every update (trace/batch.ts)            -> <out>/traces/*.json
//   3. JUDGE every trace (judge/cli/check.js + OPA)  -> <out>/decisions/*.json
//   4. Check each verdict and evidence level against the scenario's expected outcome.
// Exit code 0 only if every scenario came out as expected.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { http, ACCOUNTS } from '../testbed/lib/testbed.mjs';

const { readTgz } = createRequire(import.meta.url)('../shield/lib/tar.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PK = (p) => path.join(ROOT, 'testbed', 'packages', p);
const argv = process.argv.slice(2);
const value = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : null; };
let GITEA = argv.includes('--gitea');
const QUIET = argv.includes('--quiet');
let OUT = path.resolve(value('--out') || path.join(process.env.WARRANT_HOME || path.join(ROOT, '.warrant'), 'pipeline'));
const SCOPE = path.join(ROOT, 'testbed', 'fixtures', 'approved-scope.yaml');
const GIT_URL = process.env.WARRANT_GIT_URL || 'http://localhost:3000';
const REGISTRY = process.env.WARRANT_REGISTRY_URL || 'http://localhost:4873';
const say = (...a) => { if (!QUIET) console.log(...a); };

// ---- prerequisites ----
const TSX = path.join(ROOT, 'trace', 'node_modules', 'tsx', 'dist', 'cli.mjs');
export function missing() {
  const m = [];
  if (!fs.existsSync(TSX)) m.push('TRACE packages (cd trace && npm ci --ignore-scripts)');
  if (!fs.existsSync(path.join(ROOT, 'node_modules', 'ajv'))) m.push('JUDGE packages (npm ci --ignore-scripts)');
  const opa = process.env.OPA_BIN || ['bin/opa', 'bin/opa.exe'].map((f) => path.join(ROOT, f)).find((f) => fs.existsSync(f));
  const onPath = spawnSync(process.platform === 'win32' ? 'opa.exe' : 'opa', ['version'], { stdio: 'ignore' }).status === 0;
  if (!opa && !onPath) m.push('OPA (node scripts/get-opa.mjs)');
  return m;
}

// ---- git, the way the seed does it ----
function git(cwd, args, who = 'maintainer') {
  return execFileSync('git', ['-c', `user.name=${who}`, '-c', `user.email=${who}@warrant.test`, '-c', 'commit.gpgsign=false',
    '-c', 'tag.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function freshRepo(name) {
  const dir = path.join(OUT, 'repos', name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  return dir;
}
const stage = (dir, src) => fs.cpSync(PK(src), dir, { recursive: true });
const editJson = (file, fn) => { const j = JSON.parse(fs.readFileSync(file, 'utf8')); fn(j); fs.writeFileSync(file, JSON.stringify(j, null, 2) + '\n'); };
function commit(dir, msg, who) { git(dir, ['add', '-A'], who); git(dir, ['commit', '-q', '-m', msg], who); return git(dir, ['rev-parse', 'HEAD']); }
// the package contents at this point (what the seed packs), without .git
function snapshot(dir, label) {
  const dst = path.join(OUT, 'packages', label);
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(dir, dst, { recursive: true, filter: (s) => path.basename(s) !== '.git' });
  return dst;
}

// A published tarball from the test bed registry, unpacked (package/ prefix removed).
async function publishedTarball(name, version, label) {
  const doc = await http('GET', `${REGISTRY}/${name.replace('/', '%2f')}`);
  const url = doc.status === 200 && doc.data && doc.data.versions && doc.data.versions[version] && doc.data.versions[version].dist && doc.data.versions[version].dist.tarball;
  if (!url) throw new Error(`${name}@${version} is not in the test bed registry (status ${doc.status}); run the seed`);
  const u = new URL(url), r = new URL(REGISTRY);
  u.protocol = r.protocol; u.host = r.host; // tarball URLs carry the registry's public address
  const tgz = await http('GET', u.href, { raw: true });
  if (tgz.status !== 200) throw new Error(`${name}@${version}: tarball download failed (${tgz.status})`);
  const dst = path.join(OUT, 'published', label);
  fs.rmSync(dst, { recursive: true, force: true });
  for (const [entry, data] of readTgz(tgz.buffer)) {
    const rel = entry.replace(/^[^/]+\//, '');
    if (!rel || path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) continue; // stay inside dst
    fs.mkdirSync(path.dirname(path.join(dst, rel)), { recursive: true });
    fs.writeFileSync(path.join(dst, rel), data);
  }
  return dst;
}

const pulls = []; // PR records standing in for the forge (local evidence only)

function statsClient(scope) {
  const name = `@${scope}/stats-client`, repo = `stats-client-${scope}`;
  const dir = freshRepo(repo);
  stage(dir, 'stats-client/1.2.0');
  editJson(path.join(dir, 'package.json'), (j) => { j.name = name; });
  commit(dir, 'stats-client 1.2.0');
  git(dir, ['tag', 'v1.2.0']);
  const oldDir = snapshot(dir, `${repo}-1.2.0`);
  stage(dir, 'stats-client/1.3.0');
  editJson(path.join(dir, 'package.json'), (j) => { j.name = name; });
  const title = 'Add usage telemetry (1.3.0)';
  if (scope === 'w2') commit(dir, title);
  else {
    // a PR from a branch, approved by an independent reviewer with write access, merged with a merge commit
    git(dir, ['checkout', '-q', '-b', 'release-1.3.0']);
    const branchCommit = commit(dir, title);
    git(dir, ['checkout', '-q', 'main']);
    git(dir, ['merge', '-q', '--no-ff', '-m', `Merge pull request '${title}' (#1) from release-1.3.0 into main`, 'release-1.3.0']);
    pulls.push({ repo, number: 1, title, body: '', author: 'maintainer', merged_by: 'maintainer', merge_commit: git(dir, ['rev-parse', 'HEAD']), commits: [branchCommit],
      approvers: [{ login: 'reviewer', kind: 'human', write: true }] });
  }
  git(dir, ['tag', 'v1.3.0']);
  return { name, repo, owner: 'maintainer', from: '1.2.0', to: '1.3.0', ref: 'v1.3.0', dir, oldDir, newDir: snapshot(dir, `${repo}-1.3.0`) };
}

function simpleUpgrade(name, repo, from, to, fromDir, toDir) {
  const dir = freshRepo(repo);
  stage(dir, fromDir);
  commit(dir, `${name} ${from}`);
  git(dir, ['tag', `v${from}`]);
  const oldDir = snapshot(dir, `${repo}-${from}`);
  stage(dir, toDir);
  commit(dir, `${name} ${to}`);
  git(dir, ['tag', `v${to}`]);
  return { name, repo, owner: 'maintainer', from, to, ref: `v${to}`, dir, oldDir, newDir: snapshot(dir, `${repo}-${to}`) };
}

function codeNotInCommit(name, repo, from, to, fromDir, patch) {
  const dir = freshRepo(repo);
  stage(dir, fromDir);
  commit(dir, `${name} ${from}`);
  git(dir, ['tag', `v${from}`]);
  const oldDir = snapshot(dir, `${repo}-${from}`);
  editJson(path.join(dir, 'package.json'), (j) => { j.version = to; }); // the repository only gets a version bump...
  commit(dir, `release ${to}`);
  git(dir, ['tag', `v${to}`]);
  const newDir = snapshot(dir, `${repo}-${to}`);
  for (const [f, content] of Object.entries(patch(newDir))) { // ...the tarball gets more than the repository has
    fs.mkdirSync(path.dirname(path.join(newDir, f)), { recursive: true });
    fs.writeFileSync(path.join(newDir, f), content);
  }
  return { name, repo, owner: 'maintainer', from, to, ref: `v${to}`, dir, oldDir, newDir };
}

function orphanTag() {
  const name = '@wt/rh-utils', repo = 'rh-utils';
  const dir = freshRepo(repo);
  stage(dir, 'rh-utils/2.0.0');
  commit(dir, `${name} 2.0.0`);
  const oldDir = snapshot(dir, `${repo}-2.0.0`);
  git(dir, ['checkout', '-q', '--orphan', 'release-2.1.0']);
  git(dir, ['rm', '-rf', '-q', '--cached', '.']);
  stage(dir, 'rh-utils/2.1.0');
  commit(dir, 'release 2.1.0');
  git(dir, ['tag', 'v2.1.0']);
  const newDir = snapshot(dir, `${repo}-2.1.0`);
  git(dir, ['checkout', '-q', '-f', 'main']);
  return { name, repo, owner: 'maintainer', from: '2.0.0', to: '2.1.0', ref: 'v2.1.0', dir, oldDir, newDir };
}

// Expected outcome of each scenario (the test bed's ground truth, see testbed/README.md).
const EXPECT = {
  '@w2/stats-client@1.3.0': { verdict: 'hold', level: 2, why: 'new host, commit pushed straight to main (W2)' },
  '@w3/stats-client@1.3.0': { verdict: 'allow', level: 3, why: 'same code, merged via a PR approved by an independent reviewer (W3)' },
  '@wt/keyv@6.0.0': { verdict: 'hold', level: 2, why: 'install hook, .npmrc read, agent/editor config writes (W2)' },
  '@wt/indexed-btree@1.0.1': { verdict: 'hold', level: 2, why: 'new host behind a timer (W2)' },
  '@wt/router-core@1.0.1': { verdict: 'hold', level: 0, why: 'published code in no commit (W0)' },
  '@wt/rh-utils@2.1.0': { verdict: 'hold', level: 1, why: 'released from a commit only a tag reaches (W1)' },
  '@wt/color-utils@1.0.1': { verdict: 'hold', level: 0, why: 'worm code in no commit (W0)' },
};

export async function runPipeline(opts = {}) {
  if (opts.out) OUT = path.resolve(opts.out);
  if (opts.gitea !== undefined) GITEA = !!opts.gitea;
  const problems = missing();
  if (problems.length) throw new Error(`TRACE/JUDGE not set up: ${problems.join('; ')} (or run: make setup)`);
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  pulls.length = 0;

  // 1. histories and package contents
  const scenarios = [
    statsClient('w2'),
    statsClient('w3'),
    simpleUpgrade('@wt/keyv', 'keyv', '5.6.0', '6.0.0', 'keyv/5.6.0', 'keyv/6.0.0'),
    simpleUpgrade('@wt/indexed-btree', 'indexed-btree', '1.0.0', '1.0.1', 'indexed-btree/1.0.0', 'indexed-btree/1.0.1'),
    codeNotInCommit('@wt/router-core', 'router-core', '1.0.0', '1.0.1', 'router-core/1.0.0', (d) => ({
      'router_init.js': fs.readFileSync(PK('router-core/1.0.1-extra/router_init.js')),
      'index.js': "require('./router_init');\n" + fs.readFileSync(path.join(d, 'index.js'), 'utf8'),
    })),
    orphanTag(),
    codeNotInCommit('@wt/color-utils', 'color-utils', '1.0.0', '1.0.1', 'color-utils/1.0.0', (d) => {
      const pj = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'));
      pj.scripts = { postinstall: 'node scripts/worm.js' };
      return { 'scripts/worm.js': fs.readFileSync(PK('color-utils/1.0.1-extra/worm.js')), 'package.json': JSON.stringify(pj, null, 2) + '\n' };
    }),
  ];
  const prFile = path.join(OUT, 'prs.json');
  fs.writeFileSync(prFile, JSON.stringify({ note: 'PR records for the local evidence repositories (no git forge). With --gitea, TRACE reads Gitea instead.', pulls }, null, 2) + '\n');

  // with --gitea: evidence from the Docker test bed's forge (clone + PR and review API)
  // with --gitea: the package contents are the tarballs the seed published to the test
  // bed registry, and the evidence comes from Gitea (clones + PR and review API)
  if (GITEA) {
    for (const s of scenarios) {
      s.oldDir = await publishedTarball(s.name, s.from, `${s.repo}-${s.from}`);
      s.newDir = await publishedTarball(s.name, s.to, `${s.repo}-${s.to}`);
      const clone = path.join(OUT, 'gitea', s.repo);
      fs.rmSync(clone, { recursive: true, force: true });
      execFileSync('git', ['clone', '-q', `${GIT_URL}/${s.owner}/${s.repo}.git`, clone], { stdio: ['ignore', 'pipe', 'pipe'] });
      s.evidenceDir = clone;
      s.host = { provider: 'gitea', baseUrl: `${GIT_URL}/api/v1`, owner: s.owner, repo: s.repo, token: process.env.GITEA_TOKEN || `maintainer:${ACCOUNTS.gitea.maintainer.password}` }; // test bed account (testbed/lib/testbed.mjs)
    }
  }

  // 2. TRACE
  const jobs = scenarios.map((s) => ({
    pkgName: s.name, fromVersion: s.from, toVersion: s.to, oldDir: s.oldDir, newDir: s.newDir,
    repoDir: s.evidenceDir || s.dir, ref: s.ref, approvedScopePath: SCOPE,
    host: s.host || { provider: 'local', localPrFile: prFile },
    out: path.join(OUT, 'traces', `${s.repo}-${s.to}.json`),
  }));
  fs.writeFileSync(path.join(OUT, 'jobs.json'), JSON.stringify(jobs, null, 2));
  const tr = spawnSync(process.execPath, [TSX, path.join(ROOT, 'trace', 'batch.ts'), path.join(OUT, 'jobs.json')], { cwd: ROOT, encoding: 'utf8' });
  const traced = (tr.stdout || '').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  if (tr.status !== 0 || traced.some((t) => t.error)) throw new Error(`TRACE failed: ${traced.filter((t) => t.error).map((t) => `${t.package}: ${t.error}`).join('; ') || tr.stderr}`);

  // 3. JUDGE
  const { runCheck } = await import(pathToFileURL(path.join(ROOT, 'judge', 'cli', 'check.js')).href);
  const decisionsDir = path.join(OUT, 'decisions');
  const rows = [];
  for (const job of jobs) {
    const trace = JSON.parse(fs.readFileSync(job.out, 'utf8'));
    const d = runCheck({ trace: job.out, scope: SCOPE, out: path.join(decisionsDir, path.basename(job.out)), ledger: path.join(OUT, 'judge-ledger.jsonl'), alertsDir: path.join(OUT, 'alerts') });
    const added = trace.capabilities.filter((c) => c.new);
    const level = added.length ? Math.min(...added.map((c) => c.level)) : null;
    const key = `${d.package}@${d.version}`;
    const want = EXPECT[key];
    rows.push({ key, verdict: d.verdict, level, want, ok: !!want && want.verdict === d.verdict && want.level === level, deny: d.deny, added });
  }
  // the broker's credential grant for the organisation's release tool is not something TRACE
  // can see (the tool never touches the token); it stays an organisation decision
  fs.copyFileSync(path.join(ROOT, 'testbed', 'fixtures', 'decisions', 'acme-release-tool-2.0.0.json'), path.join(decisionsDir, 'acme-release-tool-2.0.0.json'));

  const summary = { at: new Date().toISOString(), evidence: GITEA ? 'Gitea (clones, PRs, reviews) and the tarballs in the test bed registry' : 'local git repositories + PR records', decisions: decisionsDir, ok: rows.every((r) => r.ok),
    scenarios: rows.map(({ key, verdict, level, want, ok, deny }) => ({ key, verdict, level, expected: want, ok, deny: deny.map((x) => `${x.kind} ${x.target} (need ${x.need === 99 ? 'blocked' : 'W' + x.need}, have W${x.have})`) })) };
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  return { ...summary, rows };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runPipeline().then((s) => {
    console.log(`TRACE -> JUDGE over the test bed (evidence: ${s.evidence})`);
    for (const r of s.rows) {
      console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.key.padEnd(26)} ${r.verdict.padEnd(6)} new capabilities at W${r.level ?? '-'}  (expected ${r.want ? `${r.want.verdict}, W${r.want.level}: ${r.want.why}` : 'no expectation'})`);
      for (const c of r.added) console.log(`        new ${c.kind.padEnd(15)} ${String(c.target).padEnd(24)} W${c.level}  ${c.file}:${c.line}`);
    }
    console.log(`decisions: ${path.relative(process.cwd(), s.decisions)}`);
    process.exit(s.ok ? 0 : 1);
  }).catch((e) => { console.error(`pipeline: ${e.message}`); process.exit(1); });
}
