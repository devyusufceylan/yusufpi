import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { activePiProcesses } from '../agent/scripts/lib/active-core-processes.mjs';
import { acquireExclusive, acquireShared, liveSharedHolders } from '../agent/scripts/lib/session-lease.mjs';

const leaseModule = new URL('../agent/scripts/lib/session-lease.mjs', import.meta.url).href;

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yunuspi lease '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return { dir, lease: path.join(dir, 'logs', 'harness-session.lease') };
}

test('exclusive publishes its intent, then waits for existing shared callers', { timeout: 5000 }, async t => {
  const { dir, lease } = setup(t);
  const core = path.join(dir, 'runtime', 'core', 'coding-agent');
  const releaseShared = await acquireShared(dir);
  t.after(releaseShared);
  assert.deepEqual(liveSharedHolders(dir), [process.pid]);
  assert.deepEqual(activePiProcesses(core, { platform: 'win32', details: true }), [{ pid: process.pid, kind: 'session' }]);
  assert.deepEqual(activePiProcesses(core, { platform: 'win32' }), [process.pid]);
  let exclusiveEntered = false;
  const pending = acquireExclusive(dir, { timeoutMs: 1500 }).then(release => { exclusiveEntered = true; return release; });
  assert.equal(Number(fs.readFileSync(path.join(lease, 'exclusive'), 'utf8')), process.pid);
  await delay(100);
  assert.equal(exclusiveEntered, false);
  releaseShared();
  const release = await pending;
  assert.deepEqual(liveSharedHolders(dir), []);
  await release();
  await release();
  assert.deepEqual(fs.readdirSync(lease), []);
});

test('exclusive blocks a new shared holder and reports the wait once', { timeout: 5000 }, async t => {
  const { dir } = setup(t);
  const releaseExclusive = await acquireExclusive(dir);
  t.after(releaseExclusive);
  let waits = 0, sharedEntered = false;
  const pending = acquireShared(dir, { onWait: () => waits++ }).then(release => { sharedEntered = true; return release; });
  await delay(125);
  assert.equal(sharedEntered, false);
  assert.equal(waits, 1);
  assert.deepEqual(liveSharedHolders(dir), []);
  await releaseExclusive();
  const release = await pending;
  release();
  assert.equal(waits, 1);
});

test('competing exclusive acquisitions serialize without replacing the owner', { timeout: 5000 }, async t => {
  const { dir, lease } = setup(t);
  const releaseFirst = await acquireExclusive(dir);
  t.after(releaseFirst);
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { acquireExclusive } from ${JSON.stringify(leaseModule)};
    process.send('waiting');
    const release = await acquireExclusive(process.argv[1], { timeoutMs: 3000 });
    process.send('held');
    process.once('message', async () => { await release(); process.disconnect(); });
  `, dir], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const exited = once(child, 'exit');
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited; });
  assert.equal((await once(child, 'message'))[0], 'waiting');
  const acquired = once(child, 'message');
  await delay(100);
  assert.equal(Number(fs.readFileSync(path.join(lease, 'exclusive'), 'utf8')), process.pid);
  await releaseFirst();
  assert.equal((await acquired)[0], 'held');
  assert.equal(Number(fs.readFileSync(path.join(lease, 'exclusive'), 'utf8')), child.pid);
  child.send('release');
  assert.deepEqual(await exited, [0, null]);
  assert.deepEqual(fs.readdirSync(lease), []);
});

test('dead shared and exclusive markers are reaped', { timeout: 5000 }, async t => {
  const { dir, lease } = setup(t);
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { acquireShared } from ${JSON.stringify(leaseModule)};
    await acquireShared(process.argv[1]);
    process.send('held');
    process.on('message', () => {});
  `, dir], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const exited = once(child, 'exit');
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited; });
  assert.equal((await once(child, 'message'))[0], 'held');
  assert.deepEqual(liveSharedHolders(dir), [child.pid]);
  child.kill('SIGKILL');
  await exited;
  fs.writeFileSync(path.join(lease, 'exclusive'), `${child.pid}\n`, { flag: 'wx' });
  assert(fs.existsSync(path.join(lease, `shared-${child.pid}`)), 'forced termination should leave a stale shared marker');
  assert.deepEqual(liveSharedHolders(dir), []);
  assert(!fs.existsSync(path.join(lease, `shared-${child.pid}`)));
  const release = await acquireShared(dir);
  assert(!fs.existsSync(path.join(lease, 'exclusive')));
  release();
});

test('exclusive timeout shows the live shared PID and cleans up the failed lease', { timeout: 5000 }, async t => {
  const { dir, lease } = setup(t);
  const releaseShared = await acquireShared(dir);
  t.after(releaseShared);
  await assert.rejects(acquireExclusive(dir, { timeoutMs: 60 }), { message: `Timed out waiting for the YunusPi session lease; live PIDs: ${process.pid}` });
  assert(!fs.existsSync(path.join(lease, 'exclusive')));
  assert.deepEqual(liveSharedHolders(dir), [process.pid]);
});
