#!/usr/bin/env node
// Builds the public WARRANT site (GitHub Pages) from real WARRANT runs. Nothing on it is typed in by hand:
//   - test bed scenarios: TRACE -> JUDGE output in .warrant/pipeline (npm run pipeline / npm run demo:lite)
//   - recorded checks: the test bed scenarios, plus check-update run now on real public npm updates
//     (dashboard/site-checks.json); an update that cannot be checked is left out with a warning
//   - activity: the demo's hash-chained ledger, verified as it is read
// Usage: node dashboard/build-site.mjs [--out _site] [--no-npm]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testbed, activity } from './server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const OUT = path.resolve(args.includes('--out') ? args[args.indexOf('--out') + 1] : path.join(ROOT, '_site'));
const HOME = process.env.WARRANT_HOME || path.join(ROOT, '.warrant');
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

// no paths from the build machine on a public page
const ROOTS = [ROOT, ROOT.replace(/\\/g, '/'), ROOT.replace(/\\/g, '\\\\')];
function scrub(value) {
  let s = JSON.stringify(value);
  for (const r of ROOTS) s = s.split(r + (r.includes('\\\\') ? '\\\\' : r.includes('\\') ? '\\' : '/')).join('').split(r).join('.');
  return JSON.parse(s);
}

const recordedAt = new Date().toISOString();
const checks = [];

// 1. the test bed scenarios, as checks (same TRACE and JUDGE output the Test bed view shows)
const tb = testbed();
if (!tb.ran) { console.error('build-site: no test bed run in .warrant/pipeline; run npm run pipeline first'); process.exit(1); }
const LABELS = {
  '@w3/stats-client': 'Honest change, properly reviewed', '@w2/stats-client': 'Same change, nobody reviewed it', '@wt/keyv': 'Install script steals keys',
  '@wt/router-core': 'Hidden code', '@wt/color-utils': 'Self-spreading worm', '@wt/rh-utils': 'Released from a side branch', '@wt/indexed-btree': 'Delayed phone-home',
};
for (const row of tb.rows) {
  const file = path.join(HOME, 'pipeline', 'traces', fs.readdirSync(path.join(HOME, 'pipeline', 'traces')).find((f) => readJson(path.join(HOME, 'pipeline', 'traces', f)).package === row.package && readJson(path.join(HOME, 'pipeline', 'traces', f)).to === row.to));
  const trace = readJson(file);
  checks.push({
    label: LABELS[row.package] || row.package, note: row.package, package: row.package, from: row.from, to: row.to,
    decision: row.decision, capabilities: trace.capabilities, notes: [], recorded_at: tb.at,
    facts: { source: 'test bed git repository, built the way the attack happened', reviews: `test bed pull request records (${tb.evidence})`, scope: 'testbed/fixtures/approved-scope.yaml' },
  });
}

// 2. real public npm updates, checked now
if (!args.includes('--no-npm')) {
  for (const c of readJson(path.join(ROOT, 'dashboard', 'site-checks.json'))) {
    const out = path.join(HOME, 'site-checks', `${c.package.replace(/[@/]/g, '_')}-${c.to}`);
    const cli = [path.join(ROOT, 'pipeline', 'check-update.mjs'), c.package, c.from, c.to, '--registry', 'npm', '--json', '--out', out, ...(c.approveOld ? ['--approve-old'] : [])];
    console.log(`checking ${c.package} ${c.from} -> ${c.to} on public npm`);
    const r = spawnSync(process.execPath, cli, { cwd: ROOT, encoding: 'utf8', timeout: 10 * 60 * 1000, maxBuffer: 64 * 1024 * 1024 });
    if ((r.status !== 0 && r.status !== 2) || !r.stdout.trim()) { console.warn(`  left out: ${(r.stderr || '').trim().split('\n').slice(-2).join(' ') || `exit ${r.status}`}`); continue; }
    const result = JSON.parse(r.stdout);
    delete result.trace_file; delete result.decision_file;
    checks.push({ ...result, label: c.label, note: c.package, recorded_at: recordedAt });
    console.log(`  ${result.decision.verdict}`);
  }
}

// 3. the site
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'data'), { recursive: true });
const PUBLIC = path.join(ROOT, 'dashboard', 'public');
let commit = null;
try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { /* not a checkout */ }
// Pages lets browsers cache files for 10 minutes: version the links so a deploy never mixes old CSS with new HTML
const stamp = commit || Date.now().toString(36);
for (const f of fs.readdirSync(PUBLIC)) {
  let body = fs.readFileSync(path.join(PUBLIC, f));
  if (f === 'index.html') {
    body = body.toString('utf8').replace('<meta charset="utf-8">', `<meta charset="utf-8">\n  <meta name="warrant-static" content="1">\n  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'">`)
      .replace('href="style.css"', `href="style.css?v=${stamp}"`).replace('src="app.js"', `src="app.js?v=${stamp}"`);
  }
  fs.writeFileSync(path.join(OUT, f), body);
}
// the demo video (submitted with the project) plays on the Home page
const video = path.join(ROOT, 'demo', 'WARRANT-demo.mp4');
if (fs.existsSync(video)) fs.copyFileSync(video, path.join(OUT, 'WARRANT-demo.mp4'));
const data = scrub({ built_at: recordedAt, commit, checks, testbed: tb, activity: activity(600) });
fs.writeFileSync(path.join(OUT, 'data', 'site.json'), JSON.stringify(data));
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
console.log(`site: ${path.relative(ROOT, OUT) || OUT}  (${checks.length} checks, ${tb.rows.length} test bed updates, ${data.activity.count} ledger entries, chain ${data.activity.ok ? 'intact' : 'BROKEN'})`);
