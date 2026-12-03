import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { getShellCommandInvocation } from '../core/agent/src/harness/env/nodejs.js';
import { execCommand } from '../core/coding-agent/src/core/exec.js';
import { createFindToolDefinition } from '../core/coding-agent/src/core/tools/find.js';
import { createGrepToolDefinition } from '../core/coding-agent/src/core/tools/grep.js';
import { getPowerShellExpandArchiveArgs, getToolPath } from '../core/coding-agent/src/utils/tools-manager.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pi-windows-core-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// `cat` would swallow the rest of a script that bash read line by line from stdin.
const longScript = `# ${'a'.repeat(31_000)}
cat
printf 'from stdin'`;
const wrapped = command => `{\n${command}\n} </dev/null\n`;
const windowsPath = (...parts) => parts.join(String.fromCharCode(92));
const gitBash = { shell: windowsPath('C:', 'Program Files', 'Git', 'bin', 'bash.exe'), args: ['-c'] };

test('long Windows Bash commands use stdin; short and non-Windows commands keep argv', () => {
  assert.deepEqual(getShellCommandInvocation(gitBash, longScript, 'win32'), { args: ['-s'], input: wrapped(longScript) });
  const quoted = '"'.repeat(16_000);
  assert.deepEqual(getShellCommandInvocation(gitBash, quoted, 'win32'), { args: ['-s'], input: wrapped(quoted) });
  const short = 'x'.repeat(30_000);
  assert.deepEqual(getShellCommandInvocation(gitBash, short, 'win32'), { args: ['-c', short] });
  assert.deepEqual(getShellCommandInvocation(gitBash, longScript, 'linux'), { args: ['-c', longScript] });
  assert.deepEqual(getShellCommandInvocation({ ...gitBash, args: ['-s'], commandTransport: 'stdin' }, '', 'win32'), { args: ['-s'], input: '' });
});

test('Git Bash gets a command with paired backslashes on stdin, as written', () => {
  const escaped = String.raw`printf '%s' 'C:\\Users\\x'`;
  assert.deepEqual(getShellCommandInvocation(gitBash, escaped, 'win32'), { args: ['-s'], input: wrapped(escaped) });
  const single = String.raw`ls 'C:\Users'`;
  assert.deepEqual(getShellCommandInvocation(gitBash, single, 'win32'), { args: ['-c', single] });
  assert.deepEqual(getShellCommandInvocation(gitBash, escaped, 'linux'), { args: ['-c', escaped] });
  assert.deepEqual(getShellCommandInvocation({ shell: 'pwsh.exe', args: ['-Command'] }, escaped, 'win32'), { args: ['-Command', escaped] });
});

test('long Windows PowerShell and cmd invocations report the Windows limit', () => {
  for (const shell of ['pwsh.exe', 'powershell.exe', 'cmd.exe']) {
    assert.throws(() => getShellCommandInvocation({ shell, args: ['-Command'] }, longScript, 'win32'), /32,767 characters.*Git Bash/);
  }
});

test('Bash executes the planned stdin invocation', { skip: process.platform === 'win32' }, () => {
  const { args, input } = getShellCommandInvocation({ shell: 'bash', args: ['-c'] }, longScript, 'win32');
  const result = childProcess.spawnSync('bash', args, { input, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'from stdin');
});

test('directory-scoped Windows find globs match zero or more nested directories', async (t) => {
  if (!getToolPath('fd')) return t.skip('fd unavailable');
  const dir = fixture(t);
  mkdirSync(join(dir, 'src', 'nested', 'deep'), { recursive: true });
  for (const name of ['src/direct.ts', 'src/nested/deep/nested.ts', 'outside.ts']) writeFileSync(join(dir, name), '');
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  t.after(() => Object.defineProperty(process, 'platform', platform));
  const tool = createFindToolDefinition(dir);
  const run = (pattern, limit) => tool.execute('call', { pattern, limit }, undefined, undefined, { cwd: dir });
  const nested = await run('src/**/*.ts');
  assert.deepEqual(nested.content[0].text.split(String.fromCharCode(10)).sort(), ['src/direct.ts', 'src/nested/deep/nested.ts']);
  assert.equal((await run('src/*.ts')).content[0].text, 'src/direct.ts');
  assert.equal((await run('src/**/*.ts', 1)).details.resultLimitReached, 1);
});

test('grep line-end anchors match LF and CRLF files', async (t) => {
  if (!getToolPath('rg')) return t.skip('ripgrep unavailable');
  const dir = fixture(t);
  writeFileSync(join(dir, 'crlf.txt'), ['needle', 'needlex', ''].join(String.fromCharCode(13, 10)));
  writeFileSync(join(dir, 'lf.txt'), ['needle', 'needlex', ''].join(String.fromCharCode(10)));
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  t.after(() => Object.defineProperty(process, 'platform', platform));
  const result = await createGrepToolDefinition(dir).execute('call', { pattern: 'needle$' }, undefined, undefined, { cwd: dir });
  assert.match(result.content[0].text, /crlf\.txt/);
  assert.match(result.content[0].text, /\blf\.txt/);
  assert.doesNotMatch(result.content[0].text, /needlex/);
});

test('ZIP fallback quotes both paths inside one PowerShell command', () => {
  const args = getPowerShellExpandArchiveArgs(windowsPath('C:', 'A B', "it's.zip"), windowsPath('C:', 'A B', '$cache;dir'));
  assert.deepEqual(args.slice(0, -1), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command']);
  assert.equal(args.at(-1), `$ErrorActionPreference = 'Stop'; Expand-Archive -LiteralPath '${windowsPath('C:', 'A B', "it''s.zip")}' -DestinationPath '${windowsPath('C:', 'A B', '$cache;dir')}' -Force`);
});

test('concurrent first-use requests share one tool download and clean up staging', { skip: process.platform === 'win32' }, async (t) => {
  const dir = fixture(t);
  writeFileSync(join(dir, 'fd'), 'fixture binary');
  const archive = childProcess.spawnSync('tar', ['czf', '-', '-C', dir, 'fd']);
  if (archive.error?.code === 'ENOENT') return t.skip('tar unavailable');
  assert.equal(archive.status, 0, archive.stderr.toString());
  const spawnSync = childProcess.spawnSync;
  t.mock.method(childProcess, 'spawnSync', (command, ...args) => command === 'fd' || command === 'fdfind'
    ? { error: new Error('not installed') } : spawnSync(command, ...args));
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
  const oldOffline = process.env.PI_OFFLINE;
  process.env.PI_CODING_AGENT_DIR = dir;
  delete process.env.PI_OFFLINE;
  t.after(() => {
    if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
    if (oldOffline === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = oldOffline;
  });
  const { ensureTool } = await import('../core/coding-agent/src/utils/tools-manager.js?install-test');
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(String(url));
    return String(url).endsWith('/latest')
      ? new Response(null, { status: 302, headers: { Location: 'https://github.com/sharkdp/fd/releases/tag/v10.3.0' } })
      : new Response(archive.stdout);
  });
  const results = await Promise.all([ensureTool('fd'), ensureTool('fd')]);
  assert.deepEqual(results, [join(dir, 'bin', 'fd'), join(dir, 'bin', 'fd')]);
  assert.equal(urls.length, 2);
  assert.equal(readFileSync(results[0], 'utf8'), 'fixture binary');
  assert.deepEqual(readdirSync(join(dir, 'bin')), ['fd']);
});

test('exec launches a .cmd shim without opting into shell mode', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = fixture(t);
  const shim = join(dir, 'test tool.cmd');
  writeFileSync(shim, ['@echo off', 'echo shim ran', ''].join(String.fromCharCode(13, 10)));
  const result = await execCommand(shim, [], dir);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'shim ran');
});
