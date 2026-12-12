#!/usr/bin/env node
'use strict';

/**
 * npm entry point for the per-user background service.
 *
 *   node scripts/service/index.js <install|uninstall|status|restart|logs> [extra args]
 *
 * darwin:  bash scripts/service/macos/<cmd>.sh [extra args]
 * win32:   powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\service\windows\<cmd>.ps1 [extra args]
 * other:   unsupported (see deploy/ for Docker)
 */

const path = require('path');
const { spawn } = require('child_process');

const COMMANDS = ['install', 'uninstall', 'status', 'restart', 'logs'];

function usage() {
  console.error('Usage: node scripts/service/index.js <install|uninstall|status|restart|logs> [extra args]');
}

const command = process.argv[2];
const extraArgs = process.argv.slice(3);

if (!command || !COMMANDS.includes(command)) {
  usage();
  process.exit(2);
}

let file;
let args;
if (process.platform === 'darwin') {
  file = 'bash';
  args = [path.join(__dirname, 'macos', `${command}.sh`), ...extraArgs];
} else if (process.platform === 'win32') {
  file = 'powershell.exe';
  args = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    path.join(__dirname, 'windows', `${command}.ps1`),
    ...extraArgs
  ];
} else {
  console.error(`not supported on ${process.platform}; see deploy/ for Docker`);
  process.exit(1);
}

const child = spawn(file, args, { stdio: 'inherit' });
child.on('error', (err) => {
  console.error(`[service] failed to start ${file}: ${err.message}`);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  if (signal) {
    process.exit(1);
  } else {
    process.exit(code === null || code === undefined ? 1 : code);
  }
});
