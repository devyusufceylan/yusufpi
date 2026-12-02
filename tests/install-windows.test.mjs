import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { browserCache, installModuleLinks, readManagedFiles, receiptKey, renameForInstall, repairWorkspaceLinks, writeWindowsShims } from '../scripts/install.mjs';
import { runNpm } from '../scripts/lib/npm.mjs';

test('writes identical CRLF shims and doubles percent in the Node path', t => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'yunuspi shim test '));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  writeWindowsShims(bin, String.raw`C:\Program Files\Node %test%\node.exe`);
  const command = String.raw`"C:\Program Files\Node %%test%%\node.exe" "%~dp0..\scripts\pi-launch.mjs" "%~dp0..\runtime\core\coding-agent\dist\cli.js" %*`;
  assert.deepEqual(fs.readdirSync(bin).sort(), ['pi.cmd', 'yunuspi.cmd']);
  const crlf = String.fromCharCode(13, 10);
  for (const name of ['pi.cmd', 'yunuspi.cmd']) assert.equal(fs.readFileSync(path.join(bin, name), 'utf8'), ['@echo off', command, ''].join(crlf));
});

test('normalizes native receipt paths and reads portable receipts on either platform', () => {
  const error = 'Invalid inventory', hash = 'a'.repeat(64);
  const native = String.raw`extensions\nested\file.ts`, portable = 'extensions/nested/file.ts';
  const win = { platform: 'win32' };
  assert.equal(receiptKey(native, win.platform), portable);
  const fromWindows = readManagedFiles({ [native]: hash }, error, win);
  assert.deepEqual(fromWindows, readManagedFiles({ [portable]: hash }, error, win));
  assert.equal(readManagedFiles(fromWindows, error, { platform: 'linux' })[portable], hash);
  assert.throws(() => readManagedFiles({ [native]: hash, [portable]: hash }, error, win), /Invalid inventory/);
  for (const key of [String.raw`..\escape`, String.raw`C:\escape`, String.raw`\\server\share`, 'extensions/file:stream']) {
    assert.throws(() => readManagedFiles({ [key]: hash }, error, win), /Invalid inventory/);
  }
});

test('chooses npm CLI, cmd fallback, or direct spawn without moving cwd into argv', () => {
  const execPath = String.raw`C:\Program Files\Node\node.exe`, cwd = String.raw`D:\Target with spaces\runtime`;
  const cli = String.raw`C:\Program Files\Node\node_modules\npm\bin\npm-cli.js`;
  const args = ['run', 'build:core'];
  const options = { platform: 'win32', execPath, spawn: (...args) => args, cwd };
  assert.deepEqual(runNpm(args, { ...options, exists: file => { assert.equal(file, cli); return true; } }), [execPath, [cli, ...args], { cwd }]);
  assert.deepEqual(runNpm(args, { ...options, exists: () => false }), ['cmd.exe', ['/d', '/s', '/c', 'npm.cmd', ...args], { cwd }]);
  assert.throws(() => runNpm(['run', 'one&two'], { ...options, exists: () => false }), /shell-safe/);
  assert.deepEqual(runNpm(args, { ...options, platform: 'linux' }), ['npm', args, { cwd }]);
});

test('uses the harness Playwright cache and handles Windows environment casing', () => {
  const base = path.win32.join('D:/', 'Local App Data');
  assert.equal(browserCache({ localAppData: base }, 'win32'), path.win32.join(base, 'ms-playwright'));
  assert.equal(browserCache({ Playwright_Browsers_Path: 'cache', Init_Cwd: base }, 'win32'), path.win32.join(base, 'cache'));
  assert.equal(browserCache({ Playwright_Browsers_Path: '0' }, 'win32'), '0');
  assert.equal(browserCache({ XDG_CACHE_HOME: os.tmpdir() }, 'linux'), path.join(os.tmpdir(), 'ms-playwright'));
  assert.equal(browserCache({ HOME: os.tmpdir() }, 'darwin'), path.join(os.tmpdir(), 'Library', 'Caches', 'ms-playwright'));
});

test('uses absolute junctions on Windows and relative symlinks on Linux', () => {
  const directory = String.raw`D:\Target with spaces`;
  const runtime = path.win32.join(directory, 'runtime/node_modules');
  const links = [];
  const io = {
    symlinkSync: (...args) => links.push(args),
    mkdirSync: (dir, opts) => assert.deepEqual([dir, opts], [runtime, { recursive: true }]),
    realpathSync: file => file === directory ? directory : runtime,
  };
  installModuleLinks(directory, { platform: 'win32', io });
  assert.deepEqual(links.splice(0), ['extensions', 'npm'].map(parent => [runtime, path.win32.join(directory, parent, 'node_modules'), 'junction']));
  installModuleLinks('agent', { platform: 'linux', io });
  assert.deepEqual(links.splice(0), ['extensions', 'npm'].map(parent => ['../runtime/node_modules', path.join('agent', parent, 'node_modules'), 'dir']));
  assert.throws(() => installModuleLinks(directory, { platform: 'win32', io: { ...io, realpathSync: file => file === directory ? directory : directory + ' other' } }), /resolves outside/);
});

test('retries only transient Windows renames, five times at 200 ms intervals', async () => {
  const failure = code => Object.assign(new Error(code), { code });
  const waits = [], attempts = [];
  const options = { platform: 'win32', wait: async ms => { waits.push(ms); } };
  const busy = ['EPERM', 'EBUSY', 'EACCES'];
  await renameForInstall('from', 'to', { ...options, rename: (...args) => {
    attempts.push(args);
    if (attempts.length <= busy.length) throw failure(busy[attempts.length - 1]);
  } });
  assert.deepEqual(attempts, Array.from({ length: 4 }, () => ['from', 'to']));
  assert.deepEqual(waits.splice(0), [200, 200, 200]);
  await assert.rejects(renameForInstall('from', 'to', { ...options, rename: () => { throw failure('EPERM'); } }), { code: 'EPERM' });
  assert.deepEqual(waits.splice(0), [200, 200, 200, 200, 200]);
  await assert.rejects(renameForInstall('from', 'to', { ...options, rename: () => { throw failure('ENOENT'); } }), { code: 'ENOENT' });
  await assert.rejects(renameForInstall('from', 'to', { ...options, platform: 'linux', rename: () => { throw failure('EPERM'); } }), { code: 'EPERM' });
  assert.deepEqual(waits, []);
});

test('workspace links left pointing into the staging folder are pointed at the installed packages', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'yunuspi-workspace-links-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const runtime = path.join(directory, 'runtime');
  const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
  write(path.join(runtime, 'package.json'), { workspaces: ['core/*', 'agent/npm'] });
  write(path.join(runtime, 'core', 'ai', 'package.json'), { name: '@example/ai' });
  write(path.join(runtime, 'core', 'tui', 'package.json'), { name: '@example/tui' });
  write(path.join(runtime, 'agent', 'npm', 'package.json'), { name: 'example-npm' });
  write(path.join(runtime, 'core', 'odd', 'package.json'), { name: '../escape' });
  const modules = path.join(runtime, 'node_modules');
  fs.mkdirSync(path.join(modules, '@example'), { recursive: true });
  // What npm leaves behind on Windows after the staging folder is renamed: a link to a folder that is gone.
  fs.symlinkSync(path.join(directory, 'gone-stage', 'runtime', 'core', 'ai'), path.join(modules, '@example', 'ai'), 'junction');
  // A real copy under the package name stays as it is.
  write(path.join(modules, '@example', 'tui', 'package.json'), { name: '@example/tui', copied: true });

  assert.equal(repairWorkspaceLinks(directory), 2);
  assert.equal(fs.realpathSync(path.join(modules, '@example', 'ai')), fs.realpathSync(path.join(runtime, 'core', 'ai')));
  assert.equal(fs.realpathSync(path.join(modules, 'example-npm')), fs.realpathSync(path.join(runtime, 'agent', 'npm')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(modules, '@example', 'tui', 'package.json'), 'utf8')).copied, true);
  assert.equal(fs.existsSync(path.join(runtime, 'escape')), false);
  assert.equal(repairWorkspaceLinks(directory), 2, 'a second run gives the same links');
});
