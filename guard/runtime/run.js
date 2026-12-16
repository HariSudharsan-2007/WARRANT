#!/usr/bin/env node
'use strict';
// warrant-run: start a command with the runtime gate preloaded. Node
// children of that command (npm lifecycle scripts, workers started with
// child_process) inherit the gate through NODE_OPTIONS.
//
//   node guard/runtime/run.js [--config warrant.runtime.json] [--mode enforce|report]
//                             [--machine id] -- <command> [args...]

const { spawn } = require('child_process');
const path = require('path');

function main(argv) {
  const env = { ...process.env };
  let i = 0;
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { i++; break; }
    if (a === '--config') env.WARRANT_CONFIG = path.resolve(argv[++i]);
    else if (a === '--mode') env.WARRANT_MODE = argv[++i];
    else if (a === '--machine') env.WARRANT_MACHINE = argv[++i];
    else if (a === '--quiet') env.WARRANT_QUIET = '1';
    else break;
  }
  const cmd = argv.slice(i);
  if (!cmd.length) {
    console.error('usage: node guard/runtime/run.js [--config f] [--mode enforce|report] [--machine id] -- <command> [args...]');
    return 2;
  }
  const reg = path.join(__dirname, 'register.cjs').replace(/\\/g, '/');
  const flag = `--require "${reg}"`;
  if (!String(env.NODE_OPTIONS || '').includes(reg)) env.NODE_OPTIONS = `${env.NODE_OPTIONS || ''} ${flag}`.trim();

  let file = cmd[0];
  let args = cmd.slice(1);
  let shell = false;
  if (file === 'node') file = process.execPath;
  else if (process.platform === 'win32') shell = true;
  if (shell) args = args.map(a => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a));

  const child = spawn(file, args, { stdio: 'inherit', env, shell });
  child.on('exit', (code, signal) => process.exit(signal ? 1 : code));
  child.on('error', e => { console.error(`warrant-run: ${e.message}`); process.exit(127); });
  return null;
}

const rc = main(process.argv.slice(2));
if (rc !== null) process.exit(rc);
