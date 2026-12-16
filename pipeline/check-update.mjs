#!/usr/bin/env node
// check-update: TRACE -> JUDGE for any package update, in one command.
//
//   npm run check-update -- <package> <from> <to> [options]
//
// 1. Package contents: both versions' tarballs from the registry (integrity checked),
//    or local folders / .tgz files with --old and --new. Nothing is installed or run.
// 2. Source evidence: the package's git repository (its "repository" field, or --repo),
//    cloned without a checkout, at the release (the version's gitHead, or its tag).
// 3. Reviews: GitHub or Gitea PRs and approvals for every commit a new capability came from.
// 4. JUDGE (OPA) decides: allow, or hold with the lines and levels that fell short.
//
// Exit code: 0 allow, 2 hold, 1 error (fail closed).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NPM, versionManifest, fetchTarball, unpackTgz, reachable } from './registry.mjs';
import { ACCOUNTS, evidenceDir } from '../testbed/lib/testbed.mjs';
import yaml from 'js-yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TSX = path.join(ROOT, 'trace', 'node_modules', 'tsx', 'dist', 'cli.mjs');
const TESTBED_REGISTRY = process.env.WARRANT_REGISTRY_URL || 'http://localhost:4873';
const TESTBED_GIT = process.env.WARRANT_GIT_URL || 'http://localhost:3000';
const DEFAULT_SCOPE = path.join(ROOT, 'testbed', 'fixtures', 'approved-scope.yaml');

const USAGE = `usage: npm run check-update -- <package> <from> <to> [options]
  <from> may be "none" for a new dependency (every capability is new).

package contents (default: fetched from a registry; nothing is installed or run)
  --registry <url|testbed|npm>  default: the test bed registry if it has both versions, else ${NPM}
  --old <dir|.tgz>  --new <dir|.tgz>   use local contents instead
source evidence
  --repo <git url|dir>   default: the new version's "repository" field
  --ref <tag|commit>     the release in the repository; default: the version's gitHead, else tag v<to>, <to>, <name>@<to>
  --main <branch>        default: the repository's default branch
  --dir <subfolder>      the package's folder in a monorepo; default: repository.directory
  --no-repo              no repository: every line is W0
reviews (default: from the repository's host: github.com -> GitHub API, the test bed -> Gitea API)
  --pr-file <json>       local PR records instead     --no-prs   skip PR lookups (W2 at most)
  GITHUB_TOKEN / GITEA_TOKEN in the environment raise API limits; they are never printed
policy and output
  --scope <yaml>   approved scope (default testbed/fixtures/approved-scope.yaml)
  --approve-old    add what <from> already does to the approved scope, so JUDGE judges only the change
                   (for a package the scope does not list yet; written to <out>/approved-scope.yaml)
  --out <dir>      default .warrant/check/<package>-<to>
  --json           print the decision as JSON
  --progress       report each stage on stderr as it starts and finishes (for the dashboard)
exit code: 0 allow, 2 hold, 1 error`;

class Fail extends Error {}

export function parseArgs(argv) {
  const o = { _: [] };
  const valued = new Set(['registry', 'old', 'new', 'repo', 'ref', 'main', 'dir', 'pr-file', 'scope', 'out']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { o._.push(a); continue; }
    const k = a.slice(2);
    if (valued.has(k)) {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Fail(`--${k} needs a value\n\n${USAGE}`);
      o[k] = argv[++i];
    } else if (['no-repo', 'no-prs', 'json', 'help', 'approve-old', 'progress'].includes(k)) o[k] = true;
    else throw new Fail(`unknown option ${a}\n\n${USAGE}`);
  }
  return o;
}

// A repository spec from package.json or the command line, as an https URL (or null).
// Only http(s) is ever cloned: the spec comes from registry metadata, which anyone can write.
export function normalizeRepoUrl(spec) {
  if (!spec || typeof spec !== 'string') return null;
  let s = spec.trim().replace(/^git\+/, '').replace(/#.*$/, '');
  const short = s.match(/^(github|gitlab|bitbucket):([\w.-]+\/[\w.-]+)$/) || (/^[\w.-]+\/[\w.-]+$/.test(s) ? [null, 'github', s] : null);
  if (short) s = `https://${{ github: 'github.com', gitlab: 'gitlab.com', bitbucket: 'bitbucket.org' }[short[1]]}/${short[2]}`;
  const scp = s.match(/^[\w.-]+@([\w.-]+):(.+)$/); // git@github.com:owner/repo.git
  if (scp) s = `https://${scp[1]}/${scp[2]}`;
  s = s.replace(/^(git|ssh):\/\/(?:[^@/]+@)?/, 'https://');
  let u;
  try { u = new URL(s); } catch { return null; }
  if (!['https:', 'http:'].includes(u.protocol) || !u.hostname) return null;
  u.username = ''; u.password = ''; u.hash = ''; u.search = '';
  return u.href.replace(/\/+$/, '');
}

// owner/repo of a forge URL (https://host/owner/repo(.git))
function ownerRepo(url) {
  const parts = new URL(url).pathname.replace(/\.git$/, '').split('/').filter(Boolean);
  return parts.length >= 2 ? { owner: parts[0], repo: parts[1] } : null;
}

const sameOrigin = (a, b) => { try { return new URL(a).origin === new URL(b).origin; } catch { return false; } };

function git(cwd, args, opts = {}) {
  const r = spawnSync('git', args, {
    cwd, encoding: 'utf8', timeout: opts.timeout || 120000, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'http:https:file', GCM_INTERACTIVE: 'never' },
  });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || r.error?.message || '').trim() };
}

// Local contents: a folder (used as is) or a .tgz (unpacked into dst).
function localContents(p, dst) {
  const abs = path.resolve(p);
  if (!fs.existsSync(abs)) throw new Fail(`${p}: no such file or folder`);
  if (fs.statSync(abs).isDirectory()) return abs;
  if (/\.(tgz|tar\.gz)$/i.test(abs)) { unpackTgz(fs.readFileSync(abs), dst); return dst; }
  throw new Fail(`${p}: expected a folder or a .tgz`);
}

// Find the registry that has every version in `versions`, and their manifests.
async function findRegistry(o, pkg, versions, log, required = true) {
  const named = { npm: NPM, testbed: TESTBED_REGISTRY };
  const explicit = o.registry ? [named[o.registry] || o.registry] : null;
  const candidates = explicit || [TESTBED_REGISTRY, NPM];
  for (const reg of candidates) {
    if (!explicit && reg === TESTBED_REGISTRY && !(await reachable(reg))) continue;
    const metas = {};
    try {
      for (const v of versions) { metas[v] = await versionManifest(reg, pkg, v); if (!metas[v]) break; }
    } catch (e) {
      if (explicit) throw new Fail(`${reg}: ${e.message}`);
      log.push(`registry ${reg}: ${e.message}`);
      continue;
    }
    const lacking = versions.filter((v) => !metas[v]);
    if (!lacking.length) return { registry: reg, metas };
    if (explicit && required) throw new Fail(`${reg} has no ${pkg}@${lacking[0]}`);
  }
  if (required) throw new Fail(`${pkg}@${versions.join(' and @')}: not found in ${candidates.join(' or ')}`);
  return { registry: null, metas: {} };
}

// The source repository: a local folder, or a clone (no checkout: only history is read).
function prepareRepo(spec, cloneDir) {
  if (fs.existsSync(spec)) {
    const top = git(path.resolve(spec), ['rev-parse', '--show-toplevel']);
    if (!top.ok) throw new Fail(`${spec}: not inside a git repository`);
    const dir = path.resolve(top.out);
    const rel = path.relative(dir, path.resolve(spec)).split(path.sep).join('/');
    const origin = git(dir, ['remote', 'get-url', 'origin']);
    return { dir, url: origin.ok ? normalizeRepoUrl(origin.out) : null, subdir: rel || null, local: true };
  }
  const url = normalizeRepoUrl(spec);
  if (!url) throw new Fail(`${spec}: not a repository URL this tool will clone (http/https, git@host:, github:owner/repo)`);
  const cloneUrl = url.endsWith('.git') ? url : `${url}.git`;
  const have = fs.existsSync(path.join(cloneDir, '.git')) && git(cloneDir, ['remote', 'get-url', 'origin']).out === cloneUrl;
  if (have) {
    const f = git(cloneDir, ['fetch', '--quiet', '--tags', '--force', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*'], { timeout: 600000 });
    if (!f.ok) throw new Fail(`git fetch ${cloneUrl}: ${f.err.split('\n').pop()}`);
  } else {
    fs.rmSync(cloneDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(cloneDir), { recursive: true });
    const c = git(path.dirname(cloneDir), ['clone', '--quiet', '--no-checkout', '--', cloneUrl, cloneDir], { timeout: 600000 });
    if (!c.ok) throw new Fail(`git clone ${cloneUrl}: ${c.err.split('\n').pop() || 'failed'}`);
  }
  return { dir: cloneDir, url, subdir: null, local: false };
}

function defaultBranch(dir) {
  const h = git(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (h.ok && h.out.startsWith('origin/')) return h.out.slice('origin/'.length);
  for (const b of ['main', 'master']) if (git(dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]).ok) return b;
  return undefined;
}

// The release in the repository: --ref, else the gitHead npm recorded at publish, else a tag.
function findRelease(repo, o, pkg, to, gitHead) {
  const dir = repo.dir;
  const commit = (r) => { const x = git(dir, ['rev-parse', '--verify', '--quiet', `${r}^{commit}`]); return x.ok ? x.out : null; };
  if (o.ref) {
    const c = commit(o.ref);
    if (!c) throw new Fail(`--ref ${o.ref}: not in the repository`);
    return { ref: c, label: o.ref, how: '--ref', notes: [] };
  }
  const notes = [];
  if (gitHead) {
    const c = commit(gitHead);
    if (c) return { ref: c, label: gitHead.slice(0, 12), how: 'gitHead in the registry metadata', notes };
    notes.push(`the registry says ${to} was published from commit ${gitHead.slice(0, 12)}, which is not in the repository`);
  }
  const base = pkg.split('/').pop();
  const tags = [`v${to}`, to, `${pkg}@${to}`, `${base}@${to}`, `${base}-v${to}`, `${base}-${to}`];
  for (const t of tags) {
    const c = commit(`refs/tags/${t}`);
    if (c) return { ref: c, label: t, how: 'tag', notes };
  }
  notes.push(`no release ref for ${to} (tried ${gitHead ? 'gitHead, ' : ''}tags ${tags.join(', ')}); pass --ref <tag|commit>${repo.local ? ' (--ref HEAD for the current commit)' : ''}`);
  return { ref: null, label: null, how: null, notes };
}

// Which forge API to ask about PRs and reviews.
function forgeFor(o, repoUrl) {
  if (o['no-prs']) return { host: undefined, label: 'skipped (--no-prs): W2 at most' };
  if (o['pr-file']) return { host: { provider: 'local', localPrFile: path.resolve(o['pr-file']) }, label: `local PR records (${o['pr-file']})` };
  if (!repoUrl) return { host: undefined, label: 'none (no forge URL): W2 at most' };
  const or = ownerRepo(repoUrl);
  if (!or) return { host: undefined, label: `none (${repoUrl} is not owner/repo): W2 at most` };
  if (sameOrigin(repoUrl, TESTBED_GIT)) {
    const token = process.env.GITEA_TOKEN || `maintainer:${ACCOUNTS.gitea.maintainer.password}`; // test bed account (testbed/lib/testbed.mjs)
    return { host: { provider: 'gitea', baseUrl: `${new URL(TESTBED_GIT).origin}/api/v1`, ...or }, token, label: `test bed Gitea API (${new URL(TESTBED_GIT).origin})` };
  }
  if (new URL(repoUrl).hostname === 'github.com') {
    return { host: { provider: 'github', ...or }, token: process.env.GITHUB_TOKEN || undefined, label: `GitHub API (${or.owner}/${or.repo}${process.env.GITHUB_TOKEN ? ', GITHUB_TOKEN set' : ', no token: 60 requests an hour'})` };
  }
  return { host: undefined, label: `none (no API support for ${new URL(repoUrl).hostname}): W2 at most` };
}

// Plain-words account of the weakest line behind a capability.
export function explain(cap, releaseLabel) {
  const rank = (l) => (l.commit === null ? 0 : !l.on_main ? 1 : !l.pr ? 2 : 3);
  const l = [...(cap.lines || [])].sort((a, b) => rank(a) - rank(b))[0];
  if (!l || l.commit === null) return releaseLabel ? `in no commit at ${releaseLabel}` : 'no repository evidence';
  if (!l.on_main) return `commit ${l.commit.slice(0, 10)} is not on the default branch`;
  if (!l.pr) return `commit ${l.commit.slice(0, 10)} on the default branch, no reviewed PR found`;
  const ok = l.approvers.filter((a) => a.kind === 'human' && a.write && a.login !== l.author && a.login !== l.pusher).map((a) => a.login);
  const all = l.approvers.map((a) => `${a.login}${a.kind !== 'human' ? ` (${a.kind})` : !a.write ? ' (no write access)' : a.login === l.author ? ' (author)' : ''}`);
  return `PR #${l.pr}${ok.length ? `, approved by ${ok.join(', ')}` : all.length ? `, approvals that do not count: ${all.join(', ')}` : ', no approval'}${l.names_target ? ', names the target' : ''}`;
}

export async function checkUpdate(argv, { print = console.log } = {}) {
  const o = parseArgs(argv);
  if (o.help) { print(USAGE); return { code: 0 }; }
  const [pkg, fromArg, to] = o._;
  if (!pkg || !fromArg || !to || o._.length > 3) throw new Fail(USAGE);
  const from = ['none', '-', 'new'].includes(fromArg) ? null : fromArg;

  for (const [what, ok] of [['TRACE packages (npm run setup)', fs.existsSync(TSX)], ['JUDGE packages (npm run setup)', fs.existsSync(path.join(ROOT, 'node_modules', 'ajv'))]]) {
    if (!ok) throw new Fail(`missing ${what}`);
  }
  const out = path.resolve(o.out || path.join(process.env.WARRANT_HOME || path.join(ROOT, '.warrant'), 'check', `${pkg.replace(/^@/, '').replace(/\//g, '__')}-${to}`));
  fs.mkdirSync(out, { recursive: true });
  const notes = [];
  const facts = [];
  // stages, as they really happen: with --progress each start and finish is written to stderr at once
  // (one line each, "WARRANT-STAGE {json}"), so the dashboard can show the check working live
  const stages = [];
  let current = null;
  const emit = (e) => { if (o.progress) fs.writeSync(2, `WARRANT-STAGE ${JSON.stringify(e)}\n`); };
  const begin = (id) => { current = { id, t: Date.now() }; emit({ id, state: 'start' }); };
  const finish = (text) => { const e = { id: current.id, state: 'done', ms: Date.now() - current.t, text }; stages.push({ id: e.id, ms: e.ms, text }); emit(e); };

  // 1. contents: fetched versions must all come from one registry
  begin('fetch');
  const needed = [!o.new && to, from && !o.old && from].filter(Boolean);
  const reg = needed.length ? await findRegistry(o, pkg, needed, notes)
    : o.registry ? await findRegistry(o, pkg, [to], notes, false) : { registry: null, metas: {} };
  const newMeta = reg.metas[to] || (reg.registry ? await versionManifest(reg.registry, pkg, to).catch(() => null) : null);
  const fetched = async (meta, dst) => { const t = await fetchTarball(reg.registry, meta); unpackTgz(t.buffer, dst); return t.integrity; };
  const integrity = [];
  const newDir = o.new ? localContents(o.new, path.join(out, 'new')) : (integrity.push(await fetched(newMeta, path.join(out, 'new'))), path.join(out, 'new'));
  let oldDir;
  if (!from) { oldDir = path.join(out, 'old'); fs.rmSync(oldDir, { recursive: true, force: true }); fs.mkdirSync(oldDir, { recursive: true }); }
  else oldDir = o.old ? localContents(o.old, path.join(out, 'old')) : (integrity.push(await fetched(reg.metas[from], path.join(out, 'old'))), path.join(out, 'old'));
  const regLabel = reg.registry === TESTBED_REGISTRY ? `test bed registry (${reg.registry})` : reg.registry;
  facts.push(['package', [
    o.new || o.old ? `local: ${[o.old && `old ${o.old}`, o.new && `new ${o.new}`].filter(Boolean).join(', ')}` : null,
    reg.registry && needed.length ? `${regLabel}, integrity ${integrity.map((i) => (i.ok ? `${i.algo} ok` : i.algo)).join(' / ')}` : null,
  ].filter(Boolean).join('; ')]);

  const where = o.new || o.old ? 'local folders' : reg.registry === TESTBED_REGISTRY ? 'the test bed registry' : reg.registry ? 'the npm registry' : 'nowhere';
  finish(`Downloaded ${[to, from].filter(Boolean).join(' and ')} from ${where}${integrity.length && integrity.every((i) => i.ok) ? ', checksums match' : ''}`);

  // 2. source repository and release
  begin('history');
  let repo = null, release = { ref: null, label: null, notes: [] }, mainBranch, subdir = o.dir || null;
  if (!o['no-repo']) {
    let spec = o.repo, specFrom = '--repo';
    let pj = null;
    try { pj = JSON.parse(fs.readFileSync(path.join(newDir, 'package.json'), 'utf8')); } catch { /* no package.json */ }
    const r = (newMeta && newMeta.repository) || (pj && pj.repository);
    if (!spec && r) { spec = typeof r === 'string' ? r : r.url; specFrom = 'package.json "repository"'; if (!subdir && typeof r === 'object' && r.directory) subdir = r.directory; }
    if (!spec && reg.registry === TESTBED_REGISTRY) {
      // test bed packages carry no repository field; the seed recorded where their source is
      try {
        const seed = JSON.parse(fs.readFileSync(path.join(evidenceDir(), 'seed.json'), 'utf8'));
        const s = seed.scenarios && seed.scenarios[`${pkg}@${to}`];
        if (s && s.repo) { spec = s.repo; specFrom = 'test bed seed evidence'; }
      } catch { /* no seed evidence */ }
    }
    if (spec) {
      repo = prepareRepo(spec, path.join(out, 'repo'));
      if (repo.local && repo.subdir && !subdir) subdir = repo.subdir;
      mainBranch = o.main || defaultBranch(repo.dir);
      release = findRelease(repo, o, pkg, to, newMeta && newMeta.gitHead);
      notes.push(...release.notes);
      facts.push(['source', `${repo.local ? repo.dir : repo.url} (${specFrom})${subdir ? `, folder ${subdir}` : ''}; release ${release.label ? `${release.label} (${release.how})` : 'not found: every line is W0'}; default branch ${mainBranch || 'unknown'}`]);
    } else {
      notes.push('no repository (no "repository" field and no --repo): every line is W0');
      facts.push(['source', 'none: every line is W0']);
    }
  } else facts.push(['source', 'skipped (--no-repo): every line is W0']);
  const forge = repo && release.ref ? forgeFor(o, repo.url) : { host: undefined, label: 'not needed' };
  facts.push(['reviews', forge.label]);
  finish(!repo ? 'No project history found, so no line can have proof'
    : release.ref ? `Found the project's history and the release ${release.label}${mainBranch ? `; main code is "${mainBranch}"` : ''}`
    : `Found the project's history, but no release matching ${to}, so no line can have proof`);

  // 3. TRACE (one tsx process). With --approve-old, a first job lists what the old version does.
  const baseScope = path.resolve(o.scope || DEFAULT_SCOPE);
  const rel = (p) => path.relative(process.cwd(), p) || '.';
  const approveOld = !!(o['approve-old'] && from);
  if (o['approve-old'] && !from) notes.push('--approve-old ignored: a new dependency has no old version');
  const tracePath = path.join(out, 'trace.json');
  const oldCapsPath = path.join(out, 'old-capabilities.json');
  const jobs = [];
  if (approveOld) {
    const empty = path.join(out, 'empty');
    fs.rmSync(empty, { recursive: true, force: true });
    fs.mkdirSync(empty, { recursive: true });
    jobs.push({ pkgName: pkg, fromVersion: 'none', toVersion: from, oldDir: empty, newDir: oldDir, out: oldCapsPath });
  }
  const job = {
    pkgName: pkg, fromVersion: from || 'none', toVersion: to, oldDir, newDir,
    ...(repo && release.ref ? { repoDir: repo.dir, ref: release.ref, mainBranch, ...(subdir ? { repoSubdir: subdir } : {}) } : {}),
    approvedScopePath: baseScope, host: forge.host, out: tracePath,
  };
  jobs.push(job);
  if (forge.host && forge.token) forge.host.tokenEnv = 'WARRANT_FORGE_TOKEN'; // the token goes through the environment, never to disk
  fs.writeFileSync(path.join(out, 'jobs.json'), JSON.stringify(jobs, null, 2) + '\n');
  const env = { ...process.env, ...(forge.token ? { WARRANT_FORGE_TOKEN: forge.token } : {}) };
  begin('trace');
  const tr = spawnSync(process.execPath, [TSX, path.join(ROOT, 'trace', 'batch.ts'), path.join(out, 'jobs.json')], { cwd: ROOT, encoding: 'utf8', timeout: 900000, env });
  const done = (tr.stdout || '').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const failed = done.find((l) => l.error);
  if (tr.status !== 0 || done.length !== jobs.length || failed) throw new Fail(`TRACE failed: ${failed?.error || (tr.stderr || tr.error?.message || '').trim().split('\n').pop()}`);
  notes.push(...(done[done.length - 1].warnings || []));
  {
    const t = JSON.parse(fs.readFileSync(tracePath, 'utf8'));
    const added = t.capabilities.filter((c) => c.new);
    const lines = added.flatMap((c) => c.lines || []);
    const commits = new Set(lines.map((l) => l.commit).filter(Boolean)).size;
    const prs = new Set(lines.map((l) => l.pr).filter(Boolean)).size;
    finish(added.length
      ? `Found ${added.length} new ${added.length === 1 ? 'ability' : 'abilities'}; followed ${lines.length} ${lines.length === 1 ? 'line' : 'lines'} back to ${commits} ${commits === 1 ? 'commit' : 'commits'} and ${prs} ${prs === 1 ? 'review' : 'reviews'}`
      : `Nothing new in ${to}`);
  }

  // approved scope for JUDGE
  const base = yaml.load(fs.readFileSync(baseScope, 'utf8')) || {};
  const listed = !!(base.packages && base.packages[pkg]);
  let scope = baseScope;
  if (approveOld) {
    base.packages = base.packages || {};
    const entry = { ...(base.packages[pkg] || {}), version: from };
    const oldCaps = JSON.parse(fs.readFileSync(oldCapsPath, 'utf8')).capabilities;
    for (const c of oldCaps) { entry[c.kind] = entry[c.kind] || []; if (!entry[c.kind].includes(c.target)) entry[c.kind].push(c.target); }
    base.packages[pkg] = entry;
    scope = path.join(out, 'approved-scope.yaml');
    fs.writeFileSync(scope, `# ${rel(baseScope)} plus ${pkg} as approved at ${from} (check-update --approve-old)\n${yaml.dump(base)}`);
    facts.push(['scope', `${rel(baseScope)} + what ${from} already does (${oldCaps.length} capabilities, --approve-old) -> ${rel(scope)}`]);
  } else facts.push(['scope', `${rel(baseScope)}${listed ? '' : `; ${pkg} is not listed in it`}`]);

  // 4. JUDGE
  begin('judge');
  const { runCheck, report } = await import(pathToFileURL(path.join(ROOT, 'judge', 'cli', 'check.js')).href);
  const decisionPath = path.join(out, 'decision.json');
  const d = runCheck({ trace: tracePath, scope, out: decisionPath, ledger: path.join(out, 'ledger.jsonl'), alertsDir: path.join(out, 'alerts') });
  {
    const blocked = d.deny.filter((x) => x.need === 99).length, held = d.deny.length - blocked;
    const parts = [held && `${held} held`, blocked && `${blocked} blocked`, d.allow.length && `${d.allow.length} allowed`].filter(Boolean);
    finish(`${parts.length ? parts.join(', ') : 'Nothing to judge'}, so the update is ${d.verdict === 'allow' ? 'allowed' : 'held'}`);
  }
  const trace = JSON.parse(fs.readFileSync(tracePath, 'utf8'));
  if (!approveOld && !listed && from) {
    const isNew = new Set(trace.capabilities.filter((c) => c.new).map((c) => `${c.kind}::${c.target}`));
    const old = d.deny.filter((x) => !isNew.has(`${x.kind}::${x.target}`)).length;
    if (old) notes.push(`${old} of the held capabilities were already in ${from}: ${pkg} is not in the approved scope, so JUDGE judges everything it does. --approve-old approves what ${from} already does and judges only the change.`);
  }

  if (o.json) {
    print(JSON.stringify({
      package: pkg, from, to, decision: d, facts: Object.fromEntries(facts), notes, release: release.label,
      capabilities: trace.capabilities.map((c) => ({ ...c, why: explain(c, release.label) })),
      trace_file: tracePath, decision_file: decisionPath, stages,
    }, null, 2));
  }
  else {
    print(`WARRANT check-update  ${pkg}  ${from || '(new dependency)'} -> ${to}`);
    for (const [k, v] of facts) print(`  ${k.padEnd(8)} ${v}`);
    for (const n of notes) print(`  note     ${n}`);
    const added = trace.capabilities.filter((c) => c.new);
    print(`\nTRACE  ${trace.capabilities.length} capabilities, ${added.length} new`);
    for (const c of added) print(`  new ${c.kind.padEnd(15)} ${String(c.target).padEnd(26)} W${c.level}  ${`${c.file}:${c.line}`.padEnd(26)} ${explain(c, release.label)}`);
    print(`\nJUDGE\n${report(d).split('\n').map((l) => `  ${l}`).join('\n')}`);
    print(`\n  trace    ${path.relative(process.cwd(), tracePath)}\n  decision ${path.relative(process.cwd(), decisionPath)}`);
  }
  return { code: d.verdict === 'allow' ? 0 : 2, decision: d, trace, out };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  checkUpdate(process.argv.slice(2))
    .then((r) => process.exit(r.code))
    .catch((e) => { console.error(e instanceof Fail ? e.message : `check-update: ${e.stack || e.message}`); process.exit(1); });
}
