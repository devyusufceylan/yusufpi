import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkForUpdates, validateArchivePaths, stageUpdateFromGitHub, readInstalledVersion, writeDetachedUpdaterScript } from '../core/coding-agent/dist/core/updater.js';

const temp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'updater-test-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const response = (data, headers = {}) => ({ ok: true, status: 200, headers: { get: name => headers[name] ?? null }, text: async () => JSON.stringify(data) });
const current = 'a'.repeat(40), latest = 'b'.repeat(40);
const receipt = dir => fs.writeFileSync(path.join(dir, 'installation.json'), JSON.stringify({coreVersion:'1.0.0', sourceCommit:current}));

test('checks available and current updates and revalidates cached ETags', async t => {
  const dir = temp(t); receipt(dir);
  let requests = [];
  const fetchImpl = async (url, options) => { requests.push({url, options}); return url.includes('api.github.com') ? response({sha:latest, commit:{message:'update'}}, {etag:'"etag"'}) : response({version:'1.1.0'}); };
  let result = await checkForUpdates({agentDir:dir, fetchImpl});
  assert.equal(result.status, 'ok'); assert.equal(result.available, true); assert.equal(result.latestCommit, latest);
  requests = [];
  result = await checkForUpdates({agentDir:dir, force:true, fetchImpl:async (url, options) => { requests.push({url, options}); return {status:304, ok:false}; }});
  assert.equal(result.status, 'ok'); assert.equal(result.latestCommit, latest); assert.equal(result.available, true);
  assert.equal(requests[0].options.headers['If-None-Match'], '"etag"');
  fs.rmSync(path.join(dir, 'update-check.json'));
  result = await checkForUpdates({agentDir:dir, fetchImpl:async url => url.includes('api.github.com') ? response({sha:current}) : response({version:'1.0.0'})});
  assert.equal(result.status, 'ok'); assert.equal(result.available, false);
});

test('offline and network errors return safely', async t => {
  const dir = temp(t); const previous = process.env.PI_OFFLINE;
  t.after(() => { if (previous === undefined) delete process.env.PI_OFFLINE; else process.env.PI_OFFLINE = previous; });
  process.env.PI_OFFLINE = '1'; let called = false;
  const offline = await checkForUpdates({agentDir:dir, fetchImpl:async () => { called = true; }});
  assert.equal(offline.status, 'offline'); assert.equal(called, false);
  delete process.env.PI_OFFLINE;
  const failure = await checkForUpdates({agentDir:dir, fetchImpl:async () => { throw Error('network down'); }});
  assert.equal(failure.status, 'error'); assert.match(failure.error, /network down/);
});

test('archive paths reject traversal, absolute paths and null bytes', () => {
  const bad = ['../evil','a/../../evil','/etc/passwd','C:\\evil','\\windows\\win.ini','a\0b'];
  for (const entry of bad) assert.equal(validateArchivePaths([entry]).ok, false, entry);
  assert.equal(validateArchivePaths(['folder/file.txt', './folder/file', 'file']).ok, true);
});

test('oversized streamed archive is cancelled and removed', async t => {
  const dir = temp(t); let cancelled = false;
  const body = { async *[Symbol.asyncIterator]() { try { yield Buffer.alloc(4); yield Buffer.alloc(4); } finally { cancelled = true; } } };
  await assert.rejects(stageUpdateFromGitHub({sha:current,tmpDir:dir,maxArchiveBytes:5,fetchImpl:async () => ({ok:true,body})}), /larger than 5 bytes/);
  assert.deepEqual(fs.readdirSync(dir), []); assert.equal(cancelled, true);
});

test('FIFO receipt is treated as absent without blocking', {skip:process.platform === 'win32'}, t => {
  const dir = temp(t); const fifo = spawnSync('mkfifo', [path.join(dir,'installation.json')]);
  if (fifo.error?.code === 'ENOENT') return t.skip('mkfifo unavailable');
  assert.equal(fifo.status, 0, String(fifo.stderr));
  const probe = spawnSync(process.execPath, ['--input-type=module', '-e', `import {readInstalledVersion} from ${JSON.stringify(new URL('../core/coding-agent/dist/core/updater.js', import.meta.url).href)}; console.log(JSON.stringify(readInstalledVersion(process.argv[1])))`, dir], {encoding:'utf8',timeout:2000});
  assert.ifError(probe.error); assert.equal(probe.status, 0); assert.equal(JSON.parse(probe.stdout).exists, false);
});

test('installer dry-run accepts source metadata and rejects invalid commit', t => {
  const dir = temp(t);
  const run = sha => spawnSync(process.execPath, ['scripts/install.mjs','--target',path.join(dir,'install'),'--source-commit',sha,'--source-repo','owner/repo','--source-branch','feature/test'], {encoding:'utf8',timeout:30000});
  const valid = run(current); assert.ifError(valid.error); assert.equal(valid.status,0,valid.stderr);
  const invalid = run('not-a-sha'); assert.notEqual(invalid.status,0); assert.match(invalid.stderr,/--source-commit must be/);
});

test('detached updater is valid JavaScript outside target', t => {
  const dir = temp(t), target = path.join(dir,'target'), source = path.join(dir,'source');
  fs.mkdirSync(path.join(source,'scripts'), {recursive:true}); fs.writeFileSync(path.join(source,'scripts','install.mjs'),'');
  const script = writeDetachedUpdaterScript({targetDir:target,stagedSourceDir:source,sha:current});
  t.after(() => fs.rmSync(path.dirname(script), {recursive:true,force:true}));
  assert.ok(path.relative(target,script).startsWith('..')); assert.equal(path.extname(script),'.mjs');
  const check = spawnSync(process.execPath,['--check',script],{encoding:'utf8'}); assert.equal(check.status,0,check.stderr);
});
