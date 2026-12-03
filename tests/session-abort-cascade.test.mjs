import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once, EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createJiti } from 'jiti';
import { AgentSession } from '../core/coding-agent/src/core/agent-session.js';
import { trackDetachedChildPid } from '../core/coding-agent/src/utils/shell.js';

const jiti = createJiti(import.meta.dirname);
const { default: registerBackground } = await jiti.import('../agent/extensions/pi-background-tasks/src/extension.ts');
const { trackSessionChild, stopSessionChildren, withSessionSignal } = await jiti.import('../agent/extensions/pi-subagents/src/runs/shared/session-children.ts');
const { stopAllSessionRuns } = await jiti.import('../agent/extensions/pi-subagents/src/runs/foreground/async-stop-action.ts');

test('abort coalesces callers, stops the turn and bash, emits once, and kills tracked children', async t => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: process.platform !== 'win32', stdio: 'ignore' });
  t.after(() => { try { process.kill(child.pid, 'SIGKILL'); } catch {} });
  await once(child, 'spawn');
  const exited = once(child, 'exit');
  trackDetachedChildPid(child.pid);
  const calls = [], gate = Promise.withResolvers();
  const session = Object.assign(Object.create(AgentSession.prototype), {
    _abortPendingInputPreflights: () => calls.push('preflight'), abortRetry: () => calls.push('retry'),
    abortCompaction: () => calls.push('compaction'), abortBranchSummary: () => calls.push('branch'),
    abortBash: () => calls.push('bash'), agent: { abort: () => calls.push('agent') },
    _extensionRunner: { hasHandlers: () => true, emit: async event => { calls.push(event); await gate.promise; } },
    waitForIdle: async () => calls.push('idle'),
  });
  const a = session.abort({ reason: 'test' }), b = session.abort();
  assert.equal(a, b);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.slice(0, 6), ['preflight', 'retry', 'compaction', 'branch', 'bash', 'agent']);
  assert.deepEqual(calls[6], { type: 'session_abort', reason: 'test' });
  gate.resolve(); await a; await exited;
  assert.equal(calls.at(-1), 'idle');
  await session.abort(); assert.equal(calls.filter(x => x === 'bash').length, 2);
});

test('subagent stop targets current session and leaves state available for new runs', () => {
  const deliveries = [], controllers = new Map();
  const state = { asyncJobs: new Map(), fleetJobs: new Map(), workflowControllers: controllers };
  const add = (id, sessionId) => { state.asyncJobs.set(id, { asyncId: id, asyncDir: id, sessionId }); controllers.set(id, new AbortController()); };
  add('old', 'one'); add('other', 'two');
  const io = { reconcile: dir => ({ status: { sessionId: dir === 'other' ? 'two' : 'one', state: 'running', runId: dir } }), deliver: req => deliveries.push(req.asyncDir) };
  assert.deepEqual(stopAllSessionRuns(state, 'one', undefined, io).stopped, ['old']);
  assert.equal(controllers.get('old').signal.aborted, true); assert.equal(controllers.get('other').signal.aborted, false);
  add('new', 'one'); assert.ok(stopAllSessionRuns(state, 'one', undefined, io).stopped.includes('new'));
});

test('session-owned foreground children stop without touching another session and a new run works', async t => {
  const children = [];
  const start = async session => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: process.platform !== 'win32', stdio: 'ignore' });
    children.push(child); await once(child, 'spawn'); trackSessionChild(session, child); return child;
  };
  t.after(async () => { await Promise.all(['one', 'two'].map(stopSessionChildren)); });
  const first = await start('one'), other = await start('two');
  const exit = once(first, 'exit');
  const controller = new AbortController();
  const running = withSessionSignal('one', controller.signal, signal => new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })));
  await stopSessionChildren('one'); await running; await exit;
  assert.equal(other.exitCode, null); assert.equal(other.signalCode, null);
  const next = await start('one'); const nextExit = once(next, 'exit');
  await stopSessionChildren('one'); await nextExit;
});

test('background session abort stops a running task and permits another', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'abort-cascade-'));
  const hooks = new Map(), tools = new Map(), bus = new EventEmitter();
  const ctx = { cwd, hasUI: false, modelRegistry: { getAll: () => [] }, sessionManager: { getSessionId: () => 'abort-fixture', getBranch: () => [], getEntries: () => [] }, isIdle: () => true };
  registerBackground({ events: { on: (n, f) => { bus.on(n, f); return () => bus.off(n, f); }, emit: (n, v) => bus.emit(n, v) }, on: (n, f) => { const a = hooks.get(n) ?? []; a.push(f); hooks.set(n, a); }, registerTool: x => tools.set(x.name, x), registerMessageRenderer() {}, registerCommand() {}, registerShortcut() {}, sendMessage() {} });
  const emit = async name => { for (const fn of hooks.get(name) ?? []) await fn({ type: name }, ctx); };
  t.after(async () => { await emit('session_shutdown'); process.once('beforeExit', () => fs.rmSync(cwd, { recursive: true, force: true })); });
  await emit('session_start');
  const run = (id, command) => tools.get('bg_run').execute(id, { command, name: id, isAgent: false, notifyOnCompletion: false }, undefined, undefined, ctx);
  const first = await run('first', 'sleep 30');
  await emit('session_abort');
  const status = await tools.get('bg_status').execute('status', { taskId: first.details.task.id });
  assert.notEqual(status.details.tasks[0].status, 'running');
  const second = await run('second', 'sleep 30');
  assert.ok(second.details.task.id); await emit('session_abort');
});

test('session abort kills a detached child and its sleep descendant', { skip: process.platform === 'win32', timeout: 8000 }, async t => {
  const child = spawn(process.execPath, ['-e', `const {spawn}=require('node:child_process'); const c=spawn('sleep',['30'],{stdio:'ignore'}); c.on('spawn',()=>console.log(c.pid)); setInterval(()=>{},1000);`], {detached:true, stdio:['ignore','pipe','ignore']});
  let grandchild;
  t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} if (grandchild) { try { process.kill(grandchild, 'SIGKILL'); } catch {} } });
  const [data] = await once(child.stdout, 'data'); grandchild = Number(String(data).trim());
  assert.ok(Number.isSafeInteger(grandchild) && grandchild > 0);
  process.kill(grandchild, 0);
  const exited = once(child, 'exit'); trackDetachedChildPid(child.pid);
  const session = Object.assign(Object.create(AgentSession.prototype), {
    _abortPendingInputPreflights() {}, abortRetry() {}, abortCompaction() {}, abortBranchSummary() {}, abortBash() {}, agent: { abort() {} },
    _extensionRunner: { hasHandlers: () => true, emit: async () => {} }, waitForIdle: async () => {},
  });
  await session.abort({reason:'test'}); await exited;
  // A killed orphan may briefly remain a zombie until its parent reaps it.
  const deadline = Date.now() + 3000;
  let running = true;
  while (Date.now() < deadline) {
    try {
      process.kill(grandchild, 0);
      if (process.platform === 'linux') {
        try { if (fs.readFileSync(`/proc/${grandchild}/stat`, 'utf8').match(/^\d+ \(.*\) Z /)) { running = false; break; } } catch (e) { if (e.code === 'ENOENT') { running = false; break; } throw e; }
      }
    } catch (e) { if (e.code === 'ESRCH') { running = false; break; } throw e; }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(running, false, 'sleep descendant survived session abort');
});
