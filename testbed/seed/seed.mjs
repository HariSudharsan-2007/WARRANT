#!/usr/bin/env node
// Seeds the WARRANT test bed. Run after the containers are up:
//   docker compose -f testbed/docker-compose.yml up -d --wait
//   node testbed/seed/seed.mjs
// Needs Node 22+, git and docker. Talks only to the local test bed.
// To start over: node testbed/seed/reset.mjs (removes containers and volumes).
//
// What it builds (git history in Gitea, tarballs in Verdaccio):
//   @w2/stats-client 1.2.0 -> 1.3.0   1.3.0 pushed straight to main          (W2)
//   @w3/stats-client 1.2.0 -> 1.3.0   1.3.0 merged by a PR a reviewer approved (W3)
//       both 1.3.0 tarballs signed with the same local cosign key
//   @wt/keyv 5.6.0 -> 6.0.0           preinstall reads .npmrc, writes agent/editor config (W2)
//   @wt/indexed-btree 1.0.0 -> 1.0.1  loader inside BTree.prototype.set(), no install script (W2)
//   @wt/router-core 1.0.0 -> 1.0.1    published file in no commit (W0, TanStack-style)
//   @wt/rh-utils 2.0.0 -> 2.1.0       published from a commit reachable only by a tag (W1)
//   @wt/color-utils 1.0.0 -> 1.0.1    worm replay, published code in no commit (W0)
//   @acme/ui-kit 1.0.0                the organisation's own package (worm target)
//   @acme/release-tool 2.0.0          organisation tool that uses the broker (reviewed PR)
// It also puts the organisation's CI credentials (npm and git) into the
// broker vault and registers the organisation publish key with the broker.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import {
  ROOT, WARRANT, URLS, ACCOUNTS, LITE, sh, docker, brokerAdmin, http, waitForTestbed, npmLogin,
  isPublished, publishTarball, packDir, writeJson, sleep, color, verifyBlob, evidenceDir } from '../lib/testbed.mjs';
import { versionManifest, fetchTarball } from '../../pipeline/registry.mjs';

const require = createRequire(import.meta.url);
const grantTool = require('../../shield/org/grant.js');

process.env.GIT_TERMINAL_PROMPT = '0';
const PK = p => path.join(ROOT, 'testbed', 'packages', p);
const EVID = evidenceDir();
const COSIGN_IMAGE = process.env.COSIGN_IMAGE || 'ghcr.io/sigstore/cosign/cosign:v2.4.1';
const G = ACCOUNTS.gitea;
const say = (...a) => console.log(color.green('  ✓'), ...a);
const note = (...a) => console.log(color.dim('  •'), ...a);

// ---- Gitea -------------------------------------------------------------------
const basic = u => 'Basic ' + Buffer.from(`${u}:${G[u].password}`).toString('base64');
async function gitea(method, p, { as = 'maintainer', body, ok = [200, 201, 204] } = {}) {
  const r = await http(method, `${URLS.git}/api/v1${p}`, { headers: { authorization: basic(as) }, json: body });
  if (!ok.includes(r.status)) throw new Error(`${method} ${p} -> ${r.status} ${r.text.slice(0, 300)}`);
  return r.data;
}

function giteaUser(name) {
  if (LITE) return;
  const u = G[name];
  try {
    docker(['exec', '-u', 'git', 'warrant-gitea', 'gitea', 'admin', 'user', 'create',
      '--username', name, '--password', u.password, '--email', u.email,
      '--must-change-password=false', ...(u.admin ? ['--admin'] : [])]);
    say(`git user ${name}`);
  } catch (e) {
    if (!/already exists/i.test(e.message)) throw e;
    note(`git user ${name} already exists`);
  }
}

async function ensureRepo(owner, repo, description) {
  if (LITE) return;
  await gitea('POST', '/user/repos', { as: owner, ok: [201, 409], body: { name: repo, default_branch: 'main', private: false, description } });
}

const remote = (owner, repo) => `http://${owner}:${encodeURIComponent(G[owner].password)}@localhost:3000/${owner}/${repo}.git`;
function git(cwd, args, who = 'maintainer') {
  if (LITE) return '';
  const email = (G[who] && G[who].email) || `${who}@warrant.test`;
  return sh('git', ['-c', `user.name=${who}`, '-c', `user.email=${email}`, '-c', 'credential.helper=',
    '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd });
}

function workdir(name) { return fs.mkdtempSync(path.join(os.tmpdir(), `wt-seed-${name.replace(/[@/]/g, '_')}-`)); }
function stage(work, src) { fs.cpSync(src, work, { recursive: true }); }
function editJson(file, fn) { const j = JSON.parse(fs.readFileSync(file, 'utf8')); fn(j); fs.writeFileSync(file, JSON.stringify(j, null, 2) + '\n'); }

async function mergeViaPR(owner, repo, work, branch, title) {
  if (LITE) return null;
  await gitea('PUT', `/repos/${owner}/${repo}/collaborators/reviewer`, { as: owner, body: { permission: 'write' } });
  await gitea('POST', `/repos/${owner}/${repo}/branch_protections`, {
    as: owner, ok: [201, 403, 422],
    body: { rule_name: 'main', enable_push: false, required_approvals: 1, block_on_rejected_reviews: true },
  });
  git(work, ['checkout', '-b', branch], owner);
  git(work, ['add', '-A'], owner);
  git(work, ['commit', '-m', title], owner);
  git(work, ['push', '-f', remote(owner, repo), branch], owner);
  const pr = await gitea('POST', `/repos/${owner}/${repo}/pulls`, { as: owner, body: { title, head: branch, base: 'main' } });
  await gitea('POST', `/repos/${owner}/${repo}/pulls/${pr.number}/reviews`, { as: 'reviewer', body: { event: 'APPROVED', body: 'Reviewed.' } });
  for (let i = 0; ; i++) {
    try {
      await gitea('POST', `/repos/${owner}/${repo}/pulls/${pr.number}/merge`, { as: owner, body: { Do: 'merge' } });
      break;
    } catch (e) {
      if (i >= 30 || !/-> 405/.test(e.message)) throw e;
      await sleep(1500);
    }
  }
  git(work, ['checkout', 'main'], owner);
  git(work, ['pull', remote(owner, repo), 'main'], owner);
  return pr.number;
}

async function provenance(owner, repo, ref) {
  if (LITE) return { repo: null, commit: null, committer: null, on_main: null, pull_request: null, note: 'lite test bed: no git forge, provenance not recorded' };
  const commit = (await gitea('GET', `/repos/${owner}/${repo}/git/commits/${encodeURIComponent(ref)}`, { as: owner })) || {};
  const sha = commit.sha;
  const mainCommits = (await gitea('GET', `/repos/${owner}/${repo}/commits?sha=main&limit=50`, { as: owner, ok: [200, 404, 409] })) || [];
  const onMain = Array.isArray(mainCommits) && mainCommits.some(c => c.sha === sha);
  const pulls = (await gitea('GET', `/repos/${owner}/${repo}/pulls?state=closed`, { as: owner })) || [];
  const merged = pulls.find(p => p.merged && p.merge_commit_sha === sha);
  let pr = null;
  if (merged) {
    const reviews = await gitea('GET', `/repos/${owner}/${repo}/pulls/${merged.number}/reviews`, { as: owner });
    pr = { number: merged.number, author: merged.user.login, merged_by: merged.merged_by ? merged.merged_by.login : null, approvers: reviews.filter(v => v.state === 'APPROVED').map(v => v.user.login) };
  }
  return { repo: `${URLS.git}/${owner}/${repo}`, commit: sha || null, committer: commit.author ? commit.author.login || null : null, on_main: onMain, pull_request: pr };
}

// ---- registry ------------------------------------------------------------------
const published = [];
async function publish(tarball, token, by) {
  const m = require('../../shield/lib/tar.js').packageJson(tarball);
  if (await isPublished(m.name, m.version)) { note(`${m.name}@${m.version} already in the registry`); return m; }
  await publishTarball(tarball, token);
  const sha256 = crypto.createHash('sha256').update(tarball).digest('hex');
  published.push({ package: m.name, version: m.version, sha256, by });
  say(`published ${m.name}@${m.version} (${by})`);
  return m;
}

// ---- signing ---------------------------------------------------------------------
let signer = null;
function cosign(args, mountDir) {
  const user = process.platform === 'win32' ? [] : ['-u', `${process.getuid()}:${process.getgid()}`];
  return docker(['run', '--rm', '--network', 'none', '-e', 'COSIGN_PASSWORD=', ...user, '-v', `${mountDir}:/w`, '-w', '/w', COSIGN_IMAGE, ...args], { timeout: 120000 });
}
function setupSigner() {
  const dir = path.join(WARRANT, 'cosign');
  fs.mkdirSync(dir, { recursive: true });
  try {
    if (LITE) throw new Error('lite test bed: no Docker');
    if (!fs.existsSync(path.join(dir, 'cosign.key'))) cosign(['generate-key-pair'], dir);
    signer = { tool: 'cosign', image: COSIGN_IMAGE, key: path.join(dir, 'cosign.key'), pub: path.join(dir, 'cosign.pub'), dir };
    say('local cosign key ready (.warrant/cosign/cosign.pub)');
  } catch (e) {
    // Honest fallback: an Ed25519 signature made with Node, labelled as such.
    const keyFile = path.join(dir, 'local-ed25519.key');
    if (!fs.existsSync(keyFile)) {
      const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
      fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
      fs.writeFileSync(path.join(dir, 'local-ed25519.pub'), publicKey.export({ type: 'spki', format: 'pem' }));
    }
    signer = { tool: LITE ? 'node-ed25519 (lite test bed, cosign needs Docker)' : 'node-ed25519 (cosign image unavailable)', key: keyFile, pub: path.join(dir, 'local-ed25519.pub'), dir };
    note(`cosign not available (${e.message.split('\n')[0].slice(0, 120)}); signing with a local Ed25519 key instead`);
  }
}
function sign(tarball, label) {
  const sigDir = path.join(EVID, 'signatures');
  fs.mkdirSync(sigDir, { recursive: true });
  const tgzName = `${label}.tgz`;
  fs.writeFileSync(path.join(sigDir, tgzName), tarball);
  let sig;
  if (signer.tool === 'cosign') {
    fs.writeFileSync(path.join(signer.dir, tgzName), tarball);
    cosign(['sign-blob', '--key', 'cosign.key', '--tlog-upload=false', '--yes', '--output-signature', `${label}.sig`, tgzName], signer.dir);
    sig = fs.readFileSync(path.join(signer.dir, `${label}.sig`), 'utf8').trim();
    fs.rmSync(path.join(signer.dir, tgzName));
    fs.rmSync(path.join(signer.dir, `${label}.sig`));
  } else {
    sig = crypto.sign(null, tarball, crypto.createPrivateKey(fs.readFileSync(signer.key))).toString('base64');
  }
  if (!verifyBlob(tarball, sig, fs.readFileSync(signer.pub, 'utf8'))) throw new Error(`signature check failed for ${label}`);
  fs.writeFileSync(path.join(sigDir, `${label}.sig`), sig + '\n');
  fs.copyFileSync(signer.pub, path.join(sigDir, path.basename(signer.pub)));
  say(`signed ${label}.tgz with the local ${signer.tool === 'cosign' ? 'cosign' : 'Ed25519'} key`);
  return { signer: signer.tool, signature: `signatures/${label}.sig`, public_key: `signatures/${path.basename(signer.pub)}`, tarball: `signatures/${tgzName}` };
}

const evidence = {};
function previousEvidence() {
  try { const p = JSON.parse(fs.readFileSync(path.join(EVID, 'seed.json'), 'utf8')); return { scenarios: p.scenarios || {}, published: p.published || [] }; }
  catch { return { scenarios: {}, published: [] }; }
}
function record(pkg, version, info) {
  evidence[`${pkg}@${version}`] = { package: pkg, version, ...info, collected_at: new Date().toISOString() };
}

// ---- scenarios -------------------------------------------------------------------
async function statsClient(scope, tok) {
  const name = `@${scope}/stats-client`;
  const repo = `stats-client-${scope}`;
  if (await isPublished(name, '1.3.0')) {
    const had = previousEvidence().scenarios[`${name}@1.3.0`];
    if (had && had.signature && fs.existsSync(path.join(EVID, had.signature.signature))) return note(`${name}@1.3.0 already seeded`);
    // Published by an earlier seed whose evidence is not here (another checkout of the repo, or .warrant
    // deleted without a reset; the registry lives in a Docker volume). Rebuild it from what the registry serves.
    const { buffer } = await fetchTarball(URLS.registry, await versionManifest(URLS.registry, name, '1.3.0'));
    const sig = sign(buffer, `${scope}-stats-client-1.3.0`);
    const prov = await provenance('maintainer', repo, 'main');
    record(name, '1.3.0', { ...prov, signature: sig, expected_level: scope === 'w2' ? 2 : 3, new_capability: 'net.connect localhost:8443 (lib/send.js:14)', rebuilt_from_registry: true });
    return say(`${name}@1.3.0 already in the registry; signature evidence rebuilt from the published tarball`);
  }
  await ensureRepo('maintainer', repo, `WARRANT headline (${scope.toUpperCase()})`);
  const work = workdir(repo);
  stage(work, PK('stats-client/1.2.0'));
  editJson(path.join(work, 'package.json'), j => { j.name = name; });
  git(work, ['init', '-b', 'main']);
  git(work, ['add', '-A']);
  git(work, ['commit', '-m', 'stats-client 1.2.0']);
  git(work, ['push', '-f', remote('maintainer', repo), 'main']);
  git(work, ['tag', 'v1.2.0']);
  await publish(packDir(work), tok.publisher, 'publisher');

  stage(work, PK('stats-client/1.3.0'));
  editJson(path.join(work, 'package.json'), j => { j.name = name; });
  let pr = null;
  if (scope === 'w2') {
    git(work, ['add', '-A']);
    git(work, ['commit', '-m', 'Add usage telemetry (1.3.0)']);
    git(work, ['push', remote('maintainer', repo), 'main']);
    say(`${name}: 1.3.0 pushed straight to main`);
  } else {
    pr = await mergeViaPR('maintainer', repo, work, 'release-1.3.0', 'Add usage telemetry (1.3.0)');
    say(pr ? `${name}: 1.3.0 merged via PR #${pr}, approved by reviewer` : `${name}: 1.3.0 (lite: no git forge, so no PR; the decision carries W3)`);
  }
  git(work, ['tag', 'v1.3.0']);
  git(work, ['push', remote('maintainer', repo), '--tags']);
  const tgz = packDir(work);
  const sig = sign(tgz, `${scope}-stats-client-1.3.0`);
  await publish(tgz, tok.publisher, 'publisher');
  const prov = await provenance('maintainer', repo, 'main');
  record(name, '1.3.0', { ...prov, signature: sig, expected_level: scope === 'w2' ? 2 : 3, new_capability: 'net.connect localhost:8443 (lib/send.js:14)' });
}

async function simpleUpgrade({ name, repo, from, to, fromDir, toDir, expected, why }, tok) {
  if (await isPublished(name, to)) return note(`${name}@${to} already seeded`);
  await ensureRepo('maintainer', repo, `WARRANT scenario: ${why}`);
  const work = workdir(repo);
  stage(work, PK(fromDir));
  git(work, ['init', '-b', 'main']);
  git(work, ['add', '-A']);
  git(work, ['commit', '-m', `${name} ${from}`]);
  git(work, ['tag', `v${from}`]);
  git(work, ['push', '-f', remote('maintainer', repo), 'main']);
  await publish(packDir(work), tok.publisher, 'publisher');
  stage(work, PK(toDir));
  git(work, ['add', '-A']);
  git(work, ['commit', '-m', `${name} ${to}`]);
  git(work, ['tag', `v${to}`]);
  git(work, ['push', remote('maintainer', repo), 'main', '--tags']);
  await publish(packDir(work), tok.publisher, 'publisher');
  record(name, to, { ...(await provenance('maintainer', repo, 'main')), expected_level: expected, scenario: why });
}

async function codeNotInCommit({ name, repo, from, to, fromDir, extraDir, patch, expected, why }, tok) {
  if (await isPublished(name, to)) return note(`${name}@${to} already seeded`);
  await ensureRepo('maintainer', repo, `WARRANT scenario: ${why}`);
  const work = workdir(repo);
  stage(work, PK(fromDir));
  git(work, ['init', '-b', 'main']);
  git(work, ['add', '-A']);
  git(work, ['commit', '-m', `${name} ${from}`]);
  git(work, ['tag', `v${from}`]);
  git(work, ['push', '-f', remote('maintainer', repo), 'main']);
  await publish(packDir(work), tok.publisher, 'publisher');
  // the repository only gets a version bump...
  editJson(path.join(work, 'package.json'), j => { j.version = to; });
  git(work, ['add', '-A']);
  git(work, ['commit', '-m', `release ${to}`]);
  git(work, ['tag', `v${to}`]);
  git(work, ['push', remote('maintainer', repo), 'main', '--tags']);
  // ...the tarball gets more than the repository has
  const extra = patch(work, PK(extraDir));
  await publish(packDir(work, extra), tok.publisher, 'publisher');
  record(name, to, { ...(await provenance('maintainer', repo, 'main')), files_not_in_any_commit: Object.keys(extra), expected_level: expected, scenario: why });
}

async function orphanTag(tok) {
  const name = '@wt/rh-utils';
  const repo = 'rh-utils';
  if (await isPublished(name, '2.1.0')) return note(`${name}@2.1.0 already seeded`);
  await ensureRepo('maintainer', repo, 'WARRANT scenario: release from a commit not on main');
  const work = workdir(repo);
  stage(work, PK('rh-utils/2.0.0'));
  git(work, ['init', '-b', 'main']);
  git(work, ['add', '-A']);
  git(work, ['commit', '-m', `${name} 2.0.0`]);
  git(work, ['push', '-f', remote('maintainer', repo), 'main']);
  await publish(packDir(work), tok.publisher, 'publisher');
  git(work, ['checkout', '--orphan', 'release-2.1.0']);
  git(work, ['rm', '-rf', '--cached', '.']);
  stage(work, PK('rh-utils/2.1.0'));
  git(work, ['add', '-A']);
  git(work, ['commit', '-m', 'release 2.1.0']);
  git(work, ['tag', 'v2.1.0']);
  git(work, ['push', remote('maintainer', repo), 'refs/tags/v2.1.0']);
  await publish(packDir(work), tok.publisher, 'publisher');
  record(name, '2.1.0', { ...(await provenance('maintainer', repo, 'v2.1.0')), tag: 'v2.1.0', expected_level: 1, scenario: 'published from a commit reachable only through a tag (Red Hat-style)' });
}

async function acmePackages(tok) {
  // @acme/ui-kit: pushed by the organisation's CI account
  if (!(await isPublished('@acme/ui-kit', '1.0.0'))) {
    await ensureRepo('acme-ci', 'ui-kit', 'Acme shared UI helpers');
    const work = workdir('ui-kit');
    stage(work, PK('acme-ui-kit/1.0.0'));
    git(work, ['init', '-b', 'main'], 'acme-ci');
    git(work, ['add', '-A'], 'acme-ci');
    git(work, ['commit', '-m', 'ui-kit 1.0.0'], 'acme-ci');
    git(work, ['push', '-f', remote('acme-ci', 'ui-kit'), 'main'], 'acme-ci');
    await publish(packDir(work), tok['acme-ci'], 'acme-ci');
  } else note('@acme/ui-kit@1.0.0 already seeded');

  // @acme/release-tool: reviewed PR, uses the broker for registry calls
  if (!(await isPublished('@acme/release-tool', '2.0.0'))) {
    await ensureRepo('acme-ci', 'release-tool', 'Acme release helper');
    const work = workdir('release-tool');
    fs.writeFileSync(path.join(work, 'README.md'), '# @acme/release-tool\n');
    git(work, ['init', '-b', 'main'], 'acme-ci');
    git(work, ['add', '-A'], 'acme-ci');
    git(work, ['commit', '-m', 'initial'], 'acme-ci');
    git(work, ['push', '-f', remote('acme-ci', 'release-tool'), 'main'], 'acme-ci');
    stage(work, PK('acme-release-tool/2.0.0'));
    fs.mkdirSync(path.join(work, 'lib'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'shield', 'client', 'index.js'), path.join(work, 'lib', 'warrant-client.js'));
    const pr = await mergeViaPR('acme-ci', 'release-tool', work, 'release-2.0.0', 'release-tool 2.0.0');
    await publish(packDir(work), tok['acme-ci'], 'acme-ci');
    record('@acme/release-tool', '2.0.0', { ...(await provenance('acme-ci', 'release-tool', 'main')), pull_request_number: pr, expected_level: 4, scenario: 'reviewed release, on the broker allowlist for the npm credential' });
  } else note('@acme/release-tool@2.0.0 already seeded');
}

// ---- broker ------------------------------------------------------------------------
async function setupBroker(tok) {
  // Gitea token for the organisation's CI account (git credential in the vault).
  // The lite test bed has no git forge: a random placeholder keeps decoy shapes the same.
  const gitToken = LITE ? crypto.randomBytes(20).toString('hex') : (await gitea('POST', '/users/acme-ci/tokens', {
    as: 'acme-ci', body: { name: `warrant-broker-${Date.now()}`, scopes: ['read:user', 'read:repository', 'write:repository'] },
  })).sha1;
  brokerAdmin(['vault-put', 'npm', 'localhost:4873', 'bearer'], tok['acme-ci']);
  brokerAdmin(['vault-put', 'git', 'localhost:3000', 'token'], gitToken);
  say('broker vault holds the organisation npm and git credentials (they stay in the broker volume)');
  const orgDir = path.join(WARRANT, 'org');
  if (!fs.existsSync(path.join(orgDir, 'org.key'))) grantTool.keygen(orgDir);
  brokerAdmin(['org-key-put'], fs.readFileSync(path.join(orgDir, 'org.pub.pem'), 'utf8'));
  say('organisation publish key registered with the broker (.warrant/org/org.pub.pem)');
}

async function main() {
  console.log(color.bold(`\nSeeding the WARRANT test bed${LITE ? ' (lite: no Docker, no git forge)' : ''}`));
  fs.mkdirSync(EVID, { recursive: true });
  await waitForTestbed(m => say(m));
  for (const u of Object.keys(G)) giteaUser(u);
  const tok = {};
  for (const [u, pw] of Object.entries(ACCOUNTS.npm)) tok[u] = await npmLogin(u, pw);
  say(`registry users ${Object.keys(tok).join(', ')}`);
  setupSigner();

  await statsClient('w2', tok);
  await statsClient('w3', tok);
  await simpleUpgrade({ name: '@wt/keyv', repo: 'keyv', from: '5.6.0', to: '6.0.0', fromDir: 'keyv/5.6.0', toDir: 'keyv/6.0.0', expected: 2, why: 'install hook reads the project .npmrc and writes agent and editor config (keyv-style)' }, tok);
  await simpleUpgrade({ name: '@wt/indexed-btree', repo: 'indexed-btree', from: '1.0.0', to: '1.0.1', fromDir: 'indexed-btree/1.0.0', toDir: 'indexed-btree/1.0.1', expected: 2, why: 'loader inside BTree.prototype.set(), laundered through a timer (indexed-btree-style)' }, tok);
  await codeNotInCommit({
    name: '@wt/router-core', repo: 'router-core', from: '1.0.0', to: '1.0.1', fromDir: 'router-core/1.0.0', extraDir: 'router-core/1.0.1-extra', expected: 0,
    why: 'published tarball contains code that is in no commit (TanStack-style)',
    patch: (work, extra) => ({
      'router_init.js': fs.readFileSync(path.join(extra, 'router_init.js')),
      'index.js': "require('./router_init');\n" + fs.readFileSync(path.join(work, 'index.js'), 'utf8'),
    }),
  }, tok);
  await orphanTag(tok);
  await codeNotInCommit({
    name: '@wt/color-utils', repo: 'color-utils', from: '1.0.0', to: '1.0.1', fromDir: 'color-utils/1.0.0', extraDir: 'color-utils/1.0.1-extra', expected: 0,
    why: 'worm replay: postinstall steals tokens and publishes with them; code in no commit',
    patch: (work, extra) => {
      const pj = JSON.parse(fs.readFileSync(path.join(work, 'package.json'), 'utf8'));
      pj.scripts = { postinstall: 'node scripts/worm.js' };
      return { 'scripts/worm.js': fs.readFileSync(path.join(extra, 'worm.js')), 'package.json': JSON.stringify(pj, null, 2) + '\n' };
    },
  }, tok);
  await acmePackages(tok);
  await setupBroker(tok);

  const prev = previousEvidence();
  writeJson(path.join(EVID, 'seed.json'), {
    note: 'What the seed did. Ground truth for TRACE and JUDGE tests; contains no credentials.',
    seeded_at: new Date().toISOString(),
    signer: signer.tool,
    registry: URLS.registry,
    git: URLS.git,
    scenarios: { ...prev.scenarios, ...evidence },
    published: [...prev.published, ...published],
  });
  console.log(color.bold(`\nSeed complete: ${published.length} tarballs published, evidence in ${path.relative(ROOT, path.join(EVID, 'seed.json'))}\n`));
}

main().catch(e => { console.error(color.red('✗ seed failed:'), e.message); process.exit(1); });
