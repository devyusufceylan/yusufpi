// Windows rules for finding programs, reclaiming empty locks and reporting CI
// failures. The platform is injected so Linux runs them too.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { trustedExecutable } from '../agent/scripts/workspace-facts.mjs';
import { nativeParser } from '../agent/extensions/lib/source-check.ts';
import { acquireCatalogCacheLock } from '../agent/extensions/lib/catalog-cache-lock.ts';
import { acquireShared } from '../agent/scripts/lib/session-lease.mjs';
import { annotation } from '../scripts/ci-failure-reporter.mjs';

const scratch = (t) => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'windows-paths-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const program = (...parts) => {
  const file = path.join(...parts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '', { mode: 0o755 });
  return file;
};

test('Windows resolves only a native .exe outside the workspace', async (t) => {
  const dir = scratch(t), workspace = path.join(dir, 'workspace'), tools = path.join(dir, 'tools');
  program(workspace, 'bin', 'git.exe');
  program(tools, 'git.cmd');
  const env = { Path: [path.join(workspace, 'bin'), '.', tools].join(path.delimiter) };
  assert.equal(await trustedExecutable('git', workspace, { env, platform: 'win32' }), undefined);
  const real = program(tools, 'git.exe');
  assert.equal(await trustedExecutable('git', workspace, { env, platform: 'win32' }), real);
});

test('Windows source checks use "py -3", then python, and Git Bash off PATH', async (t) => {
  const dir = scratch(t), workspace = path.join(dir, 'workspace'), tools = path.join(dir, 'tools');
  fs.mkdirSync(workspace);
  const python = program(tools, 'python.exe');
  const env = { PATH: tools, ProgramFiles: path.join(dir, 'Programs') };
  const options = { env, platform: 'win32' };
  let parser = await nativeParser('.py', workspace, options);
  assert.equal(parser.command, python);
  assert.equal(parser.args[0], '-I');
  const launcher = program(tools, 'py.exe');
  parser = await nativeParser('.py', workspace, options);
  assert.equal(parser.command, launcher);
  assert.deepEqual(parser.args.slice(0, 2), ['-3', '-I']);
  const bash = program(env.ProgramFiles, 'Git', 'bin', 'bash.exe');
  assert.equal((await nativeParser('.sh', workspace, options)).command, bash);
  assert.equal(await nativeParser('.rb', workspace, options), undefined);
});

// Windows refuses to rename a directory onto any existing directory, empty or not.
function windowsRename(t) {
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (fs.existsSync(to) && fs.statSync(to).isDirectory()) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    return rename(from, to);
  };
  syncBuiltinESMExports();
  t.after(() => { fs.renameSync = rename; syncBuiltinESMExports(); });
}

test('an empty reclaim gate does not block a dead catalog lock under Windows rename rules', async (t) => {
  const dir = scratch(t), cache = path.join(dir, 'catalog.json');
  fs.mkdirSync(`${cache}.lock`);
  fs.writeFileSync(path.join(`${cache}.lock`, 'owner'), '2147483646\n');
  fs.mkdirSync(`${cache}.lock.gate`);
  windowsRename(t);
  const release = await acquireCatalogCacheLock(cache, AbortSignal.timeout(2000), { platform: 'win32' });
  release();
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('an empty session-lease gate is reclaimed under Windows rename rules', async (t) => {
  const dir = scratch(t), lease = path.join(dir, 'logs', 'harness-session.lease');
  fs.mkdirSync(path.join(lease, '.gate'), { recursive: true });
  windowsRename(t);
  let timer;
  const release = await Promise.race([
    acquireShared(dir),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('the empty gate was never reclaimed')), 2000); }),
  ]);
  clearTimeout(timer);
  release();
  assert.deepEqual(fs.readdirSync(lease), []);
});

test('CI annotations name repository files with "/" from Windows paths and file URLs', () => {
  const data = (file) => ({ name: 'case', file, details: { error: new Error('boom') } });
  for (const file of ['D:\\a\\repo\\tests\\x.test.mjs', 'file:///D:/a/repo/tests/x.test.mjs']) {
    assert.match(annotation(data(file), 'D:\\a\\repo', 'win32'), /^::error file=tests\/x\.test\.mjs,title=case::boom/);
  }
  assert.match(annotation(data('file:///home/a%20b/tests/x.test.mjs'), '/home/a b', 'linux'), /^::error file=tests\/x\.test\.mjs,/);
});
