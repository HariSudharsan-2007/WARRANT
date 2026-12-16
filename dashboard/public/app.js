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
  'net.connect': 'Connects to the internet',
  'proc.spawn': 'Starts another program',
  'fs.read.secret': 'Reads passwords or keys',
  'config.write': 'Changes the settings of coding tools',
  'install.hook': 'Runs a script when installed',
  'code.load': 'Loads extra code while running',
};
const LEVEL = ['not in the project\'s history', 'saved, but outside the main code', 'in the main code, but nobody else checked it', 'checked by a second person', 'checked, and the reviewer saw exactly what it does'];
const NEED = ['', 'be saved in the project\'s history', 'be in the main code', 'be checked by a second person', 'be checked by a second person who saw exactly what it does'];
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
  'secret not allowlisted': 'your company has not approved this package to read passwords or keys',
  'config write not allowlisted': 'your company has not approved this package to change coding tool settings',
  'new host': 'it connects somewhere new',
  'new command': 'it starts a new program',
  'new code source': 'it loads code from a new place',
  'install hook': 'it runs a new script when installed',
  'secret access': 'it reads passwords or keys for the first time',
  'unrecognised capability': 'it does something WARRANT does not recognise',
  'change within approved scope lacks default-branch evidence': 'the code is not in the main project',
};
const plain = (why) => WHY[why] || why;
function outcomeText(o) {
  if (o.state === 'block') return `Blocked: ${plain(o.why)}`;
  if (o.state === 'hold') return `Held: it needs to ${NEED[o.need] || `reach W${o.need}`}. Proof found: ${LEVEL[o.have]} (W${o.have}).`;
  return o.need !== undefined ? `Allowed: ${LEVEL[o.have]} (W${o.have}), which is enough` : 'Allowed';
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
    ['The code', `${cap.file}, line ${l.line || cap.line}`, true],
    ['Saved in the project\'s history', l.commit ? `commit ${String(l.commit).slice(0, 10)}${l.author ? ` by ${l.author}` : ''}` : 'no saved version has this code', true],
    ['In the main code', l.commit ? (l.on_main ? 'yes' : 'no, the main project never includes it') : '', false],
    ['Checked by a second person', l.pr ? (appr.length ? `review #${l.pr}, approved by ${appr.join(', ')}` : `review #${l.pr}, nobody else approved it`) : (l.on_main ? 'no, it was pushed straight in' : ''), false],
    ['Reviewer saw what it does', l.names_target ? 'named in the review or changelog' : (appr.length ? 'not mentioned' : ''), false],
  ];
  const need = o.need;
  const list = h('ol', { class: `chain${need !== undefined && need !== 99 ? ' has-need' : ''}`, 'aria-label': `Proof reaches W${have}${need === 99 ? '; not allowed at any level' : need !== undefined ? `; needs W${need}` : ''}` });
  steps.forEach(([label, sub, mono], i) => {
    // node i is reached when the level is at least i (node 0, the published line, always is)
    const reached = i <= have;
    const state = reached ? 'reached' : i === have + 1 ? `broken${o.state === 'hold' ? ' held' : ''}` : 'missing';
    list.append(h('li', { class: state },
      need === i && need !== 99 ? h('span', { class: 'need-flag' }, `Needed: W${need}`) : null,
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
        cap.target === 'dynamic' ? h('p', { class: 'cap-target dynamic' }, 'Where to: worked out while running, so it is hidden') : h('p', { class: 'cap-target' }, cap.target),
        cap.new ? null : h('p', { class: 'cap-where' }, 'The current version already does this')),
      h('p', { class: `cap-outcome ${o.state}` }, outcomeText(o))),
    chain(cap, o),
    o.need === 99 ? h('p', { class: 'chain-note' }, 'No amount of review allows this. Your company has to add this package to its approved list first.') : null);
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
  $('#check-flow').replaceChildren();
  try {
    if (STATIC) renderCheck(await api('/api/check', body));
    else {
      // live: each step lights up when the checker really starts and finishes it
      const f = flow(`Checking ${body.package} ${body.from} to ${body.to} on this computer`);
      $('#check-flow').replaceChildren(f.el);
      f.el.scrollIntoView({ block: 'nearest' });
      let r;
      try {
        r = await liveCheck(body, (st) => f.set(st.id, st.state === 'start' ? 'active' : 'done', st.text, st.ms));
      } catch (err) {
        const at = f.active();
        if (at) f.set(at, 'fail', 'Stopped here');
        f.stop();
        throw err;
      }
      f.stop();
      f.set('decision', r.decision.verdict === 'allow' ? 'done allow' : 'done hold', decisionText(r));
      const total = (r.stages || []).reduce((n, x) => n + x.ms, 0);
      f.head.textContent = `How this check ran: ${(total / 1000).toFixed(1)} seconds on this computer`;
      renderCheck(r, true);
    }
  } catch (err) {
    showError($('#check-error'), err.message);
  } finally {
    button.disabled = false;
  }
});

// ---- the flow of a check: download, history, TRACE, JUDGE, decision ----
const FLOW = [
  ['fetch', 'Download', 'Gets both versions of the package'],
  ['history', 'Project history', 'Finds its saved versions and reviews'],
  ['trace', 'TRACE', 'Finds what is new, and the proof behind each line'],
  ['judge', 'JUDGE', 'Compares the proof with the rules'],
  ['decision', 'Decision', 'Allowed, or held'],
];
function flow(title) {
  const items = {};
  const list = h('ol', { class: 'flow' });
  for (const [id, name, what] of FLOW) {
    const text = h('span', { class: 'flow-text' }, what), time = h('span', { class: 'flow-time' });
    const li = h('li', { class: 'pending' }, h('span', { class: 'flow-node', 'aria-hidden': 'true' }), h('span', { class: 'flow-name' }, name), text, time);
    items[id] = { li, text, time };
    list.append(li);
  }
  const head = h('p', { class: 'flow-title' }, title);
  const el = h('section', { class: 'flow-box', 'aria-label': 'How this check ran' }, head, list);
  let timer = null;
  return {
    el, head,
    set(id, state, text, ms) {
      const it = items[id];
      if (!it) return;
      it.li.className = state;
      if (text) it.text.textContent = text;
      clearInterval(timer);
      if (state === 'active') {
        const t0 = performance.now();
        it.time.textContent = '0.0 s';
        timer = setInterval(() => { it.time.textContent = `${((performance.now() - t0) / 1000).toFixed(1)} s`; }, 100);
      } else it.time.textContent = ms !== undefined ? `${(ms / 1000).toFixed(1)} s` : '';
    },
    active() { return Object.keys(items).find((k) => items[k].li.className === 'active'); },
    stop() { clearInterval(timer); },
  };
}
function decisionText(r) {
  return r.decision.verdict === 'allow' ? 'Allowed: it can be installed' : `Held: projects stay on ${r.decision.pin || r.from}`;
}
// what each stage found, for a recorded result; test bed rows were decided by the pipeline, which keeps no timings
function recordedStages(r) {
  if (r.stages && r.stages.length) return r.stages;
  const added = r.capabilities.filter((c) => c.new), lines = added.flatMap((c) => c.lines || []);
  const commits = new Set(lines.map((l) => l.commit).filter(Boolean)).size, prs = new Set(lines.map((l) => l.pr).filter(Boolean)).size;
  const d = r.decision, blocked = d.deny.filter((x) => x.need === 99).length, held = d.deny.length - blocked;
  const parts = [held && `${held} held`, blocked && `${blocked} blocked`, d.allow.length && `${d.allow.length} allowed`].filter(Boolean);
  return [
    { id: 'fetch', text: 'Read both versions of the package' },
    { id: 'history', text: "Read the project's history made for this test" },
    { id: 'trace', text: added.length ? `Found ${plural(added.length, 'new ability', 'new abilities')}; followed ${plural(lines.length, 'line', 'lines')} back to ${plural(commits, 'commit', 'commits')} and ${plural(prs, 'review', 'reviews')}` : 'Nothing new' },
    { id: 'judge', text: `${parts.length ? parts.join(', ') : 'Nothing to judge'}, so the update is ${d.verdict === 'allow' ? 'allowed' : 'held'}` },
  ];
}
async function liveCheck(body, onStage) {
  const r = await fetch('/api/check/live', { method: 'POST', headers: { 'content-type': 'application/json', 'x-warrant': '1' }, body: JSON.stringify(body) });
  if (!String(r.headers.get('content-type') || '').includes('ndjson')) {
    let data = null;
    try { data = await r.json(); } catch { /* not JSON */ }
    const msg = data && data.error ? data.error : `The server answered ${r.status}.`;
    throw new Error(r.status === 409 ? `Another job is still running (${msg.replace(/^busy: /, '')}). Try again when it finishes.` : msg);
  }
  const reader = r.body.getReader(), dec = new TextDecoder();
  let buf = '', final = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let n;
    while ((n = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, n).trim();
      buf = buf.slice(n + 1);
      if (!line) continue;
      const o = JSON.parse(line);
      if (o.stage) onStage(o.stage); else final = o;
    }
  }
  if (!final) throw new Error('The check stopped without a result.');
  if (final.status !== 200) throw new Error((final.body && final.body.error) || 'The check failed.');
  return final.body;
}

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

function renderCheck(r, liveFlowShown) {
  if (!liveFlowShown) {
    const f = flow(STATIC ? 'How this check ran (recorded by GitHub Actions)' : 'How this check ran');
    for (const st of recordedStages(r)) f.set(st.id, 'done', st.text, st.ms);
    f.set('decision', r.decision.verdict === 'allow' ? 'done allow' : 'done hold', decisionText(r));
    $('#check-flow').replaceChildren(f.el);
  }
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
      ? (added.length ? 'Everything new in this update has the proof it needs, so it can be installed.' : 'This update does nothing new that needs checking. It can be installed.')
      : `Not installed. Projects stay on ${d.pin || 'the current version'} until ${fmtDate(d.hold_until)}, and the package's authors are warned in case someone stole one of their accounts.`),
    h('div', { class: 'verdict-pkg' }, h('strong', {}, `${r.package} ${r.to}`), h('span', {}, r.from && r.from !== 'none' ? `update from ${r.from}` : 'new package')),
    added.length ? h('div', { class: 'counts' },
      n('block') ? h('span', { class: 'tag block' }, `${n('block')} blocked`) : null,
      n('hold') ? h('span', { class: 'tag hold' }, `${n('hold')} held`) : null,
      n('allow') ? h('span', { class: 'tag allow' }, `${n('allow')} allowed`) : null) : null));

  const facts = h('dl', { class: 'facts' });
  for (const [k, label] of [['package', 'Package downloaded from'], ['source', 'Project history read from'], ['reviews', 'Reviews read from'], ['scope', 'Already approved list']]) {
    if (r.facts && r.facts[k]) facts.append(h('dt', {}, label), h('dd', {}, r.facts[k]));
  }
  for (const note of r.notes || []) facts.append(h('dt', {}, 'Note'), h('dd', {}, sentence(note)));
  if (r.recorded_at) out.push(h('p', { class: 'meta' }, `Recorded ${fmtDate(r.recorded_at)} by GitHub Actions.`));

  out.push(h('h2', {}, added.length ? `What ${r.to} can do that ${r.from && r.from !== 'none' ? r.from : 'nothing before it'} could not` : `Nothing new in ${r.to}`));
  if (added.length) out.push(h('p', { class: 'section-lede' }, 'For each new ability, WARRANT follows the code back step by step: was it saved, did it reach the main code, did a second person check it? A cross marks where the proof runs out.'));
  out.push(capabilityList(added, d, 'This update does nothing new.'));
  const old = r.capabilities.filter((c) => !c.new);
  if (old.length) out.push(h('details', { class: 'more' }, h('summary', {}, `Things the current version already did (${old.length})`), capabilityList(old, d, '')));
  if (r.decision_file && !STATIC) facts.append(h('dt', {}, 'Decision saved to'), h('dd', { class: 'mono' }, r.decision_file));
  if (facts.children.length) out.push(h('details', { class: 'more' }, h('summary', {}, 'Technical details'), facts));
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
    if (run) { btn.disabled = true; $('#testbed-meta').textContent = 'Checking all seven updates. This takes 10 to 30 seconds.'; }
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
    $('#testbed-list').replaceChildren(h('p', { class: 'empty' }, 'Select "Check all seven again" to check the seven test updates.'));
    return;
  }
  const good = t.rows.filter((r) => r.ok).length, allowed = t.rows.filter((r) => r.verdict === 'allow').length;
  $('#testbed-summary').replaceChildren(
    h('div', {}, h('strong', {}, String(t.rows.length)), 'updates checked'),
    h('div', { class: 's-allow' }, h('strong', {}, String(allowed)), 'allowed'),
    h('div', { class: 's-hold' }, h('strong', {}, String(t.rows.length - allowed)), 'held'),
    h('div', {}, h('strong', {}, `${good} of ${t.rows.length}`), 'right answers'));
  $('#testbed-meta').textContent = `${STATIC ? 'Recorded' : 'Last checked'} ${fmtDate(t.at)}.`;
  $('#testbed-list').replaceChildren(...t.rows.map((r) => {
    const w = weakest(r);
    const exp = r.expected;
    return h('details', { class: 'scenario' },
      h('summary', {},
        h('span', { class: 'scenario-name' }, (TITLES[r.package] || [r.package])[0], h('small', {}, `${r.package}, ${r.from} to ${r.to}`)),
        h('span', {}, h('span', { class: `tag ${r.verdict === 'allow' ? 'allow' : 'hold'}` }, r.verdict === 'allow' ? 'Allowed' : 'Held')),
        w ? ladder(w.have, w.need) : h('span', { class: 'meta' }, 'Nothing new'),
        h('span', { class: 'scenario-expect' }, exp ? [h('b', { class: r.ok ? '' : 'miss' }, r.ok ? 'Right answer' : 'Wrong answer'), `: ${(TITLES[r.package] || [])[1] || exp.why}`] : 'No right answer recorded')),
      h('div', { class: 'scenario-body' },
        r.verdict === 'hold' ? h('p', { class: 'meta' }, `Not installed: projects stay on ${r.pin} until ${fmtDate(r.hold_until)}.`) : null,
        capabilityList(r.capabilities, r.decision, 'Nothing new.')));
  }));
}
$('#testbed-run').addEventListener('click', () => loadTestbed(true));

// ---- Activity ----
const SECURITY = new Set(['runtime.deny', 'runtime.report', 'broker.ticket.denied', 'broker.publish.denied', 'broker.publish', 'tripwire.fired', 'machine.isolated', 'judge.decision']);
const who = (e) => e.culprit || (e.principals || e.packages || []).join(', ');
const VERB = { 'net.connect': 'connect to the internet', 'proc.spawn': 'start another program', 'fs.read.secret': 'read a password or key', 'config.write': 'change coding tool settings', 'install.hook': 'run a script when installed', 'code.load': 'load extra code while running' };
const does = (e) => (KIND[e.kind] || e.kind || 'act').toLowerCase();
function describe(e) {
  const on = e.machine ? ` on ${e.machine}` : '';
  switch (e.type) {
    case 'runtime.deny': return ['gate', 'Guard', `Blocked: ${who(e)} tried to ${VERB[e.kind] || e.kind} (${e.target})${on}`, e.need === 99 ? plain(e.why) : `needed W${e.need}, had W${e.have}: ${plain(e.why)}`];
    case 'runtime.report': return ['gate', 'Guard', `Allowed but noted (watch-only mode): ${who(e)} ${does(e)} (${e.target})${on}`, 'this package is not allowed to do this; in blocking mode it would be stopped'];
    case 'broker.ticket.denied': return ['broker', 'Key safe', `Refused ${e.credential ? `the ${e.credential} key` : 'a key'} to ${who(e)}${on}`, e.reason];
    case 'broker.ticket.issued': return ['broker', 'Key safe', `Gave ${who(e)} a single-use ${e.credential} key to ${e.operation} ${e.destination}${on}`, null];
    case 'broker.forward': return ['broker', 'Key safe', `Single-use key used: ${e.method} ${e.path} (${e.status})`, null];
    case 'broker.publish': return ['broker', 'Key safe', `Published ${e.package}@${e.version} with the team's signed approval`, e.approvers ? `approved by ${e.approvers.join(', ')}` : null];
    case 'broker.publish.denied': return ['broker', 'Key safe', `Refused to publish ${e.package}@${e.version}`, e.reason];
    case 'tripwire.fired': return ['tripwire', 'Alarm', `Alarm: a fake ${e.decoy_kind} key planted on ${e.machine} was used at the ${e.where} (${e.method} ${e.path})`, 'someone stole it'];
    case 'machine.isolated': return ['tripwire', 'Alarm', `${e.machine} cut off: its keys no longer work`, e.reason];
    case 'judge.decision': return ['judge', 'Update check', `${e.package}@${e.version}: ${e.verdict === 'allow' ? 'allowed' : 'held'}`, e.verdict === 'allow' ? null : `${plural(e.deny, 'new ability', 'new abilities')} without enough proof${e.pin ? `, projects stay on ${e.pin}` : ''}`];
    case 'machine.enrolled': return ['broker', 'Bait keys', `${e.machine} set up; fake bait keys planted (${(e.decoys || []).join(', ')})`, null];
    case 'runtime.start': return ['gate', 'Guard', `Guard started in ${e.mode} mode for ${e.script}${on}`, null];
    case 'run.loaded': return ['gate', 'Guard', `Loaded ${e.package}@${e.version}${on}`, null];
    default: return ['judge', e.source || 'WARRANT', sentence(String(e.type).replace(/\./g, ' ')), null];
  }
}
let activityFilter = 'security';
async function loadActivity() {
  try {
    const a = await api('/api/activity?limit=600');
    $('#ledger-status').replaceChildren(a.ok
      ? h('div', { class: 'ledger' }, icon('chain'), h('div', {}, h('strong', {}, `Log untouched: ${a.count} entries`), h('span', {}, a.head ? ' Every entry checked against the one before it. Latest fingerprint ' : ' No entries yet'), a.head ? h('span', { class: 'mono' }, a.head.slice(0, 16)) : null))
      : h('div', { class: 'ledger broken', role: 'alert' }, icon('cross'), h('div', {}, h('strong', {}, 'Log has been tampered with'), h('span', {}, ` ${a.error}`))));
    const security = a.entries.filter((e) => SECURITY.has(e.type));
    const filters = $('#activity-filters');
    filters.replaceChildren(filters.querySelector('legend'));
    for (const [value, label, count] of [['security', 'Important events', security.length], ['all', 'Everything', a.entries.length]]) {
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
    }) : [h('li', { class: 'empty' }, 'Nothing yet. Run the demo to fill the log.')]));
  } catch (err) {
    $('#ledger-status').replaceChildren(h('div', { class: 'alert alert-error', role: 'alert' }, err.message));
  }
}

// ---- Home: a warrant, a register and a seal, all drawn from the latest run ----
const TITLES = {
  '@w3/stats-client': ['Honest change, properly reviewed', 'Sends usage stats to a new server. A second person reviewed and approved it.'],
  '@w2/stats-client': ['Same change, nobody reviewed it', 'The exact same code, pushed straight in by the author\'s account alone.'],
  '@wt/keyv': ['Install script steals keys', 'When installed, it reads saved npm keys and changes the settings of coding tools and AI assistants.'],
  '@wt/router-core': ['Hidden code', 'The published package contains code that is not in the project\'s history at all.'],
  '@wt/color-utils': ['Self-spreading worm', 'When installed, it collects every key it can find and uses them to infect other packages.'],
  '@wt/rh-utils': ['Released from a side branch', 'Published from code that never made it into the main project.'],
  '@wt/indexed-btree': ['Delayed phone-home', 'Waits on a timer, then contacts a new server. Nobody reviewed it.'],
};
const SEVERITY = { 'install.hook': 0, 'fs.read.secret': 1, 'config.write': 2, 'proc.spawn': 3, 'code.load': 4, 'net.connect': 5 };
const bySeverity = (a, b) => SEVERITY[a.kind] - SEVERITY[b.kind];
function openCheck(row) {
  fields.package.value = row.package; fields.from.value = row.from; fields.to.value = row.to;
  $('#f-approve-old').checked = false; $('#f-registry').value = 'auto';
  location.hash = '#check';
  form.requestSubmit();
}

// fine-line security-paper patterns, drawn as SVG
const NS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs) { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; }
function guillocheBand(width, height, lines = 9) {
  const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none', 'aria-hidden': 'true', class: 'guilloche' });
  for (let k = 0; k < lines; k++) {
    let d = '';
    for (let x = 0; x <= width; x += 4) {
      const y = height / 2 + Math.sin(x / 17 + k * 0.7) * height * 0.32 + Math.sin(x / 41 - k) * height * 0.12;
      d += `${x ? 'L' : 'M'}${x} ${y.toFixed(1)}`;
    }
    svg.append(svgEl('path', { d, fill: 'none', 'stroke-width': '0.7' }));
  }
  return svg;
}
function rosette(size, inner) {
  const c = size / 2, svg = svgEl('svg', { viewBox: `0 0 ${size} ${size}`, 'aria-hidden': 'true', class: 'rosette' });
  for (let k = 0; k < 18; k++) {
    let d = '';
    for (let i = 0; i <= 360; i++) {
      const t = (i / 360) * Math.PI * 2;
      const r = c * 0.56 + c * 0.16 * Math.sin(12 * t + (k * Math.PI) / 9) + c * 0.05 * Math.sin(5 * t - k);
      d += `${i ? 'L' : 'M'}${(c + r * Math.cos(t)).toFixed(1)} ${(c + r * Math.sin(t)).toFixed(1)}`;
    }
    svg.append(svgEl('path', { d: d + 'Z', fill: 'none', 'stroke-width': '0.6' }));
  }
  svg.append(svgEl('circle', { cx: c, cy: c, r: c * 0.97, fill: 'none', 'stroke-width': '1.2' }));
  svg.append(svgEl('circle', { cx: c, cy: c, r: c * 0.92, fill: 'none', 'stroke-width': '0.6', 'stroke-dasharray': '1 3' }));
  svg.append(svgEl('circle', { cx: c, cy: c, r: c * 0.4, class: 'rosette-core' }));
  const ring = svgEl('path', { id: 'seal-ring', d: `M ${c - c * 0.84} ${c} a ${c * 0.84} ${c * 0.84} 0 1 1 ${c * 1.68} 0 a ${c * 0.84} ${c * 0.84} 0 1 1 ${-c * 1.68} 0`, fill: 'none', stroke: 'none' });
  svg.append(ring);
  const text = svgEl('text', { class: 'rosette-ring' });
  const tp = svgEl('textPath', { href: '#seal-ring', startOffset: '0' });
  tp.textContent = inner.ring;
  text.append(tp); svg.append(text);
  const big = svgEl('text', { x: c, y: c + size * 0.045, 'text-anchor': 'middle', class: 'rosette-big' }); big.textContent = inner.big; svg.append(big);
  const small = svgEl('text', { x: c, y: c + size * 0.12, 'text-anchor': 'middle', class: 'rosette-small' }); small.textContent = inner.small; svg.append(small);
  return svg;
}

function certificate(row) {
  const cap = [...row.capabilities].sort(bySeverity)[0];
  if (!cap) return null;
  const o = judged(row.decision, cap);
  const l = weakestLine(cap) || {};
  const appr = independent(l).map((a) => a.login);
  const field = (label, value, w) => h('div', { class: `cert-line${value ? '' : ' blank'}` },
    h('dt', {}, label, h('span', { class: 'cert-w' }, w)),
    h('dd', {}, value || 'no proof'));
  const held = row.verdict !== 'allow';
  const doc = h('article', { class: `cert ${held ? 'held' : 'issued'}`, 'aria-label': `Warrant for ${row.package} ${row.to}: ${held ? 'refused, update held' : 'issued'}` },
    h('div', { class: 'cert-head' },
      h('span', {}, 'Warrant to install'),
      h('span', { class: 'cert-serial' }, `No. ${String(l.commit || 'unrecorded').slice(0, 8)}-${row.to}`)),
    h('p', { class: 'cert-title' }, `${row.package} ${row.to}`),
    h('p', { class: 'cert-sub' }, `Update from ${row.from}. New: ${(KIND[cap.kind] || cap.kind).toLowerCase()}, `, h('code', {}, cap.target === 'dynamic' ? 'computed at run time' : cap.target), '.'),
    h('dl', { class: 'cert-lines' },
      field('The code', `${cap.file}, line ${l.line || cap.line}`, ''),
      field('Saved in history', l.commit ? `${String(l.commit).slice(0, 10)} by ${l.author}` : null, 'W1'),
      field('In the main code', l.commit && l.on_main ? 'yes' : null, 'W2'),
      field('Checked by a second person', appr.length ? `review #${l.pr}, approved by ${appr.join(', ')}` : null, 'W3'),
      field('Reviewer saw what it does', l.names_target ? 'named in the review or changelog' : null, 'W4')),
    h('p', { class: 'cert-foot' }, o.need === 99 ? 'Not allowed without company approval.' : `Needs W${o.need ?? cap.level}. Found W${cap.level}: ${LEVEL[cap.level]}.`),
    h('div', { class: 'stamp', 'aria-hidden': 'true' },
      h('span', { class: 'stamp-word' }, held ? 'Held' : 'Allowed'),
      h('span', { class: 'stamp-sub' }, held ? `stays on ${row.pin} until ${new Date(row.hold_until).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : 'proof complete')));
  doc.prepend(guillocheBand(600, 26, 7));
  doc.append(guillocheBand(600, 26, 7));
  return doc;
}

function miniChain(have, need) {
  const ol = h('ol', { class: 'mini', 'aria-label': `Evidence W${have}${need === 99 ? ', not allowed at any level' : need !== undefined ? ` of W${need} needed` : ''}` });
  for (let i = 0; i <= 4; i++) ol.append(h('li', { class: [i <= have ? 'on' : '', need === i ? 'need' : ''].filter(Boolean).join(' '), 'aria-hidden': 'true' }));
  return ol;
}

async function loadHome() {
  try {
    const [t, a, s] = await Promise.all([api('/api/testbed'), api('/api/activity?limit=1').catch(() => null), STATIC ? site() : Promise.resolve(null)]);
    if (!t.ran) { $('#home-cert').replaceChildren(h('p', { class: 'empty' }, 'Check the test attacks once (Test attacks, then "Check all seven again") to fill this page.')); return; }
    const order = ['@wt/keyv', '@wt/color-utils', '@wt/router-core', '@wt/rh-utils', '@wt/indexed-btree', '@w2/stats-client', '@w3/stats-client'];
    const rows = [...t.rows].sort((x, y) => ((order.indexOf(x.package) + 1 || 9) - (order.indexOf(y.package) + 1 || 9)));
    const keyv = rows.find((r) => r.package === '@wt/keyv') || rows[0];
    $('#home-cert').replaceChildren(certificate(keyv) || '');

    $('#home-register').replaceChildren(...rows.map((r, i) => {
      const w = weakest(r);
      const states = r.capabilities.map((c) => judged(r.decision, c).state);
      const tone = r.verdict === 'allow' ? 'issued' : states.includes('block') ? 'blocked' : 'held';
      const [title, text] = TITLES[r.package] || [r.package, r.expected ? r.expected.why : ''];
      const b = h('button', { type: 'button', class: 'reg-row', 'aria-label': `${title}, ${r.package} ${r.to}: ${r.verdict === 'allow' ? 'allowed' : 'held'}. Open the check.` },
        h('span', { class: 'reg-no' }, String(i + 1).padStart(2, '0')),
        h('span', { class: 'reg-what' }, h('strong', {}, title), h('span', {}, text)),
        h('span', { class: 'reg-pkg' }, r.package, h('small', {}, `${r.from} to ${r.to}`)),
        w ? h('span', { class: 'reg-ev' }, miniChain(w.have, w.need), h('small', {}, w.need === 99 ? `proof W${w.have}, never allowed` : `proof W${w.have}, needs W${w.need ?? w.have}`)) : h('span', {}),
        h('span', { class: `reg-stamp ${tone}` }, tone === 'issued' ? 'Allowed' : tone === 'blocked' ? 'Blocked' : 'Held'));
      b.addEventListener('click', () => openCheck(r));
      return h('li', {}, b);
    }));
    $('#register-meta').textContent = `Seven test updates: six copy real npm attacks, and one is an honest, reviewed change. ${STATIC ? 'Recorded' : 'Checked'} ${fmtDate(t.at)}. Click one to see the full check.`;

    const attacks = t.rows.filter((r) => r.expected && r.expected.verdict === 'hold'), held = attacks.filter((r) => r.verdict === 'hold');
    const clean = t.rows.filter((r) => r.expected && r.expected.verdict === 'allow'), allowed = clean.filter((r) => r.verdict === 'allow');
    $('#home-seal').replaceChildren(rosette(320, { big: `${held.length}/${attacks.length}`, small: 'attacks stopped', ring: `stopped before install, ${STATIC ? 'recorded' : 'checked'} ${new Date(t.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}, proof from project history and code review, ` }));
    $('#home-seal-text').textContent = `All ${attacks.length} attacks were stopped before they could install. The ${clean.length === 1 ? 'honest change, reviewed by a second person, was' : `${clean.length} honest, reviewed changes were`} ${allowed.length === clean.length ? 'allowed' : 'not all allowed'}, so good updates still get through.`;
    const npm = s ? s.checks.filter((c) => !c.package.startsWith('@w')) : [];
    const good = t.rows.filter((r) => r.ok).length;
    const facts = [['Test attacks', `${good} of ${t.rows.length} right answers`]];
    if (npm.length) facts.push(['Real npm updates', `${npm.length} traced to their real GitHub history (${npm.map((c) => c.package).join(', ')})`]);
    if (a) facts.push(['Activity log', a.ok ? `${a.count} entries, none changed` : `${a.count} entries, tampered with`]);
    facts.push([STATIC ? 'Recorded by' : 'Run on', STATIC ? `GitHub Actions, ${fmtDate(t.at)}` : `this computer, ${fmtDate(t.at)}`]);
    $('#home-figures').replaceChildren(...facts.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
  } catch (err) {
    $('#home-cert').replaceChildren(h('p', { class: 'empty' }, err.message));
  }
}
document.querySelector('.microprint').textContent = 'WARRANT no warrant no install '.repeat(60);
for (const a of document.querySelectorAll('[data-open]')) {
  a.addEventListener('click', async (e) => {
    e.preventDefault();
    const t = await api('/api/testbed').catch(() => null);
    const row = t && t.ran && t.rows.find((r) => r.package === a.dataset.open);
    if (row) openCheck(row); else location.hash = '#check';
  });
}

// ---- Live map: each part of WARRANT lights up when it really acts ----
const NW = 160, NH = 76, COL = [20, 215, 410, 605, 800];
const MAP_NODES = {
  update: [COL[0], 52, 'An update arrives', 'A new version on npm'],
  fetch: [COL[1], 52, 'Download', 'Gets both versions'],
  trace: [COL[2], 52, 'TRACE', 'Finds what is new'],
  judge: [COL[3], 52, 'JUDGE', 'Weighs the proof'],
  decision: [COL[4], 52, 'Decision', 'Allowed or held'],
  history: [COL[2], 158, 'Project history', 'Commits and reviews'],
  rules: [COL[3], 158, 'Rules', 'Rego policy, W0 to W4'],
  code: [COL[0], 300, 'Package code', 'Runs inside Node.js'],
  guard: [COL[1], 300, 'Guard', 'Checks every action'],
  stopped: [COL[2], 300, 'Stopped', 'Refused actions'],
  keysafe: [COL[1], 406, 'Key safe', 'Hands out one-use keys'],
  bait: [COL[0], 540, 'Bait keys', 'Fake keys for malware'],
  alarm: [COL[1], 540, 'Alarm', 'A bait key was used'],
  cutoff: [COL[2], 540, 'Machine cut off', 'Its keys stop working'],
  log: [COL[4], 300, 'Activity log', 'Each entry locked'],
};
const LOG_H = 316;
const MAP_EDGES = [
  ['update', 'fetch'], ['fetch', 'trace'], ['history', 'trace'], ['trace', 'judge'], ['rules', 'judge'], ['judge', 'decision'],
  ['decision', 'guard', true], ['code', 'guard'], ['guard', 'stopped'], ['guard', 'keysafe'],
  ['bait', 'alarm'], ['alarm', 'cutoff'],
  ['decision', 'log', true], ['stopped', 'log', true], ['keysafe', 'log', true], ['cutoff', 'log', true],
];
const LANES = [[0, 'I', 'Before install'], [262, 'II', 'While it runs'], [500, 'III', 'After a leak']];
const nodeH = (id) => (id === 'log' ? LOG_H : NH);
function edgePath(a, b) {
  const [sx, sy] = MAP_NODES[a], [tx, ty] = MAP_NODES[b], sh = nodeH(a), th = nodeH(b);
  if (tx >= sx + NW) {
    // to the right: leave from the right side, arrive on the left side
    const y1 = sy + sh / 2, y2 = Math.min(Math.max(y1, ty + 14), ty + th - 14), x1 = sx + NW, x2 = tx;
    if (y1 === y2) return `M${x1} ${y1} H${x2}`;
    const mx = x1 + (x2 - x1) / 2;
    return `M${x1} ${y1} H${mx} V${y2} H${x2}`;
  }
  // up or down, with a turn in the gap between the rows
  const x1 = sx + NW / 2, x2 = tx + NW / 2;
  if (ty > sy) { const y1 = sy + sh, y2 = ty, my = x1 === x2 ? y2 : ty - 26; return x1 === x2 ? `M${x1} ${y1} V${y2}` : `M${x1} ${y1} V${my} H${x2} V${y2}`; }
  return `M${x1} ${sy} V${ty + th}`;
}
const mapEls = {};
function drawMap() {
  const svg = svgEl('svg', { viewBox: '0 0 990 632', class: 'map-svg', role: 'img', 'aria-label': 'Map of WARRANT: before install, while it runs, after a leak' });
  for (const [y, n, label] of LANES) {
    svg.append(svgEl('rect', { x: 0, y, width: 990, height: y === 500 ? 132 : 238, class: `mlane-bg${n === 'II' ? ' alt' : ''}` }));
    const t = svgEl('text', { x: 14, y: y + 22, class: 'mlane' }); t.textContent = `${n}. ${label}`; svg.append(t);
  }
  const defs = svgEl('defs', {});
  const marker = svgEl('marker', { id: 'm-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' });
  marker.append(svgEl('path', { d: 'M0 1 L9 5 L0 9 z', class: 'marrow' }));
  defs.append(marker); svg.append(defs);
  mapEls.edges = {};
  for (const [a, b, dashed] of MAP_EDGES) {
    const p = svgEl('path', { d: edgePath(a, b), class: `medge${dashed ? ' dashed' : ''}`, 'marker-end': 'url(#m-arrow)' });
    mapEls.edges[`${a}>${b}`] = p; svg.append(p);
  }
  mapEls.nodes = {};
  for (const [id, [x, y, name, what]] of Object.entries(MAP_NODES)) {
    const hgt = nodeH(id), g = svgEl('g', { class: 'mnode', transform: `translate(${x} ${y})` });
    g.append(svgEl('rect', { width: NW, height: hgt, rx: 2 }), svgEl('line', { x1: 0, y1: 1.5, x2: NW, y2: 1.5, class: 'mrule' }));
    const tn = svgEl('text', { x: 12, y: 27, class: 'mname' }); tn.textContent = name;
    const tw = svgEl('text', { x: 12, y: 46, class: 'mwhat' }); tw.textContent = what;
    const ts = svgEl('text', { x: 12, y: 65, class: 'mstat' });
    g.append(tn, tw, ts);
    const extra = [];
    if (id === 'log') for (let i = 0; i < 3; i++) { const t = svgEl('text', { x: 12, y: 90 + i * 19, class: 'mstat' }); extra.push(t); g.append(t); }
    mapEls.nodes[id] = { g, stat: ts, extra };
    svg.append(g);
  }
  mapEls.dots = svgEl('g', {}); svg.append(mapEls.dots);
  $('#map-canvas').replaceChildren(svg);
}

const MS = { decisions: 0, held: 0, allowed: 0, loaded: 0, denied: 0, noted: 0, issued: 0, refused: 0, enrolled: 0, fired: 0, isolated: 0, count: 0, ok: true, guardMode: '' };
const mstat = (id, text) => { if (mapEls.nodes) mapEls.nodes[id].stat.textContent = text; };
function mapStats() {
  mstat('judge', `${plural(MS.decisions, 'decision', 'decisions')}`);
  mstat('decision', `${MS.held} held, ${MS.allowed} allowed`);
  mstat('rules', 'proof levels W0-W4');
  mstat('code', `${plural(MS.loaded, 'package', 'packages')} loaded`);
  mstat('guard', `${MS.denied} blocked, ${MS.noted} noted`);
  mstat('stopped', `${plural(MS.denied, 'action', 'actions')} refused`);
  mstat('keysafe', `${MS.issued} given, ${MS.refused} refused`);
  mstat('bait', `planted ${plural(MS.enrolled, 'time', 'times')}`);
  mstat('alarm', `${plural(MS.fired, 'alarm', 'alarms')}`);
  mstat('cutoff', `${plural(MS.isolated, 'machine', 'machines')}`);
  mstat('log', `${MS.count} entries`);
  if (mapEls.nodes) {
    const [a, b, c] = mapEls.nodes.log.extra;
    a.textContent = MS.ok ? 'untouched' : 'tampered with';
    b.textContent = 'every block, key,';
    c.textContent = 'alarm and decision';
  }
}
function mapTotals(t) {
  const n = (k) => t.totals[k] || 0;
  Object.assign(MS, {
    decisions: n('judge.decision'), held: t.held, allowed: t.allowed, loaded: n('run.loaded'), denied: n('runtime.deny'), noted: n('runtime.report'),
    issued: n('broker.ticket.issued'), refused: n('broker.ticket.denied'), enrolled: n('machine.enrolled'), fired: n('tripwire.fired'), isolated: n('machine.isolated'), count: t.count, ok: t.ok,
  });
  mapStats();
}
function lightNode(id, warn) {
  const g = mapEls.nodes && mapEls.nodes[id] && mapEls.nodes[id].g;
  if (!g) return;
  g.classList.remove('lit', 'warn'); void g.getBBox(); // restart the glow
  g.classList.add('lit'); if (warn) g.classList.add('warn');
}
const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function hop(a, b, ms, warn) {
  const p = mapEls.edges && mapEls.edges[`${a}>${b}`];
  lightNode(a, false);
  if (!p || REDUCED) { lightNode(b, warn); return new Promise((r) => setTimeout(r, ms / 2)); }
  p.classList.add('on');
  const dot = svgEl('circle', { r: 5.5, class: `mdot${warn ? ' warn' : ''}` });
  mapEls.dots.append(dot);
  const len = p.getTotalLength(), t0 = performance.now();
  return new Promise((resolve) => {
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms), pt = p.getPointAtLength(len * k);
      dot.setAttribute('cx', pt.x); dot.setAttribute('cy', pt.y);
      if (k < 1) requestAnimationFrame(step);
      else { dot.remove(); p.classList.remove('on'); lightNode(b, warn); resolve(); }
    };
    requestAnimationFrame(step);
  });
}
function feed(at, src, text, warn, replay) {
  const list = $('#map-feed');
  for (const e of list.querySelectorAll('.empty')) e.remove();
  list.prepend(h('li', { class: warn ? 'warn' : '' },
    h('time', { datetime: at }, new Date(at).toLocaleTimeString('en-GB')),
    h('span', { class: 'map-feed-src' }, replay ? `${src}, replay` : src),
    h('span', {}, text)));
  while (list.children.length > 40) list.lastChild.remove();
}
// one real event: which arrows it travels, which box it lights, which count it changes
async function mapPlay(item, ms, count) {
  const replay = !count;
  if (item.step) {
    const s = item.step;
    const done = s.state === 'done';
    if (s.id === 'update') {
      if (s.state === 'start') { lightNode('update'); mstat('update', `${s.package} ${s.to}`); feed(s.at, 'Check', `Checking ${s.package} ${s.from} to ${s.to}`, false, replay); }
      else { lightNode('update', true); feed(s.at, 'Check', `Check of ${s.package} ${s.to} stopped`, true, replay); }
      return;
    }
    if (s.id === 'fetch') { if (!done) await hop('update', 'fetch', ms); else { mstat('fetch', `done in ${(s.ms / 1000).toFixed(1)} s`); feed(s.at, 'Download', s.text, false, replay); } return; }
    if (s.id === 'history') { if (!done) lightNode('history'); else { mstat('history', `done in ${(s.ms / 1000).toFixed(1)} s`); feed(s.at, 'Project history', s.text, false, replay); } return; }
    if (s.id === 'trace') {
      if (!done) { await Promise.all([hop('fetch', 'trace', ms), hop('history', 'trace', ms)]); return; }
      const m = /Found (\d+) new/.exec(s.text || '');
      mstat('trace', m ? `${m[1]} new abilities` : 'nothing new'); feed(s.at, 'TRACE', s.text, false, replay); return;
    }
    if (s.id === 'judge') { if (!done) { await Promise.all([hop('trace', 'judge', ms), hop('rules', 'judge', ms)]); return; } feed(s.at, 'JUDGE', s.text, false, replay); return; }
    if (s.id === 'decision') {
      const held = s.verdict !== 'allow';
      if (count) { MS.decisions += 1; if (held) MS.held += 1; else MS.allowed += 1; mapStats(); }
      await hop('judge', 'decision', ms, held);
      feed(s.at, 'Decision', `${s.package} ${s.to}: ${held ? `held${s.pin ? `, stays on ${s.pin}` : ''}` : 'allowed'}`, held, replay);
    }
    return;
  }
  const e = item.entry;
  const [, src, text] = describe(e);
  const bump = (k) => { if (count) MS[k] += 1; };
  const toLog = async (from) => { if (count) MS.count += 1; mapStats(); if (from) await hop(from, 'log', ms); else lightNode('log'); };
  let warn = false;
  switch (e.type) {
    case 'judge.decision': {
      warn = e.verdict !== 'allow'; bump('decisions'); bump(warn ? 'held' : 'allowed'); mapStats();
      if (e.source === 'judge') {
        // JUDGE decided from a TRACE result: the package went through every step before it
        lightNode('update'); mstat('update', `${e.package} ${e.version}`);
        await hop('update', 'fetch', ms);
        await Promise.all([hop('fetch', 'trace', ms), hop('history', 'trace', ms)]);
        await Promise.all([hop('trace', 'judge', ms), hop('rules', 'judge', ms)]);
      } else await hop('rules', 'judge', ms);
      await hop('judge', 'decision', ms, warn);
      feed(e.at, e.source === 'judge' ? 'TRACE and JUDGE' : 'JUDGE', `${text}${warn ? `: ${plural(e.deny, 'new ability', 'new abilities')} without enough proof${e.pin ? `, stays on ${e.pin}` : ''}` : ''}`, warn, replay);
      await toLog('decision'); return;
    }
    case 'run.loaded': bump('loaded'); lightNode('code'); break;
    case 'runtime.start': lightNode('guard'); break;
    case 'runtime.deny': warn = true; bump('denied'); mapStats(); feed(e.at, src, text, warn, replay); await hop('code', 'guard', ms); await hop('guard', 'stopped', ms, true); await toLog('stopped'); return;
    case 'runtime.report': bump('noted'); mapStats(); feed(e.at, src, text, false, replay); await hop('code', 'guard', ms); await toLog(null); return;
    case 'broker.ticket.issued': bump('issued'); mapStats(); feed(e.at, src, text, false, replay); await hop('guard', 'keysafe', ms); await toLog('keysafe'); return;
    case 'broker.ticket.denied': warn = true; bump('refused'); mapStats(); feed(e.at, src, text, warn, replay); await hop('guard', 'keysafe', ms, true); await toLog('keysafe'); return;
    case 'machine.enrolled': bump('enrolled'); lightNode('bait'); break;
    case 'tripwire.fired': warn = true; bump('fired'); mapStats(); feed(e.at, src, text, warn, replay); await hop('bait', 'alarm', ms, true); await toLog(null); return;
    case 'machine.isolated': warn = true; bump('isolated'); mapStats(); feed(e.at, src, text, warn, replay); await hop('alarm', 'cutoff', ms, true); await toLog('cutoff'); return;
    default: if (String(e.type).startsWith('broker.')) { warn = e.type.endsWith('denied'); lightNode('keysafe', warn); }
  }
  feed(e.at, src, text, warn, replay);
  await toLog(null);
  await new Promise((r) => setTimeout(r, ms / 3));
}
const mapQ = [];
let mapBusy = false, mapTimer = null, mapCursor = null, mapGen = 0;
function mapEnqueue(items) { mapQ.push(...items); if (!mapBusy) mapDrain(); }
async function mapDrain() {
  mapBusy = true;
  const gen = mapGen;
  while (mapQ.length && gen === mapGen) {
    const { item, count } = mapQ.shift();
    await mapPlay(item, mapQ.length > 20 ? 160 : 460, count);
  }
  mapBusy = false;
}
async function mapPoll() {
  try {
    const q = mapCursor ? `?ledger=${mapCursor.ledger}&step=${mapCursor.step}` : '';
    const r = await api(`/api/live${q}`);
    if (r.totals) mapTotals(r);
    const items = [
      ...r.steps.map((x) => ({ at: x.at, item: { step: x } })),
      ...r.entries.map((x) => ({ at: x.at, item: { entry: x } })),
    ].sort((a, b) => a.at.localeCompare(b.at));
    mapEnqueue(items.map((x) => ({ item: x.item, count: true })));
    mapCursor = { ledger: r.ledger, step: r.step };
    $('#map-status').textContent = `Watching this computer. Last looked ${new Date().toLocaleTimeString('en-GB')}; ${MS.count} log entries so far.`;
  } catch (err) {
    $('#map-status').textContent = err.message;
  }
}
const REPLAYABLE = new Set(['judge.decision', 'runtime.deny', 'broker.ticket.issued', 'broker.ticket.denied', 'machine.enrolled', 'tripwire.fired', 'machine.isolated', 'broker.publish', 'broker.publish.denied']);
async function mapReplay() {
  const a = await api('/api/activity?limit=600');
  // newest first; at most two of the same kind of event from the same package or machine, so the replay tells the whole story
  const seenKind = new Map(), events = [];
  for (const e of a.entries) {
    if (!REPLAYABLE.has(e.type)) continue;
    const key = `${e.type}|${e.culprit || e.machine || e.package || ''}`;
    seenKind.set(key, (seenKind.get(key) || 0) + 1);
    if (seenKind.get(key) <= 2) events.push(e);
    if (events.length >= 36) break;
  }
  events.reverse();
  if (!events.length) { $('#map-replay-note').textContent = 'Nothing in the log yet. Run the demo first.'; return; }
  mapGen += 1; mapQ.length = 0;
  await new Promise((r) => setTimeout(r, 50));
  const items = [];
  if (STATIC) {
    const s = await site();
    const keyv = s.checks.find((c) => c.package === '@wt/keyv');
    if (keyv) {
      items.push({ step: { id: 'update', state: 'start', package: keyv.package, from: keyv.from, to: keyv.to, at: s.built_at } });
      for (const st of recordedStages(keyv)) {
        items.push({ step: { id: st.id, state: 'start', at: s.built_at } });
        items.push({ step: { id: st.id, state: 'done', text: st.text, ms: st.ms || 0, at: s.built_at } });
      }
      items.push({ step: { id: 'decision', state: 'done', package: keyv.package, to: keyv.to, verdict: keyv.decision.verdict, pin: keyv.decision.pin, at: s.built_at } });
    }
  }
  for (const e of events) items.push({ entry: e });
  $('#map-replay-note').textContent = `Replaying ${plural(events.length, 'recorded event', 'recorded events')} from ${fmtDate(events[0].at)} in their real order, sped up.`;
  mapEnqueue(items.map((item) => ({ item, count: false })));
}
$('#map-replay').addEventListener('click', () => { mapReplay().catch((err) => { $('#map-replay-note').textContent = err.message; }); });
async function loadMap() {
  if (!mapEls.nodes) drawMap();
  mapGen += 1; mapQ.length = 0; mapCursor = null;
  $('#map-feed').replaceChildren();
  if (STATIC) {
    const a = (await site()).activity, totals = {};
    for (const e of a.entries) totals[e.type] = (totals[e.type] || 0) + 1;
    const dec = a.entries.filter((e) => e.type === 'judge.decision');
    mapTotals({ totals, count: a.count, ok: a.ok, held: dec.filter((e) => e.verdict !== 'allow').length, allowed: dec.filter((e) => e.verdict === 'allow').length });
    mstat('update', 'recorded run');
    $('#map-status').textContent = `Recorded by GitHub Actions on ${fmtDate((await site()).built_at)}. On the team's laptop this map follows the system live.`;
    $('#map-replay').textContent = 'Replay the recorded run';
    $('#map-feed').append(h('li', { class: 'empty' }, 'Press "Replay the recorded run" to watch it.'));
    return;
  }
  mstat('update', 'waiting for a check');
  $('#map-feed').append(h('li', { class: 'empty' }, 'Waiting. Check an update, run the demo, or press "Replay the last run".'));
  await mapPoll();
  mapTimer = setInterval(mapPoll, 1000);
}

// ---- views ----
const VIEWS = ['home', 'map', 'check', 'testbed', 'activity', 'levels'];
let refresh = null;
function route() {
  const v = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'home';
  for (const name of VIEWS) $(`#view-${name}`).hidden = name !== v;
  for (const a of document.querySelectorAll('.nav a')) {
    if (a.dataset.view === v) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  document.title = `${{ home: 'No warrant, no install', map: 'Live map', check: 'Check an update', testbed: 'Test attacks', activity: 'Activity log', levels: 'How it works' }[v]}: WARRANT`;
  clearInterval(refresh);
  clearInterval(mapTimer); mapGen += 1; mapQ.length = 0;
  if (v === 'map') loadMap().catch((err) => { $('#map-status').textContent = err.message; });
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
      { label: 'Honest change, properly reviewed', note: '@w3/stats-client', package: '@w3/stats-client', from: '1.2.0', to: '1.3.0' },
      { label: 'Install script steals keys', note: '@wt/keyv', package: '@wt/keyv', from: '5.6.0', to: '6.0.0' },
      { label: 'Hidden code', note: '@wt/router-core', package: '@wt/router-core', from: '1.0.0', to: '1.0.1' },
      { label: 'Real npm update', note: 'dotenv', package: 'dotenv', from: '16.4.5', to: '16.4.7', approveOld: true },
    ]);
  }
  route();
})();
