import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export function runNpm(args, { platform = process.platform, execPath = process.execPath, exists = fs.existsSync, spawn = spawnSync, ...options } = {}) {
  if (platform !== 'win32') return spawn('npm', args, options);

  const cli = path.win32.join(path.win32.dirname(execPath), 'node_modules/npm/bin/npm-cli.js');
  if (exists(cli)) return spawn(execPath, [cli, ...args], options);

  // The fallback goes through cmd.exe; pass paths as cwd, never shell arguments.
  if (!args.every(arg => typeof arg === 'string' && /^[a-zA-Z0-9:_./-]+$/.test(arg))) {
    throw Error('The npm.cmd fallback only accepts shell-safe npm arguments.');
  }
  return spawn('cmd.exe', ['/d', '/s', '/c', 'npm.cmd', ...args], options);
}
