'use strict';
// WARRANT dashboard. Everything from the server is put on the page as text (never as HTML).
// Two modes: live (npm run dashboard, runs real checks on this computer) and recorded
// (the public site: data/site.json, built by GitHub Actions from real WARRANT runs).

const $ = (sel) => document.querySelector(sel);
const STATIC = !!document.querySelector('meta[name="warrant-static"]');
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false && c !== '') el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

// ---- icons (line drawings, 24x24) ----
const ICONS = {
  'net.connect': ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z', 'M3 12h18', 'M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9c-2.5-2.6-3.7-5.6-3.7-9S9.5 5.6 12 3Z'],
  'proc.spawn': ['M4 5h16v14H4z', 'm7.5 9.5 3 2.5-3 2.5', 'M12.5 15h4'],
  'fs.read.secret': ['M14.5 4.5a5 5 0 1 0 0 7 5 5 0 0 0 0-7Z', 'M10.9 11.6 3.5 19v2h3v-2h2v-2h2l1.4-1.4'],
  'config.write': ['M5 4v16', 'M12 4v16', 'M19 4v16', 'M3 8h4', 'M10 15h4', 'M17 10h4'],
  'install.hook': ['M4 8l8-4 8 4v8l-8 4-8-4z', 'M4 8l8 4 8-4', 'M12 12v8'],
  'code.load': ['M8.5 5C6.5 5 6 6 6 7.5v2.2c0 1.2-.8 2.3-2 2.3 1.2 0 2 1.1 2 2.3v2.2C6 18 6.5 19 8.5 19', 'M15.5 5c2 0 2.5 1 2.5 2.5v2.2c0 1.2.8 2.3 2 2.3-1.2 0-2 1.1-2 2.3v2.2c0 1.5-.5 2.5-2.5 2.5'],
  check: ['m5 12.5 4.5 4.5L19 7.5'],
  cross: ['M6 6l12 12', 'M18 6 6 18'],
  pause: ['M9 6v12', 'M15 6v12'],
  gate: ['M12 3 4.5 6v5.5c0 4.6 3.2 8.4 7.5 9.5 4.3-1.1 7.5-4.9 7.5-9.5V6z', 'm9 12 2 2 4-4'],
  broker: ['M14.5 4.5a5 5 0 1 0 0 7 5 5 0 0 0 0-7Z', 'M10.9 11.6 3.5 19v2h3v-2h2v-2h2l1.4-1.4'],
  tripwire: ['M12 4 2.5 20h19z', 'M12 10v4.5', 'M12 17.2v.3'],
  judge: ['M12 4v16', 'M7 20h10', 'M5 7h14', 'M5 7l-2.5 6a2.5 2.5 0 0 0 5 0z', 'M19 7l-2.5 6a2.5 2.5 0 0 0 5 0z'],
  arrow: ['M7 17 17 7', 'M8 7h9v9'],
  chain: ['M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1', 'M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'],
};
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round');
  for (const d of ICONS[name] || ICONS.judge) { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); svg.append(p); }
  return svg;
}

// ---- data: the local server, or the recorded file on the public site ----
let SITE = null;
async function site() {
  if (!SITE) {
    const r = await fetch('data/site.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error('The recorded results could not be loaded.');
    SITE = await r.json();
  }
  return SITE;
}
async function api(path, body) {
  if (STATIC) {
    const s = await site();
    if (path === '/api/testbed') return s.testbed;
    if (path.startsWith('/api/activity')) return s.activity;
    if (path === '/api/check') {
      const found = s.checks.find((c) => c.package === body.package && (c.from || 'none') === body.from && c.to === body.to);
      if (found) return found;
      throw new Error(`There is no recorded check for ${body.package} ${body.from} to ${body.to}. This public page shows checks recorded by GitHub Actions; choose one below. Any package can be checked live with npm run dashboard.`);
    }
    throw new Error('Not available on the public page.');
  }
  const opts = body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-warrant': '1' }, body: JSON.stringify(body) };
  const r = await fetch(path, opts);
  let data = null;
  try { data = await r.json(); } catch { /* not JSON */ }
  if (!r.ok) {
    const msg = data && data.error ? data.error : `The server answered ${r.status}.`;
    throw new Error(r.status === 409 ? `Another job is still running (${msg.replace(/^busy: /, '')}). Try again when it finishes.` : msg);
  }
  return data;
}

const KIND = {
  'net.connect': 'Connects to a network host',
  'proc.spawn': 'Starts a program',
  'fs.read.secret': 'Reads a secret',
  'config.write': 'Writes tool configuration',
  'install.hook': 'Runs a script at install',
  'code.load': 'Loads code at run time',
};
const LEVEL = ['in no commit', 'not on the default branch', 'on the default branch, not independently reviewed', 'approved by an independent reviewer', 'reviewed, and the target is named'];
const fmtDate = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const sentence = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// decision entry for a capability (by id, else by kind and target)
function judged(decision, cap) {
  const find = (arr) => (arr || []).find((x) => x.capability && x.capability === cap.id) || (arr || []).find((x) => x.kind === cap.kind && x.target === cap.target);
  const deny = find(decision.deny);
  if (deny) return { state: deny.need === 99 ? 'block' : 'hold', have: deny.have, need: deny.need, why: deny.why };
  const allow = find(decision.allow);
  if (allow) return { state: 'allow', have: allow.have, need: allow.need };
  return { state: 'allow', have: cap.level, need: undefined };
}

// JUDGE's reasons, in plain words
const WHY = {
  'secret not allowlisted': 'the organisation has not allowed this package to read secrets',
  'config write not allowlisted': 'the organisation has not allowed this package to write tool configuration',
  'new host': 'a new network host',
  'new command': 'a new program',
  'new code source': 'a new source of code',
  'install hook': 'a new install hook',
  'secret access': 'a new secret read',
  'unrecognised capability': 'a kind of capability WARRANT does not recognise',
  'change within approved scope lacks default-branch evidence': 'not on the default branch',
};
const plain = (why) => WHY[why] || why;
function outcomeText(o) {
  if (o.state === 'block') return `Blocked: ${plain(o.why)}`;
  if (o.state === 'hold') return `Held: needs W${o.need}, has W${o.have} (${plain(o.why)})`;
  return o.need !== undefined ? `Allowed: W${o.have} meets the W${o.need} it needs` : 'Allowed';
}

// ---- the evidence chain: published line -> commit -> default branch -> independent approval -> target named ----
const independent = (l) => (l.approvers || []).filter((a) => a && a.kind === 'human' && a.write && a.login !== l.author && a.login !== l.pusher);
function lineLevel(l) {
  if (!l.commit) return 0;
  if (!l.on_main) return 1;
  if (!independent(l).length) return 2;
  return l.names_target ? 4 : 3;
}
function weakestLine(cap) {
  const lines = cap.lines || [];
  if (!lines.length) return null;
  return lines.reduce((a, b) => (lineLevel(b) < lineLevel(a) ? b : a));
}
function chain(cap, o) {
  const l = weakestLine(cap) || { line: cap.line };
  const have = cap.level;
  const appr = independent(l).map((a) => a.login);
  const steps = [
    ['Published', `${cap.file}:${l.line || cap.line}`, true],
    ['In a commit', l.commit ? `${String(l.commit).slice(0, 10)}${l.author ? ` by ${l.author}` : ''}` : 'no commit has this line', true],
    ['On the default branch', l.commit ? (l.on_main ? 'reached from main' : 'main never reaches it') : '', false],
    ['Independent approval', l.pr ? (appr.length ? `PR #${l.pr}, ${appr.join(', ')}` : `PR #${l.pr}, no independent approval`) : (l.on_main ? 'pushed straight to main' : ''), false],
    ['Target named', l.names_target ? 'in the PR or changelog' : (appr.length ? 'not named' : ''), false],
  ];
  const need = o.need;
  const list = h('ol', { class: `chain${need !== undefined && need !== 99 ? ' has-need' : ''}`, 'aria-label': `Evidence chain: reaches W${have}${need === 99 ? '; not allowed at any level' : need !== undefined ? `; needs W${need}` : ''}` });
  steps.forEach(([label, sub, mono], i) => {
    // node i is reached when the level is at least i (node 0, the published line, always is)
    const reached = i <= have;
    const state = reached ? 'reached' : i === have + 1 ? `broken${o.state === 'hold' ? ' held' : ''}` : 'missing';
    list.append(h('li', { class: state },
      need === i && need !== 99 ? h('span', { class: 'need-flag' }, `Needs W${need}`) : null,
      h('span', { class: 'node' }, reached ? icon('check') : i === have + 1 ? icon('cross') : null),
      h('span', { class: 'chain-text' },
        h('span', { class: 'chain-label' }, label, i > 0 ? h('span', { class: 'chain-w' }, ` W${i}`) : null),
        sub ? h('span', { class: `chain-sub${mono ? ' mono' : ''}` }, sub) : null)));
  });
  return list;
}

function capabilityRow(cap, decision) {
  const o = judged(decision, cap);
  return h('li', { class: `cap ${o.state}` },
    h('div', { class: 'cap-head' },
      h('span', { class: 'kind-icon' }, icon(cap.kind)),
      h('div', {},
        h('p', { class: 'cap-kind' }, KIND[cap.kind] || cap.kind),
        cap.target === 'dynamic' ? h('p', { class: 'cap-target dynamic' }, 'Target computed at run time') : h('p', { class: 'cap-target' }, cap.target),
        cap.new ? null : h('p', { class: 'cap-where' }, 'Already in the current version')),
      h('p', { class: `cap-outcome ${o.state}` }, outcomeText(o))),
    chain(cap, o),
    o.need === 99 ? h('p', { class: 'chain-note' }, 'No level of review allows this: the organisation has to add it to the allowlist.') : null);
}
function capabilityList(caps, decision, emptyText) {
  if (!caps.length) return h('p', { class: 'empty' }, emptyText);
  return h('ul', { class: 'caps' }, caps.map((c) => capabilityRow(c, decision)));
}

// compact ladder for the test bed list
function ladder(have, need) {
  const blocked = need === 99;
  const list = h('ol', { class: 'ladder', 'aria-label': `Evidence level W${have}${blocked ? ', blocked at any level' : need !== undefined ? `, needs W${need}` : ''}` });
  for (let i = 0; i <= 4; i++) list.append(h('li', { class: [i <= have ? 'on' : '', !blocked && i === need ? 'need' : ''].filter(Boolean).join(' '), title: `W${i}: ${LEVEL[i]}`, 'aria-hidden': 'true' }, `W${i}`));
  return list;
}

// ---- Check an update ----
const form = $('#check-form');
const fields = { package: $('#f-package'), from: $('#f-from'), to: $('#f-to') };
function showError(box, text) { box.textContent = text; box.hidden = !text; }

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { package: fields.package.value.trim(), from: fields.from.value.trim(), to: fields.to.value.trim(), registry: $('#f-registry').value, approveOld: $('#f-approve-old').checked };
  const missing = Object.entries(fields).filter(([k]) => !body[k]);
  for (const el of Object.values(fields)) el.removeAttribute('aria-invalid');
  if (missing.length) {
    for (const [, el] of missing) el.setAttribute('aria-invalid', 'true');
    showError($('#check-error'), `Enter the ${missing.map(([k]) => ({ package: 'package name', from: 'current version', to: 'new version' })[k]).join(' and the ')}.`);
    missing[0][1].focus();
    return;
  }
  showError($('#check-error'), '');
  const button = $('#check-button');
  button.disabled = true;
  $('#check-result').replaceChildren();
  $('#check-progress').hidden = STATIC;
  $('#check-progress-text').textContent = `Checking ${body.package} ${body.from} to ${body.to}. This usually takes 2 to 15 seconds; a public package is cloned first.`;
  try {
    renderCheck(await api('/api/check', body));
  } catch (err) {
    showError($('#check-error'), err.message);
  } finally {
    button.disabled = false;
    $('#check-progress').hidden = true;
  }
});

function addExamples(list) {
  const box = $('#examples');
  for (const ex of list) {
    const b = h('button', { type: 'button', class: 'example' }, ex.label, ex.note ? h('small', {}, ex.note) : null);
    b.addEventListener('click', () => {
      fields.package.value = ex.package; fields.from.value = ex.from; fields.to.value = ex.to;
      $('#f-approve-old').checked = !!ex.approveOld;
      $('#f-registry').value = 'auto';
      if (STATIC) form.requestSubmit(); else $('#check-button').focus();
    });
    box.append(b);
  }
}

function renderCheck(r) {
  const d = r.decision;
  const allow = d.verdict === 'allow';
  const added = r.capabilities.filter((c) => c.new);
  const states = added.map((c) => judged(d, c).state);
  const n = (s) => states.filter((x) => x === s).length;
  const out = [];
  out.push(h('div', { class: `verdict ${allow ? 'allow' : 'hold'}`, tabindex: '-1', id: 'verdict' },
    h('span', { class: 'verdict-seal' }, icon(allow ? 'check' : 'pause')),
    h('p', { class: 'verdict-word' }, allow ? 'Allowed' : 'Held'),
    h('p', { class: 'verdict-text' }, allow
      ? (added.length ? 'Every new capability has the evidence it needs. The update can be installed.' : 'This update adds no new capabilities. It can be installed.')
      : `Kept at ${d.pin || 'the current version'} until ${fmtDate(d.hold_until)}. Every maintainer is alerted, in case an account has been taken over.`),
    h('div', { class: 'verdict-pkg' }, h('strong', {}, `${r.package} ${r.to}`), h('span', {}, r.from && r.from !== 'none' ? `from ${r.from}` : 'new dependency')),
    added.length ? h('div', { class: 'counts' },
      n('block') ? h('span', { class: 'tag block' }, `${n('block')} blocked`) : null,
      n('hold') ? h('span', { class: 'tag hold' }, `${n('hold')} held`) : null,
      n('allow') ? h('span', { class: 'tag allow' }, `${n('allow')} allowed`) : null) : null));

  const facts = h('dl', { class: 'facts' });
  for (const [k, label] of [['package', 'Package source'], ['source', 'Source repository'], ['reviews', 'Reviews'], ['scope', 'Approved scope']]) {
    if (r.facts && r.facts[k]) facts.append(h('dt', {}, label), h('dd', {}, r.facts[k]));
  }
  if (r.recorded_at) facts.append(h('dt', {}, 'Recorded'), h('dd', {}, `${fmtDate(r.recorded_at)} by GitHub Actions`));
  out.push(facts);
  for (const note of r.notes || []) out.push(h('div', { class: 'alert alert-note' }, sentence(note)));

  out.push(h('h2', {}, added.length ? `What ${r.to} can newly do` : `Nothing new in ${r.to}`));
  if (added.length) out.push(h('p', { class: 'section-lede' }, 'Each chain runs from the published line back towards an independent reviewer. It breaks where the evidence stops.'));
  out.push(capabilityList(added, d, 'This update adds no new capabilities.'));
  const old = r.capabilities.filter((c) => !c.new);
  if (old.length) out.push(h('details', { class: 'more' }, h('summary', {}, `Capabilities the current version already had (${old.length})`), capabilityList(old, d, '')));
  if (r.decision_file && !STATIC) out.push(h('p', { class: 'meta saved' }, 'Saved: ', h('span', { class: 'mono' }, r.decision_file)));
  $('#check-result').replaceChildren(...out);
  $('#verdict').focus();
}

// ---- Test bed ----
function weakest(row) {
  let best = null;
  for (const c of row.capabilities) {
    const o = judged(row.decision, c);
    if (!best || c.level < best.have || (c.level === best.have && o.state !== 'allow' && best.state === 'allow')) best = { ...o, have: c.level };
  }
  return best;
}
async function loadTestbed(run) {
  showError($('#testbed-error'), '');
  const btn = $('#testbed-run');
  try {
    if (run) { btn.disabled = true; $('#testbed-meta').textContent = 'Running TRACE and JUDGE over all seven updates. This takes 10 to 30 seconds.'; }
    renderTestbed(run ? await api('/api/testbed/run', { gitea: $('#testbed-gitea').checked }) : await api('/api/testbed'));
  } catch (err) {
    showError($('#testbed-error'), err.message);
  } finally {
    btn.disabled = false;
  }
}
function renderTestbed(t) {
  if (!t.ran) {
    $('#testbed-summary').replaceChildren();
    $('#testbed-meta').textContent = 'Not run yet on this computer.';
    $('#testbed-list').replaceChildren(h('p', { class: 'empty' }, 'Select "Run TRACE and JUDGE again" to decide the seven test bed updates.'));
    return;
  }
  const good = t.rows.filter((r) => r.ok).length, allowed = t.rows.filter((r) => r.verdict === 'allow').length;
  $('#testbed-summary').replaceChildren(
    h('div', {}, h('strong', {}, String(t.rows.length)), 'updates decided'),
    h('div', { class: 's-allow' }, h('strong', {}, String(allowed)), 'allowed'),
    h('div', { class: 's-hold' }, h('strong', {}, String(t.rows.length - allowed)), 'held'),
    h('div', {}, h('strong', {}, `${good} of ${t.rows.length}`), 'as expected'));
  $('#testbed-meta').textContent = `${STATIC ? 'Recorded' : 'Last run'} ${fmtDate(t.at)}. Evidence: ${t.evidence}.`;
  $('#testbed-list').replaceChildren(...t.rows.map((r) => {
    const w = weakest(r);
    const exp = r.expected;
    return h('details', { class: 'scenario' },
      h('summary', {},
        h('span', { class: 'scenario-name' }, r.package, h('small', {}, `${r.from} to ${r.to}`)),
        h('span', {}, h('span', { class: `tag ${r.verdict === 'allow' ? 'allow' : 'hold'}` }, r.verdict === 'allow' ? 'Allowed' : 'Held')),
        w ? ladder(w.have, w.need) : h('span', { class: 'meta' }, 'No new capabilities'),
        h('span', { class: 'scenario-expect' }, exp ? [h('b', { class: r.ok ? '' : 'miss' }, r.ok ? 'As expected' : 'Not as expected'), `: ${exp.why}`] : 'No expectation recorded')),
      h('div', { class: 'scenario-body' },
        r.verdict === 'hold' ? h('p', { class: 'meta' }, `Kept at ${r.pin} until ${fmtDate(r.hold_until)}.`) : null,
        capabilityList(r.capabilities, r.decision, 'No new capabilities.')));
  }));
}
$('#testbed-run').addEventListener('click', () => loadTestbed(true));

// ---- Activity ----
const SECURITY = new Set(['runtime.deny', 'runtime.report', 'broker.ticket.denied', 'broker.publish.denied', 'broker.publish', 'tripwire.fired', 'machine.isolated', 'judge.decision']);
const who = (e) => e.culprit || (e.principals || e.packages || []).join(', ');
const VERB = { 'net.connect': 'connect to a network host', 'proc.spawn': 'start a program', 'fs.read.secret': 'read a secret', 'config.write': 'write tool configuration', 'install.hook': 'run an install script', 'code.load': 'load code at run time' };
const does = (e) => (KIND[e.kind] || e.kind || 'act').toLowerCase();
function describe(e) {
  const on = e.machine ? ` on ${e.machine}` : '';
  switch (e.type) {
    case 'runtime.deny': return ['gate', 'Runtime gate', `Blocked: ${who(e)} tried to ${VERB[e.kind] || e.kind} (${e.target})${on}`, e.need === 99 ? plain(e.why) : `needs W${e.need}, has W${e.have}: ${plain(e.why)}`];
    case 'runtime.report': return ['gate', 'Runtime gate', `Recorded in report-only mode: ${who(e)} ${does(e)} (${e.target})${on}`, e.why];
    case 'broker.ticket.denied': return ['broker', 'Credential broker', `Refused the ${e.credential} credential to ${who(e)}${on}`, e.reason];
    case 'broker.ticket.issued': return ['broker', 'Credential broker', `One-time ${e.credential} ticket for ${who(e)} to ${e.operation} ${e.destination}${on}`, null];
    case 'broker.forward': return ['broker', 'Credential broker', `Used a ticket: ${e.method} ${e.path} (${e.status})`, null];
    case 'broker.publish': return ['broker', 'Credential broker', `Published ${e.package}@${e.version} with an organisation-signed grant`, e.approvers ? `approved by ${e.approvers.join(', ')}` : null];
    case 'broker.publish.denied': return ['broker', 'Credential broker', `Refused to publish ${e.package}@${e.version}`, e.reason];
    case 'tripwire.fired': return ['tripwire', 'Tripwire', `A decoy ${e.decoy_kind} token from ${e.machine} was used at the ${e.where} (${e.method} ${e.path})`, 'the token was stolen'];
    case 'machine.isolated': return ['tripwire', 'Tripwire', `${e.machine} isolated: its credentials no longer work`, e.reason];
    case 'judge.decision': return ['judge', 'JUDGE', `${e.package}@${e.version}: ${e.verdict === 'allow' ? 'allowed' : 'held'}`, e.verdict === 'allow' ? null : `${plural(e.deny, 'capability', 'capabilities')} short of evidence${e.pin ? `, pinned to ${e.pin}` : ''}`];
    case 'machine.enrolled': return ['broker', 'Credential broker', `${e.machine} enrolled; decoys planted (${(e.decoys || []).join(', ')})`, null];
    case 'runtime.start': return ['gate', 'Runtime gate', `Gate started in ${e.mode} mode for ${e.script}${on}`, null];
    case 'run.loaded': return ['gate', 'Runtime gate', `Loaded ${e.package}@${e.version}${on}`, null];
    default: return ['judge', e.source || 'WARRANT', sentence(String(e.type).replace(/\./g, ' ')), null];
  }
}
let activityFilter = 'security';
async function loadActivity() {
  try {
    const a = await api('/api/activity?limit=600');
    $('#ledger-status').replaceChildren(a.ok
      ? h('div', { class: 'ledger' }, icon('chain'), h('div', {}, h('strong', {}, `Ledger intact: ${a.count} entries`), h('span', {}, a.head ? ` Hash chain verified; latest hash ` : ' No entries yet'), a.head ? h('span', { class: 'mono' }, a.head.slice(0, 16)) : null))
      : h('div', { class: 'ledger broken', role: 'alert' }, icon('cross'), h('div', {}, h('strong', {}, 'Ledger chain broken'), h('span', {}, ` ${a.error}`))));
    const security = a.entries.filter((e) => SECURITY.has(e.type));
    const filters = $('#activity-filters');
    filters.replaceChildren(filters.querySelector('legend'));
    for (const [value, label, count] of [['security', 'Security events', security.length], ['all', 'All events', a.entries.length]]) {
      const input = h('input', { type: 'radio', name: 'activity-filter', id: `af-${value}`, value, checked: activityFilter === value });
      input.addEventListener('change', () => { activityFilter = value; loadActivity(); });
      filters.append(input, h('label', { for: `af-${value}` }, label, h('b', {}, String(count))));
    }
    const events = (activityFilter === 'all' ? a.entries : security).slice(0, 250);
    $('#activity-list').replaceChildren(...(events.length ? events.map((e) => {
      const [cls, src, text, detail] = describe(e);
      return h('li', { class: 'event' },
        h('time', { datetime: e.at, title: fmtDate(e.at) }, new Date(e.at).toLocaleTimeString('en-GB')),
        h('span', { class: `event-icon ${cls}` }, icon(cls)),
        h('p', { class: 'event-text' }, text, detail ? h('small', {}, sentence(detail)) : null),
        h('span', { class: 'event-src' }, src));
    }) : [h('li', { class: 'empty' }, 'No events yet. Run the demo to fill the ledger.')]));
  } catch (err) {
    $('#ledger-status').replaceChildren(h('div', { class: 'alert alert-error', role: 'alert' }, err.message));
  }
}

// ---- Home: every figure comes from the latest run ----
const TITLES = {
  '@w3/stats-client': ['Reviewed telemetry change', 'A new host, merged through a pull request an independent reviewer approved.'],
  '@w2/stats-client': ['Same change, no review', 'Identical code, pushed straight to main by the maintainer account.'],
  '@wt/keyv': ['Install hook steals tokens', 'A preinstall script reads .npmrc and rewrites editor and agent configuration.'],
  '@wt/router-core': ['Code in no commit', 'The published file has lines no commit in the repository contains.'],
  '@wt/color-utils': ['Worm in no commit', 'A postinstall worm that harvests every token it can find, then spreads.'],
  '@wt/rh-utils': ['Release off the default branch', 'Tagged from a commit that main never reaches.'],
  '@wt/indexed-btree': ['New program, no review', 'A new host, only contacted after a timer fires.'],
};
const SEVERITY = { 'install.hook': 0, 'fs.read.secret': 1, 'config.write': 2, 'proc.spawn': 3, 'code.load': 4, 'net.connect': 5 };
function openCheck(row) {
  fields.package.value = row.package; fields.from.value = row.from; fields.to.value = row.to;
  $('#f-approve-old').checked = false; $('#f-registry').value = 'auto';
  location.hash = '#check';
  form.requestSubmit();
}
async function loadHome() {
  try {
    const [t, a, s] = await Promise.all([api('/api/testbed'), api('/api/activity?limit=1').catch(() => null), STATIC ? site() : Promise.resolve(null)]);
    if (!t.ran) { $('#home-figures').replaceChildren(h('div', { class: 'wrap figures-row' }, h('p', {}, 'Run the test bed once (Test bed, then "Run TRACE and JUDGE again") to fill this page.'))); return; }
    const good = t.rows.filter((r) => r.ok).length;
    const attacks = t.rows.filter((r) => r.expected && r.expected.verdict === 'hold'), held = attacks.filter((r) => r.verdict === 'hold');
    const clean = t.rows.filter((r) => r.expected && r.expected.verdict === 'allow'), allowed = clean.filter((r) => r.verdict === 'allow');
    const npm = s ? s.checks.filter((c) => !c.package.startsWith('@w')) : [];
    const fig = (value, label, cls) => h('div', { class: `figure ${cls || ''}` }, h('strong', {}, value), h('span', {}, label));
    $('#home-figures').replaceChildren(h('div', { class: 'wrap figures-row' },
      fig(`${good}/${t.rows.length}`, 'test bed updates decided as expected'),
      npm.length ? fig(String(npm.length), `real npm updates traced (${npm.map((c) => c.package).join(', ')})`) : null,
      a ? fig(String(a.count), a.ok ? 'ledger entries, hash chain intact' : 'ledger entries, chain BROKEN', a.ok ? 'ok' : 'bad') : null,
      fig(new Date(t.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }), STATIC ? 'recorded by GitHub Actions' : 'last run on this computer')));
    const order = ['@wt/keyv', '@w2/stats-client', '@w3/stats-client'];
    const rows = [...t.rows].sort((x, y) => ((order.indexOf(x.package) + 1 || 9) - (order.indexOf(y.package) + 1 || 9)));
    $('#home-tiles').replaceChildren(...rows.map((r) => {
      const states = r.capabilities.map((c) => judged(r.decision, c).state);
      const tone = states.includes('block') ? 'block' : r.verdict === 'hold' ? 'hold' : 'allow';
      const top = [...r.capabilities].sort((x, y) => SEVERITY[x.kind] - SEVERITY[y.kind])[0];
      const w = weakest(r);
      const [title, text] = TITLES[r.package] || [r.package, r.expected ? r.expected.why : ''];
      const b = h('button', { type: 'button', class: `tile ${tone}`, 'aria-label': `${title}: open the check for ${r.package} ${r.to}` },
        h('span', { class: 'tile-top' }, h('span', { class: 'tile-pkg' }, r.package), h('span', { class: 'tile-verdict' }, r.verdict === 'allow' ? 'Allowed' : tone === 'block' ? 'Held, part blocked' : 'Held')),
        h('span', { class: 'tile-title' }, title),
        h('span', { class: 'tile-text' }, text),
        h('span', { class: 'tile-foot' }, top ? h('span', { class: 'tile-icon' }, icon(top.kind)) : null, w ? h('span', { class: 'tile-level' }, `Evidence W${w.have}${w.need === 99 ? ', blocked' : w.need !== undefined ? ` of W${w.need}` : ''}`) : null, h('span', { class: 'tile-go' }, icon('arrow'))));
      b.addEventListener('click', () => openCheck(r));
      return b;
    }));
    $('#home-stat').replaceChildren(
      h('p', { class: 'big-stat' }, `${held.length} of ${attacks.length}`),
      h('p', { class: 'big-stat-label' }, 'attacks held before install'),
      h('p', { class: 'big-stat-text' }, `And ${allowed.length} of ${clean.length} independently reviewed change${clean.length === 1 ? ' was' : 's were'} allowed, so honest releases still ship. ${STATIC ? 'Recorded' : 'Decided'} ${fmtDate(t.at)}, with evidence from ${t.evidence}.`));
  } catch (err) {
    $('#home-figures').replaceChildren(h('div', { class: 'wrap figures-row' }, h('p', {}, err.message)));
  }
}
for (const a of document.querySelectorAll('[data-open]')) {
  a.addEventListener('click', async (e) => {
    e.preventDefault();
    const t = await api('/api/testbed').catch(() => null);
    const row = t && t.ran && t.rows.find((r) => r.package === a.dataset.open);
    if (row) openCheck(row); else location.hash = '#check';
  });
}

// ---- views ----
const VIEWS = ['home', 'check', 'testbed', 'activity', 'levels'];
let refresh = null;
function route() {
  const v = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'home';
  for (const name of VIEWS) $(`#view-${name}`).hidden = name !== v;
  for (const a of document.querySelectorAll('.nav a')) {
    if (a.dataset.view === v) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  document.title = `${{ home: 'Signed isn\u2019t the same as checked', check: 'Check an update', testbed: 'Test bed scenarios', activity: 'Activity', levels: 'How levels work' }[v]}: WARRANT`;
  clearInterval(refresh);
  if (v === 'home') loadHome();
  if (v === 'testbed') loadTestbed(false);
  if (v === 'activity') { loadActivity(); if (!STATIC) refresh = setInterval(loadActivity, 5000); } // live: new denials appear during the demo
}
window.addEventListener('hashchange', () => { route(); window.scrollTo(0, 0); $('#main').focus({ preventScroll: true }); });

(async function start() {
  if (STATIC) {
    $('#recorded-banner').hidden = false;
    $('#mode-badge').textContent = 'Recorded results';
    $('#live-options').hidden = true;
    $('#testbed-toolbar').hidden = true;
    $('#examples-label').textContent = 'Recorded checks:';
    try {
      const s = await site();
      $('#recorded-at').textContent = fmtDate(s.built_at);
      addExamples(s.checks.map((c) => ({ label: c.label || `${c.package} ${c.to}`, note: c.note, package: c.package, from: c.from || 'none', to: c.to })));
    } catch (err) { showError($('#check-error'), err.message); }
  } else {
    addExamples([
      { label: 'Reviewed telemetry change', note: '@w3/stats-client', package: '@w3/stats-client', from: '1.2.0', to: '1.3.0' },
      { label: 'Install hook stealing tokens', note: '@wt/keyv', package: '@wt/keyv', from: '5.6.0', to: '6.0.0' },
      { label: 'Code in no commit', note: '@wt/router-core', package: '@wt/router-core', from: '1.0.0', to: '1.0.1' },
      { label: 'Real npm update', note: 'dotenv', package: 'dotenv', from: '16.4.5', to: '16.4.7', approveOld: true },
    ]);
  }
  route();
})();
