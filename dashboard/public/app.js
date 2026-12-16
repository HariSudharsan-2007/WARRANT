'use strict';
// WARRANT dashboard. Everything from the server is put on the page as text (never as HTML).

const $ = (sel) => document.querySelector(sel);
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

async function api(path, body) {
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

// ---- the evidence ladder ----
function ladder(have, need) {
  const blocked = need === 99;
  const list = h('ol', { class: `ladder${blocked ? ' block' : ''}`, 'aria-label': `Evidence level W${have}${blocked ? ', blocked whatever the level' : need !== undefined ? `, needs W${need}` : ''}` });
  for (let i = 0; i <= 4; i++) {
    list.append(h('li', { class: [i <= have ? 'on' : '', !blocked && i === need ? 'need' : ''].filter(Boolean).join(' '), title: `W${i}: ${LEVEL[i]}`, 'aria-hidden': 'true' }, `W${i}`));
  }
  return list;
}

// decision entry for a capability (by id, else by kind and target)
function judged(decision, cap) {
  const find = (arr) => (arr || []).find((x) => (x.capability && x.capability === cap.id)) || (arr || []).find((x) => x.kind === cap.kind && x.target === cap.target);
  const deny = find(decision.deny);
  if (deny) return { state: deny.need === 99 ? 'block' : 'hold', have: deny.have, need: deny.need, why: deny.why };
  const allow = find(decision.allow);
  if (allow) return { state: 'allow', have: allow.have, need: allow.need };
  return { state: 'allow', have: cap.level, need: undefined };
}

// JUDGE's reasons, in plain words
const WHY = {
  'secret not allowlisted': 'this package may not read secrets the organisation has not allowed',
  'config write not allowlisted': 'this package may not write tool configuration the organisation has not allowed',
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

function capabilityRow(cap, decision) {
  const o = judged(decision, cap);
  return h('li', { class: 'cap' },
    h('div', {},
      h('p', { class: 'cap-kind' }, KIND[cap.kind] || cap.kind),
      cap.target === 'dynamic' ? h('p', { class: 'cap-target dynamic' }, 'Target computed at run time') : h('p', { class: 'cap-target' }, cap.target),
      h('p', { class: 'cap-where' }, h('span', { class: 'mono' }, `${cap.file}:${cap.line}`), cap.new ? '' : ', already in the current version')),
    h('div', {}, ladder(o.have, o.need), h('p', { class: 'ladder-key' }, o.need === 99 ? 'Not allowed at any level' : o.need !== undefined ? `Needs W${o.need}` : '')),
    h('div', {},
      cap.why ? h('p', { class: 'cap-why' }, sentence(cap.why)) : h('p', { class: 'cap-why' }, `W${cap.level}: ${LEVEL[cap.level]}`),
      h('p', { class: `cap-outcome ${o.state}` }, outcomeText(o))));
}

function capabilityList(caps, decision, emptyText) {
  if (!caps.length) return h('p', { class: 'empty' }, emptyText);
  return h('ul', { class: 'caps' }, caps.map((c) => capabilityRow(c, decision)));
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
  $('#check-progress').hidden = false;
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

for (const b of document.querySelectorAll('[data-example]')) {
  b.addEventListener('click', () => {
    const [pkg, from, to, approve] = b.dataset.example.split(' ');
    fields.package.value = pkg; fields.from.value = from; fields.to.value = to;
    $('#f-approve-old').checked = approve === 'approve';
    $('#f-registry').value = 'auto';
    $('#check-button').focus();
  });
}

function renderCheck(r) {
  const d = r.decision;
  const allow = d.verdict === 'allow';
  const added = r.capabilities.filter((c) => c.new);
  const out = [];
  out.push(h('div', { class: `verdict ${allow ? 'allow' : 'hold'}`, tabindex: '-1', id: 'verdict' },
    h('div', { class: 'verdict-word' }, allow ? 'Allowed' : 'Held'),
    h('p', { class: 'verdict-title' }, `${r.package} ${r.to}`, h('span', { class: 'meta' }, r.from ? `  (current version ${r.from})` : '  (new dependency)')),
    h('p', { class: 'verdict-text' }, allow
      ? 'Every capability has the evidence it needs. The update can be installed.'
      : `Kept at ${d.pin || 'the current version'} until ${fmtDate(d.hold_until)}. Every maintainer is alerted, in case an account has been taken over.`)));

  const facts = h('dl', { class: 'facts' });
  for (const [k, label] of [['package', 'Package source'], ['source', 'Source repository'], ['reviews', 'Reviews'], ['scope', 'Approved scope']]) {
    if (r.facts[k]) facts.append(h('dt', {}, label), h('dd', {}, r.facts[k]));
  }
  out.push(facts);
  for (const n of r.notes || []) out.push(h('div', { class: 'alert alert-note' }, sentence(n)));

  out.push(h('h2', {}, `New capabilities in ${r.to}`), capabilityList(added, d, 'This update adds no new capabilities.'));
  const old = r.capabilities.filter((c) => !c.new);
  if (old.length) {
    out.push(h('details', { class: 'more' }, h('summary', {}, `Capabilities the current version already had (${old.length})`), capabilityList(old, d, '')));
  }
  out.push(h('p', { class: 'meta' }, 'Saved: ', h('span', { class: 'mono' }, r.decision_file)));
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
    const t = run ? await api('/api/testbed/run', { gitea: $('#testbed-gitea').checked }) : await api('/api/testbed');
    renderTestbed(t);
  } catch (err) {
    showError($('#testbed-error'), err.message);
  } finally {
    btn.disabled = false;
  }
}

function renderTestbed(t) {
  if (!t.ran) {
    $('#testbed-meta').textContent = 'Not run yet on this computer.';
    $('#testbed-list').replaceChildren(h('p', { class: 'empty' }, 'Select "Run TRACE and JUDGE again" to decide the seven test bed updates.'));
    return;
  }
  const good = t.rows.filter((r) => r.ok).length;
  $('#testbed-meta').textContent = `Last run ${fmtDate(t.at)}. ${good} of ${t.rows.length} as expected. Evidence: ${t.evidence}.`;
  $('#testbed-list').replaceChildren(...t.rows.map((r) => {
    const w = weakest(r);
    const exp = r.expected;
    return h('details', { class: 'scenario' },
      h('summary', {},
        h('span', { class: 'scenario-name' }, r.package, h('small', {}, `${r.from} to ${r.to}`)),
        h('span', {}, h('span', { class: `tag ${r.verdict === 'allow' ? 'allow' : 'hold'}` }, r.verdict === 'allow' ? 'Allowed' : 'Held')),
        w ? ladder(w.have, w.need) : h('span', { class: 'meta' }, 'No new capabilities'),
        h('span', { class: 'scenario-expect' }, exp ? `${r.ok ? 'As expected' : 'Not as expected'}: ${exp.why}` : 'No expectation recorded')),
      h('div', { class: 'scenario-body' },
        r.verdict === 'hold' ? h('p', { class: 'meta' }, `Kept at ${r.pin} until ${fmtDate(r.hold_until)}.`) : null,
        capabilityList(r.capabilities, r.decision, 'No new capabilities.')));
  }));
}

$('#testbed-run').addEventListener('click', () => loadTestbed(true));

// ---- Activity ----
const SECURITY = new Set(['runtime.deny', 'runtime.report', 'broker.ticket.denied', 'broker.publish.denied', 'broker.publish', 'tripwire.fired', 'machine.isolated', 'judge.decision']);
const who = (e) => e.culprit || (e.principals || e.packages || []).join(', ');
function describe(e) {
  const on = e.machine ? ` on ${e.machine}` : '';
  switch (e.type) {
    case 'runtime.deny': return ['gate', 'Runtime gate', `Blocked: ${who(e)} tried to ${(KIND[e.kind] || e.kind).toLowerCase()} (${e.target})${on}`, e.need === 99 ? e.why : `needs W${e.need}, has W${e.have}: ${e.why}`];
    case 'runtime.report': return ['gate', 'Runtime gate', `Recorded, report-only mode: ${who(e)} ${(KIND[e.kind] || e.kind).toLowerCase()} (${e.target})${on}`, e.why];
    case 'broker.ticket.denied': return ['broker', 'Credential broker', `Refused the ${e.credential} credential to ${who(e)}${on}`, e.reason];
    case 'broker.ticket.issued': return ['broker', 'Credential broker', `One-time ${e.credential} ticket for ${who(e)} to ${e.operation} ${e.destination}${on}`, null];
    case 'broker.forward': return ['broker', 'Credential broker', `Used a ticket: ${e.method} ${e.path} (${e.status})`, null];
    case 'broker.publish': return ['broker', 'Credential broker', `Published ${e.package}@${e.version} with an organisation-signed grant`, e.approvers ? `approved by ${e.approvers.join(', ')}` : null];
    case 'broker.publish.denied': return ['broker', 'Credential broker', `Refused to publish ${e.package}@${e.version}`, e.reason];
    case 'tripwire.fired': return ['tripwire', 'Tripwire', `A decoy ${e.decoy_kind} token from ${e.machine} was used at the ${e.where} (${e.method} ${e.path})`, 'the token was stolen'];
    case 'machine.isolated': return ['tripwire', 'Tripwire', `${e.machine} isolated: its credentials no longer work`, e.reason];
    case 'judge.decision': return ['judge', 'JUDGE', `${e.package}@${e.version}: ${e.verdict === 'allow' ? 'allowed' : 'held'}`, e.verdict === 'allow' ? null : `${e.deny} capabilit${e.deny === 1 ? 'y' : 'ies'} short of evidence${e.pin ? `, pinned to ${e.pin}` : ''}`];
    case 'machine.enrolled': return ['broker', 'Credential broker', `${e.machine} enrolled; decoys planted (${(e.decoys || []).join(', ')})`, null];
    case 'runtime.start': return ['gate', 'Runtime gate', `Gate started in ${e.mode} mode for ${e.script}${on}`, null];
    case 'run.loaded': return ['gate', 'Runtime gate', `Loaded ${e.package}@${e.version}${on}`, null];
    default: return ['judge', e.source || 'WARRANT', e.type.replace(/\./g, ' '), null];
  }
}

async function loadActivity() {
  try {
    const a = await api('/api/activity?limit=600');
    const status = a.ok
      ? h('div', { class: 'ledger' }, h('strong', {}, `Ledger intact: ${a.count} entries`), h('span', {}, a.head ? `Hash chain verified; latest hash ${a.head.slice(0, 16)}` : 'No entries yet'))
      : h('div', { class: 'ledger broken', role: 'alert' }, h('strong', {}, 'Ledger chain broken'), h('span', {}, a.error));
    $('#ledger-status').replaceChildren(status);
    const all = document.querySelector('input[name="activity-filter"]:checked').value === 'all';
    const events = a.entries.filter((e) => all || SECURITY.has(e.type)).slice(0, 250);
    $('#activity-list').replaceChildren(...(events.length ? events.map((e) => {
      const [cls, src, text, detail] = describe(e);
      return h('li', { class: 'event' },
        h('time', { datetime: e.at, title: fmtDate(e.at) }, new Date(e.at).toLocaleTimeString('en-GB')),
        h('span', { class: `src ${cls}` }, src),
        h('p', { class: 'event-text' }, text, detail ? h('small', {}, sentence(detail)) : null));
    }) : [h('li', { class: 'empty' }, 'No events yet. Run the demo to fill the ledger.')]));
  } catch (err) {
    $('#ledger-status').replaceChildren(h('div', { class: 'alert alert-error', role: 'alert' }, err.message));
  }
}
$('#activity-refresh').addEventListener('click', loadActivity);
for (const r of document.querySelectorAll('input[name="activity-filter"]')) r.addEventListener('change', loadActivity);

// ---- views ----
const VIEWS = ['check', 'testbed', 'activity', 'levels'];
function route() {
  const v = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'check';
  for (const name of VIEWS) $(`#view-${name}`).hidden = name !== v;
  for (const a of document.querySelectorAll('.nav a')) {
    if (a.dataset.view === v) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  document.title = `${{ check: 'Check an update', testbed: 'Test bed scenarios', activity: 'Activity', levels: 'How levels work' }[v]}: WARRANT`;
  if (v === 'testbed') loadTestbed(false);
  if (v === 'activity') loadActivity();
}
window.addEventListener('hashchange', () => { route(); $('#main').focus(); });
route();
