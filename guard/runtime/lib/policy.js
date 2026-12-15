'use strict';
// Runtime policy: what each package may do, built from
//   - decision.json files written by JUDGE (per package version),
//   - approved-scope.yaml (the approved scope of each package's last
//     warranted version; the organisation's lockfile sets the first one),
//   - the runtime config (first-party app rules, tools such as npm,
//     transport and bundled packages).
//
// A request is allowed only if every package that caused it is allowed.
// Anything without evidence is denied (fail closed).

const fs = require('fs');
const path = require('path');
const yaml = require('./yaml-lite');
const { match } = require('./targets');

const KINDS = ['net.connect', 'proc.spawn', 'fs.read.secret', 'config.write', 'code.load', 'install.hook'];
const ENFORCED = new Set(['net.connect', 'proc.spawn', 'fs.read.secret', 'config.write']);

// approved-scope.yaml may name kinds directly or use the plain-English keys
// from the design doc.
const SCOPE_ALIASES = {
  hosts: 'net.connect',
  commands: 'proc.spawn',
  data_sources: 'fs.read.secret',
  secrets: 'fs.read.secret',
  paths: 'config.write',
  config_writes: 'config.write',
};

const readFile = fs.readFileSync; // captured before any hook is installed

function emptyRules() {
  const r = {};
  for (const k of KINDS) r[k] = [];
  return r;
}

function rulesFrom(obj) {
  const r = emptyRules();
  if (!obj || typeof obj !== 'object') return r;
  for (const [k, v] of Object.entries(obj)) {
    const kind = SCOPE_ALIASES[k] || k;
    if (!r[kind]) continue;
    const list = Array.isArray(v) ? v : v === null || v === undefined ? [] : [v];
    r[kind].push(...list.map(String));
  }
  return r;
}

function splitKey(key) {
  const at = key.lastIndexOf('@');
  if (at <= 0) return { name: key, version: null };
  return { name: key.slice(0, at), version: key.slice(at + 1) };
}

class Policy {
  constructor() {
    this.decisions = new Map(); // "name@version" -> decision
    this.scope = new Map();     // name -> { version, rules }
    this.tools = new Map();     // name -> rules (any version)
    this.app = rulesFrom({ 'net.connect': ['*'], 'proc.spawn': ['*'], 'fs.read.secret': ['*'], 'config.write': ['*'] });
    this.transport = new Set();
    this.bundled = new Set();
    this.always = []; // net targets every principal may reach (the broker)
    this.sources = [];
  }

  addDecision(d, source) {
    if (!d || !d.package || !d.version) throw new Error(`decision without package/version in ${source}`);
    const allow = (d.allow || []).filter(a => a && a.kind);
    const deny = (d.deny || []).filter(a => a && a.kind);
    this.decisions.set(`${d.package}@${d.version}`, { ...d, allow, deny, source });
  }

  loadDecisions(p) {
    if (!p || !fs.existsSync(p)) return;
    const stat = fs.statSync(p);
    const files = stat.isDirectory()
      ? fs.readdirSync(p).filter(f => f.endsWith('.json')).sort().map(f => path.join(p, f))
      : [p];
    for (const f of files) {
      const parsed = JSON.parse(readFile(f, 'utf8'));
      for (const d of Array.isArray(parsed) ? parsed : [parsed]) this.addDecision(d, f);
    }
    this.sources.push(p);
  }

  loadScope(p) {
    if (!p || !fs.existsSync(p)) return;
    const text = readFile(p, 'utf8');
    const doc = p.endsWith('.json') ? JSON.parse(text) : yaml.parse(text);
    const pkgs = (doc && (doc.packages || doc)) || {};
    for (const [name, entry] of Object.entries(pkgs)) {
      if (!entry || typeof entry !== 'object') { this.scope.set(name, { version: null, rules: emptyRules() }); continue; }
      const { version, ...rest } = entry;
      this.scope.set(name, { version: version ? String(version) : null, rules: rulesFrom(rest) });
    }
    this.sources.push(p);
  }

  loadConfig(cfg) {
    if (cfg.app) this.app = rulesFrom(cfg.app);
    for (const [name, rules] of Object.entries(cfg.tools || {})) this.tools.set(name, rulesFrom(rules));
    for (const n of cfg.transport || []) this.transport.add(n);
    for (const n of cfg.bundled || []) this.bundled.add(n);
    // Asking the broker is always allowed: the broker makes the decision.
    if (cfg.broker_url) {
      try {
        const u = new URL(cfg.broker_url);
        this.always.push(`${u.hostname}:${u.port || (u.protocol === 'https:' ? 443 : 80)}`);
      } catch {}
    }
  }

  // One package's answer for (kind, target).
  checkPackage(key, kind, target) {
    const { name, version } = splitKey(key);
    const res = { package: key, allowed: false, rule: null, why: null, need: undefined, have: undefined, decision: undefined };
    if (!ENFORCED.has(kind)) { res.rule = 'unrecognised-capability'; res.why = `capability ${kind} is not recognised at runtime`; return res; }

    const tool = this.tools.get(name);
    if (tool && tool[kind].some(p => match(kind, p, target))) { res.allowed = true; res.rule = 'tool'; return res; }

    const scope = this.scope.get(name);
    const inScope = !!scope && scope.rules[kind].some(p => match(kind, p, target));
    const d = this.decisions.get(`${name}@${version}`);
    if (d) {
      res.decision = { verdict: d.verdict, source: d.source && path.basename(d.source), hold_until: d.hold_until, pin: d.pin };
      const denied = d.deny.find(e => e.kind === kind && e.target !== undefined && match(kind, String(e.target), target, true));
      if (denied) {
        Object.assign(res, { rule: 'decision.deny', need: denied.need, have: denied.have, why: denied.why || 'denied by JUDGE', capability: denied.capability });
        return res;
      }
      const allowed = d.allow.find(e => e.kind === kind && (e.target === undefined || match(kind, String(e.target), target)));
      if (allowed) { res.allowed = true; res.rule = 'decision.allow'; res.capability = allowed.capability; return res; }
      if (inScope) { res.allowed = true; res.rule = 'approved-scope'; return res; }
      res.rule = 'decision.not-allowed';
      res.why = `${kind} ${target} is not in the decision for ${key}`;
      return res;
    }
    if (inScope) { res.allowed = true; res.rule = 'approved-scope'; return res; }
    if (scope) {
      res.rule = 'outside-approved-scope';
      res.why = `${kind} ${target} is outside the approved scope of ${name}${scope.version ? '@' + scope.version : ''} and ${key} has no decision`;
      return res;
    }
    res.rule = 'no-evidence';
    res.why = `no decision or approved scope for ${key}`;
    return res;
  }

  // packages: ["name@version", ...] attributed to the request (may be empty).
  check(kind, target, packages) {
    if (kind === 'net.connect' && this.always.some(p => match(kind, p, target, true))) {
      return { allowed: true, results: [], culprit: null, principal: 'any', rule: 'broker' };
    }
    const relevant = packages.filter(k => !this.transport.has(splitKey(k).name));
    if (relevant.length === 0) {
      const allowed = ENFORCED.has(kind) && this.app[kind].some(p => match(kind, p, target));
      return { allowed, results: [], culprit: null, principal: 'app', rule: allowed ? 'app' : 'app.denied' };
    }
    const results = relevant.map(k => this.checkPackage(k, kind, target));
    const culprit = results.find(r => !r.allowed) || null;
    return { allowed: !culprit, results, culprit, principal: relevant.join(',') };
  }
}

function loadPolicy(cfg) {
  const p = new Policy();
  p.loadConfig(cfg);
  for (const d of [].concat(cfg.decisions || [])) p.loadDecisions(d);
  for (const s of [].concat(cfg.approved_scope || [])) p.loadScope(s);
  return p;
}

module.exports = { Policy, loadPolicy, rulesFrom, splitKey, KINDS, ENFORCED };
