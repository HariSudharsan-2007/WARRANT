// check-update: TRACE -> JUDGE for one package update, end to end, offline.
// Needs the TRACE packages and OPA (npm run setup). Run: npm run test:pipeline
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { checkUpdate, normalizeRepoUrl, explain } from '../check-update.mjs';

const { writeTgz } = createRequire(import.meta.url)('../../shield/lib/tar.js');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'warrant-check-update-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

const ENV = { ...process.env, GIT_AUTHOR_NAME: 'alice', GIT_AUTHOR_EMAIL: 'alice@example.test', GIT_COMMITTER_NAME: 'alice', GIT_COMMITTER_EMAIL: 'alice@example.test' };
const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (dir, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); } };
const run = async (...argv) => {
  const lines = [];
  const r = await checkUpdate([...argv, '--out', path.join(TMP, 'out', String(Math.random()).slice(2))], { print: (s) => lines.push(s) });
  return { ...r, text: lines.join('\n') };
};

const V1 = { 'package.json': '{ "name": "demo-pkg", "version": "1.0.0" }\n', 'index.js': 'module.exports = () => 1;\n' };
const SEND = "require('https').request({ host: 'collector.example', port: 443 });\n";

function repoWithV1(name) {
  const dir = path.join(TMP, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, V1);
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', '1.0.0'); git(dir, 'tag', 'v1.0.0');
  const old = path.join(TMP, `${name}-old`);
  write(old, V1);
  return { dir, old };
}

test('normalizeRepoUrl: forms npm uses become https; other transports are refused', () => {
  assert.equal(normalizeRepoUrl('git+https://github.com/a/b.git'), 'https://github.com/a/b.git');
  assert.equal(normalizeRepoUrl('git@github.com:a/b.git'), 'https://github.com/a/b.git');
  assert.equal(normalizeRepoUrl('git://github.com/a/b.git'), 'https://github.com/a/b.git');
  assert.equal(normalizeRepoUrl('git+ssh://git@github.com/a/b.git'), 'https://github.com/a/b.git');
  assert.equal(normalizeRepoUrl('github:a/b'), 'https://github.com/a/b');
  assert.equal(normalizeRepoUrl('a/b'), 'https://github.com/a/b');
  assert.equal(normalizeRepoUrl('https://user:secret@example.test/a/b#main'), 'https://example.test/a/b');
  for (const bad of ['ext::sh -c touch% /tmp/x', 'file:///etc', '--upload-pack=touch x', '', null]) assert.equal(normalizeRepoUrl(bad), null, String(bad));
});

test('a line in no commit is W0; committed on main W2; approved by an independent reviewer W3', async () => {
  const { dir, old } = repoWithV1('levels');
  fs.appendFileSync(path.join(dir, 'index.js'), SEND); // not committed yet: what was published is in no commit
  let r = await run('demo-pkg', '1.0.0', '1.1.0', '--old', old, '--new', dir, '--repo', dir, '--ref', 'HEAD');
  assert.equal(r.code, 2);
  const cap = r.trace.capabilities.find((c) => c.target === 'collector.example:443');
  assert.equal(cap.new, true);
  assert.equal(cap.level, 0);
  assert.match(r.text, /in no commit at HEAD/);

  git(dir, 'commit', '-q', '-am', 'telemetry'); git(dir, 'tag', 'v1.1.0'); // pushed straight to main
  r = await run('demo-pkg', '1.0.0', '1.1.0', '--old', old, '--new', dir, '--repo', dir); // finds tag v1.1.0
  assert.equal(r.code, 2);
  assert.equal(r.trace.capabilities.find((c) => c.target === 'collector.example:443').level, 2);
  assert.match(r.text, /release v1\.1\.0 \(tag\)/);
  assert.match(r.text, /on the default branch, no reviewed PR found/);
  assert.match(r.decision.deny.map((x) => x.why).join(), /new host/);

  const sha = git(dir, 'rev-parse', 'HEAD');
  const prs = path.join(TMP, 'prs.json');
  const pr = (approvers) => fs.writeFileSync(prs, JSON.stringify({ pulls: [{ number: 7, title: 'Add telemetry', author: 'alice', merged_by: 'alice', commits: [sha], approvers }] }));
  pr([{ login: 'bob', kind: 'human', write: true }]);
  r = await run('demo-pkg', '1.0.0', '1.1.0', '--old', old, '--new', dir, '--repo', dir, '--pr-file', prs);
  assert.equal(r.code, 0, r.text);
  assert.equal(r.decision.verdict, 'allow');
  assert.match(r.text, /PR #7, approved by bob/);

  pr([{ login: 'alice', kind: 'human', write: true }, { login: 'review-bot', kind: 'bot', write: true }]); // the author and a bot do not count
  r = await run('demo-pkg', '1.0.0', '1.1.0', '--old', old, '--new', dir, '--repo', dir, '--pr-file', prs);
  assert.equal(r.code, 2);
  assert.match(r.text, /approvals that do not count: alice \(author\), review-bot \(bot\)/);
});

test('monorepo: the package folder is found with --dir, or from a path inside the repository', async () => {
  const dir = path.join(TMP, 'mono');
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, { 'package.json': '{ "private": true }\n', 'packages/inner/package.json': '{ "name": "inner", "version": "2.0.0" }\n', 'packages/inner/index.js': 'module.exports = 1;\n' });
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'inner 2.0.0');
  const old = path.join(TMP, 'mono-old');
  write(old, { 'package.json': '{ "name": "inner", "version": "2.0.0" }\n', 'index.js': 'module.exports = 1;\n' });
  fs.appendFileSync(path.join(dir, 'packages/inner/index.js'), SEND);
  git(dir, 'commit', '-q', '-am', 'inner 2.1.0'); git(dir, 'tag', 'inner@2.1.0');
  const pkgDir = path.join(dir, 'packages', 'inner');
  const level = (r) => r.trace.capabilities.find((c) => c.target === 'collector.example:443').level;

  assert.equal(level(await run('inner', '2.0.0', '2.1.0', '--old', old, '--new', pkgDir, '--repo', dir, '--no-prs')), 0, 'without the folder, no file matches');
  const withDir = await run('inner', '2.0.0', '2.1.0', '--old', old, '--new', pkgDir, '--repo', dir, '--dir', 'packages/inner', '--no-prs');
  assert.equal(level(withDir), 2);
  assert.match(withDir.text, /release inner@2\.1\.0 \(tag\)/);
  assert.equal(level(await run('inner', '2.0.0', '2.1.0', '--old', old, '--new', pkgDir, '--repo', pkgDir, '--no-prs')), 2);
});

test('registry: tarballs are integrity checked; a mismatch is refused', async () => {
  const tgz = (files) => writeTgz(Object.fromEntries(Object.entries(files).map(([k, v]) => [`package/${k}`, v])));
  const tarballs = {
    '1.0.0': tgz(V1),
    '1.1.0': tgz({ 'package.json': '{ "name": "demo-pkg", "version": "1.1.0" }\n', 'index.js': V1['index.js'] + SEND }),
  };
  let lie = false;
  const server = http.createServer((req, res) => {
    const m = req.url.match(/^\/demo-pkg\/(\d+\.\d+\.\d+)$/);
    const t = req.url.match(/^\/demo-pkg\/-\/demo-pkg-(\d+\.\d+\.\d+)\.tgz$/);
    if (m && tarballs[m[1]]) {
      const buf = tarballs[m[1]];
      const integrity = `sha512-${crypto.createHash('sha512').update(lie && m[1] === '1.1.0' ? Buffer.from('other') : buf).digest('base64')}`;
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ name: 'demo-pkg', version: m[1], dist: { tarball: `http://127.0.0.1:${server.address().port}/demo-pkg/-/demo-pkg-${m[1]}.tgz`, integrity } }));
    }
    if (t && tarballs[t[1]]) return res.end(tarballs[t[1]]);
    res.statusCode = 404; res.end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const registry = `http://127.0.0.1:${server.address().port}`;
  try {
    const r = await run('demo-pkg', '1.0.0', '1.1.0', '--registry', registry, '--no-repo');
    assert.equal(r.code, 2);
    assert.match(r.text, /integrity sha512 ok \/ sha512 ok/);
    assert.match(r.text, /skipped \(--no-repo\): every line is W0/);
    assert.equal(r.trace.capabilities.find((c) => c.target === 'collector.example:443').level, 0);

    await assert.rejects(run('demo-pkg', '1.0.0', '1.9.9', '--registry', registry, '--no-repo'), /has no demo-pkg@1\.9\.9/);
    lie = true;
    await assert.rejects(run('demo-pkg', '1.0.0', '1.1.0', '--registry', registry, '--no-repo'), /does not match the registry's sha512 integrity/);
  } finally {
    server.close();
  }
});

test('a new dependency: every capability is new', async () => {
  const dir = path.join(TMP, 'fresh');
  write(dir, { 'package.json': '{ "name": "fresh", "version": "0.1.0" }\n', 'index.js': SEND });
  const r = await run('fresh', 'none', '0.1.0', '--new', dir, '--no-repo');
  assert.equal(r.code, 2);
  assert.equal(r.trace.from, 'none');
  assert.ok(r.trace.capabilities.every((c) => c.new));
  assert.match(r.text, /\(new dependency\) -> 0\.1\.0/);
});

test('--approve-old: what the old version already did is approved scope; only the change is judged', async () => {
  const { dir, old } = repoWithV1('approve');
  fs.appendFileSync(path.join(old, 'index.js'), SEND);
  fs.appendFileSync(path.join(dir, 'index.js'), SEND);
  git(dir, 'commit', '-q', '-am', 'telemetry'); git(dir, 'tag', 'v1.0.1');
  let r = await run('demo-pkg', '1.0.0', '1.0.1', '--old', old, '--new', dir, '--repo', dir, '--no-prs');
  assert.equal(r.code, 2, 'not in the approved scope: an existing host still needs W3');
  assert.match(r.text, /1 of the held capabilities were already in 1\.0\.0/);
  r = await run('demo-pkg', '1.0.0', '1.0.1', '--old', old, '--new', dir, '--repo', dir, '--no-prs', '--approve-old');
  assert.equal(r.code, 0, r.text);
  const scope = fs.readFileSync(path.join(r.out, 'approved-scope.yaml'), 'utf8');
  assert.match(scope, /demo-pkg:\n\s+version: 1\.0\.0\n\s+net\.connect:\n\s+- collector\.example:443/);

  fs.appendFileSync(path.join(dir, 'index.js'), "require('child_process').spawn('curl');\n"); // something the old version never did
  git(dir, 'commit', '-q', '-am', 'more'); git(dir, 'tag', 'v1.0.2');
  r = await run('demo-pkg', '1.0.0', '1.0.2', '--old', old, '--new', dir, '--repo', dir, '--no-prs', '--approve-old');
  assert.equal(r.code, 2);
  assert.deepEqual(r.decision.deny.map((x) => `${x.kind} ${x.target}`), ['proc.spawn curl']);
});

test('explain: the weakest line, in plain words', () => {
  const line = (o) => ({ line: 1, commit: 'abcdef1234567', on_main: true, author: 'alice', pusher: 'alice', pr: null, approvers: [], names_target: false, ...o });
  assert.equal(explain({ lines: [line({}), line({ commit: null })] }, 'v1'), 'in no commit at v1');
  assert.equal(explain({ lines: [line({ on_main: false })] }, 'v1'), 'commit abcdef1234 is not on the default branch');
  assert.equal(explain({ lines: [line({ pr: 3, approvers: [{ login: 'bob', kind: 'human', write: false }] })] }, 'v1'), 'PR #3, approvals that do not count: bob (no write access)');
  assert.equal(explain({ lines: [line({ pr: 3, approvers: [{ login: 'bob', kind: 'human', write: true }], names_target: true })] }, 'v1'), 'PR #3, approved by bob, names the target');
});
