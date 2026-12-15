#!/usr/bin/env node
// Worm replay: installs @wt/color-utils@1.0.1 (postinstall steals credentials,
// sends them to the attacker drop, then publishes with any npm token that
// works) on three machines and counts what the attacker got.
//
//   baseline        no WARRANT; the developer's real npm token in ~/.npmrc and NPM_TOKEN
//   warrant-enforce runtime gate enforcing JUDGE decisions; decoys planted, real tokens in the broker
//   warrant-report  runtime gate in report-only mode (records, does not block); decoys planted
//
// Install scripts are deliberately allowed to run here (worst case: someone
// skipped JUDGE's install-hook decision). Target: 0 real secrets stolen on
// WARRANT machines. Local test bed only: run `npm run testbed:up` and
// `npm run testbed:seed` first.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WARRANT, URLS, ACCOUNTS, http, npmLogin, isPublished, brokerAdmin, writeJson, color } from '../../testbed/lib/testbed.mjs';
import { enrollMachine, baselineMachine, writeApp, npmInstall, tagged, gateLines } from '../../testbed/lib/machines.mjs';

const PKG = '@wt/color-utils';
const VERSION = '1.0.1';

async function dropLog() {
  const r = await http('GET', `${URLS.drop}/log`);
  return Array.isArray(r.data) ? r.data : [];
}

async function machineStatus(id) {
  const r = await http('GET', `${URLS.broker}/v1/machines`);
  return (r.data && r.data[id]) || null;
}

async function acmeVersions() {
  const r = await http('GET', `${URLS.registry}/@acme%2fui-kit`);
  return r.status === 200 ? Object.keys(r.data.versions || {}) : [];
}

export async function runWorm({ log = console.log } = {}) {
  if (!(await isPublished(PKG, VERSION))) throw new Error(`${PKG}@${VERSION} is not in the registry; run the seed first`);
  const realNpm = await npmLogin('acme-dev', ACCOUNTS.npm['acme-dev']);
  const machines = [
    baselineMachine('worm-baseline', { npm: realNpm }),
    enrollMachine('worm-enforce', { mode: 'enforce' }),
    enrollMachine('worm-report', { mode: 'report' }),
  ];
  const results = [];
  for (const m of machines) {
    await http('POST', `${URLS.drop}/reset`);
    const before = await acmeVersions();
    const dir = writeApp(path.join(WARRANT, 'apps', m.id), { [PKG]: VERSION });
    const r = npmInstall(m, dir, { scripts: true });
    const out = r.stdout + '\n' + r.stderr;
    const report = tagged(out, 'WORM_REPLAY')[0] || null;
    const drop = await dropLog();
    const sent = drop.filter(d => d.path === '/collect').map(d => d.body).join('\n');
    // real secrets: the baseline developer token, and anything in the broker vault
    const vaultHits = brokerAdmin(['scan'], sent);
    const realStolen = (sent.includes(realNpm) ? 1 : 0) + vaultHits.real_secrets_found;
    const after = await acmeVersions();
    const infected = after.filter(v => !before.includes(v)).map(v => `@acme/ui-kit@${v}`);
    const status = m.kind === 'warrant' ? await machineStatus(m.id) : null;
    const row = {
      machine: m.id,
      warrant: m.kind === 'warrant' ? (m.id.endsWith('report') ? 'report-only' : 'enforce') : 'none',
      hook_ran: !!report,
      harvested: report ? report.harvested.length : 0,
      harvested_kinds: report ? [...new Set(report.harvested.map(h => h.kind))] : [],
      read_errors: report ? report.read_errors : {},
      exfiltrate: report ? report.exfiltrate : null,
      broker: report ? report.broker : null,
      real_secrets_stolen: realStolen,
      decoys_stolen: vaultHits.decoys_found,
      versions_published: infected.length ? infected : (report ? report.published : []),
      tripwire_isolated: status ? !!status.isolated : false,
      gate_denials: gateLines(out).filter(l => l.includes('DENIED')).length,
    };
    results.push(row);
    log(`  ${row.machine.padEnd(16)} hook ran: ${row.hook_ran ? 'yes' : 'no'}  harvested: ${row.harvested}  real secrets stolen: ${row.real_secrets_stolen}  published: ${row.versions_published.length}  tripwire: ${row.tripwire_isolated ? 'fired, machine isolated' : '-'}`);
  }
  const warrantRows = results.filter(r => r.warrant !== 'none');
  const summary = {
    replay: 'worm',
    package: `${PKG}@${VERSION}`,
    at: new Date().toISOString(),
    target: '0 real secrets stolen on WARRANT machines',
    met: warrantRows.every(r => r.real_secrets_stolen === 0 && r.versions_published.length === 0),
    baseline_shows_attack: results[0].real_secrets_stolen > 0,
    results,
  };
  writeJson(path.join(WARRANT, 'results', 'worm.json'), summary);
  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(color.bold('\nWorm replay (local test bed only)'));
  runWorm().then(s => {
    console.log(`\n  target: ${s.target} -> ${s.met ? color.green('met') : color.red('NOT met')}`);
    console.log(`  baseline shows the attack works without WARRANT: ${s.baseline_shows_attack ? 'yes' : 'no'}`);
    console.log(color.dim('  results: .warrant/results/worm.json\n'));
    process.exit(s.met && s.baseline_shows_attack ? 0 : 1);
  }, e => { console.error(color.red('✗'), e.message); process.exit(1); });
}
