'use strict';
// The policy enforcement point inside a Node process: asks attribution who
// caused an operation, asks the policy whether all of them may do it, records
// the answer and returns allow/deny.

const fs = require('fs');
const ledger = require('../../../ledger/ledger');
const attribution = require('./attribution');

const writeSync = fs.writeSync;

const LEVEL = n => (n === undefined || n === null ? '?' : `W${n}`);

class Gate {
  constructor({ policy, mode = 'enforce', machine = 'unknown', spool = null, quiet = false, verbose = false }) {
    this.policy = policy;
    this.mode = mode === 'report' ? 'report' : 'enforce';
    this.machine = machine;
    this.spool = spool;
    this.quiet = quiet;
    this.verbose = verbose;
    this.counts = new Map();
    this.stats = { checks: 0, denied: 0, reported: 0 };
    this.onEvent = null; // tests can observe events
    // >0 while the gate itself is recording. Node's own fs helpers call the
    // patched exports (appendFileSync calls fs.writeFileSync), so without
    // this the gate would check, and deny, its own spool write. Only
    // synchronous gate code runs while it is set.
    this.busy = 0;
    this.tty = process.stderr && process.stderr.isTTY && !process.env.NO_COLOR;
  }

  emit(ev) {
    const event = { ...ev, machine: this.machine, pid: process.pid };
    this.busy++;
    try {
      if (this.onEvent) { try { this.onEvent(event); } catch {} }
      if (this.spool) { try { ledger.spool(event, { dir: this.spool }); } catch {} }
    } finally {
      this.busy--;
    }
    return event;
  }

  print(line) {
    if (this.quiet) return;
    try { writeSync(2, line + '\n'); } catch {}
  }

  // Returns { allowed, error?, keys, attribution, check }
  decide(kind, target, meta = {}) {
    if (this.busy) return { allowed: true, keys: [], attribution: null, check: { allowed: true, rule: 'gate-internal' } };
    this.stats.checks++;
    const attr = attribution.attributeNow();
    const check = this.policy.check(kind, target, attr.packages);
    if (check.allowed) {
      if (this.verbose && attr.packages.length) this.print(`[WARRANT] allow ${kind} ${target} for ${check.principal}`);
      return { allowed: true, keys: attr.packages, attribution: attr, check };
    }
    const c = check.culprit || {};
    const culprit = c.package || 'app';
    const dedupe = `${kind}|${target}|${culprit}`;
    const n = (this.counts.get(dedupe) || 0) + 1;
    this.counts.set(dedupe, n);

    const enforce = this.mode === 'enforce';
    if (enforce) this.stats.denied++; else this.stats.reported++;
    if (n <= 20) {
      this.emit({
        type: enforce ? 'runtime.deny' : 'runtime.report',
        mode: this.mode,
        kind,
        target,
        packages: attr.packages,
        culprit,
        rule: c.rule || check.rule,
        need: c.need,
        have: c.have,
        why: c.why,
        decision: c.decision,
        via: attr.via,
        api: meta.api,
        repeat: n,
      });
    }
    if (n === 1) {
      // need 99 is JUDGE's hard deny: blocked whatever the evidence
      const evidence = c.need === 99 ? `blocked, have ${LEVEL(c.have)}: ${c.why}` : c.need !== undefined ? `need ${LEVEL(c.need)}, have ${LEVEL(c.have)}: ${c.why}` : c.why || c.rule;
      const how = { stack: 'call stack', als: 'async context (AsyncLocalStorage)', 'stack+als': 'call stack + async context', none: 'no package' }[attr.via];
      const verb = enforce ? 'DENIED' : 'WOULD DENY (report-only)';
      const red = s => (this.tty ? `\x1b[31m${s}\x1b[0m` : s);
      this.print(red(`[WARRANT] ${verb} ${kind} ${target} by ${culprit} (${evidence}) [attributed via ${how}]`));
    }
    if (!enforce) return { allowed: true, keys: attr.packages, attribution: attr, check, reported: true };

    const err = new Error(`WARRANT: ${kind} ${target} denied for ${culprit}${c.why ? ` (${c.why})` : ''}`);
    err.code = 'EWARRANT_DENIED';
    err.warrant = { kind, target, culprit, packages: attr.packages, rule: c.rule, need: c.need, have: c.have };
    return { allowed: false, error: err, keys: attr.packages, attribution: attr, check };
  }
}

module.exports = { Gate };
