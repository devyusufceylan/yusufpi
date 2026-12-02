// Stale-lock recovery on platforms without `flock`: a pid-owned gate directory
// serializes reclaimers. The platform is injected so Linux CI exercises it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const agent = [path.join(root, 'agent'), path.resolve(root, '..')].find(p => fs.existsSync(path.join(p, 'extensions/lib/catalog-cache-lock.ts')));
const { acquireCatalogCacheLock } = await import(pathToFileURL(path.join(agent, 'extensions/lib/catalog-cache-lock.ts')).href);
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid;
const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-lock-portable-'));
const leave = (cache, pid) => {
  fs.mkdirSync(`${cache}.lock`);
  fs.writeFileSync(path.join(`${cache}.lock`, 'owner'), `${JSON.stringify({ pid, token: 'dead' })}\n`);
};
const ownerOf = cache => JSON.parse(fs.readFileSync(path.join(`${cache}.lock`, 'owner'), 'utf8')).pid;

test('a lock left by a dead pid is reclaimed at once without flock', async () => {
  const dir = scratch(), cache = path.join(dir, 'catalog.json');
  try {
    leave(cache, deadPid());
    const started = performance.now();
    const release = await acquireCatalogCacheLock(cache, null, { platform: 'darwin' });
    assert.ok(performance.now() - started < 1000, 'recovery must not wait out the 5 s timeout');
    assert.equal(ownerOf(cache), process.pid);
    release();
    assert.equal(fs.existsSync(`${cache}.lock`), false);
    assert.deepEqual(fs.readdirSync(dir), [], 'no gate or retired directory is left behind');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a live owner is never reclaimed and a stale gate from a dead reclaimer is dropped', async () => {
  const dir = scratch(), cache = path.join(dir, 'catalog.json');
  try {
    leave(cache, process.pid);
    await assert.rejects(acquireCatalogCacheLock(cache, AbortSignal.timeout(200), { platform: 'win32' }), /abort|timeout/i);
    assert.equal(ownerOf(cache), process.pid);
    fs.rmSync(`${cache}.lock`, { recursive: true });

    leave(cache, deadPid());
    const gate = `${cache}.lock.gate`, holder = `${path.basename(cache)}.lock.gate-${deadPid()}-x`;
    fs.mkdirSync(gate);
    fs.writeFileSync(path.join(gate, holder), '');
    const release = await acquireCatalogCacheLock(cache, null, { platform: 'darwin' });
    assert.equal(ownerOf(cache), process.pid);
    release();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Linux without the flock command falls back to the gate', async () => {
  const dir = scratch(), cache = path.join(dir, 'catalog.json'), savedPath = process.env.PATH;
  try {
    leave(cache, deadPid());
    process.env.PATH = dir;
    const release = await acquireCatalogCacheLock(cache, null, { platform: 'linux' });
    process.env.PATH = savedPath;
    assert.equal(ownerOf(cache), process.pid);
    release();
  } finally { process.env.PATH = savedPath; fs.rmSync(dir, { recursive: true, force: true }); }
});
