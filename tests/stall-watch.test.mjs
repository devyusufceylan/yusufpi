import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.dirname);
const { stallThresholdMs, stallLine, formatSilence, watchStall } = await jiti.import('../agent/extensions/pi-background-tasks/src/core/stall-watch.ts');
const { BackgroundTaskRegistry } = await jiti.import('../agent/extensions/pi-background-tasks/src/core/registry.ts');
const { createCompletionNotifier } = await jiti.import('../agent/extensions/pi-background-tasks/src/core/completion-wake.ts');
async function stopTask(registry, task) {
  if (task.status !== 'running') return;
  const ended = new Promise(resolve => task.waiters.push(resolve));
  try { registry.requestKill(task, 'SIGKILL'); } catch { return; }
  await ended;
  await task.metadataWriteChain;
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('the threshold is ten minutes unless PI_BG_STALL_MIN says otherwise, and 0 switches it off', () => {
  assert.equal(stallThresholdMs({}), 600_000);
  assert.equal(stallThresholdMs({ PI_BG_STALL_MIN: '3' }), 180_000);
  assert.equal(stallThresholdMs({ PI_BG_STALL_MIN: '0.5' }), 30_000);
  assert.equal(stallThresholdMs({ PI_BG_STALL_MIN: '0' }), 0);
  assert.equal(stallThresholdMs({ PI_BG_STALL_MIN: 'soon' }), 600_000);
  assert.equal(stallThresholdMs({ PI_BG_STALL_MIN: '-4' }), 600_000);
  assert.equal(stallThresholdMs({ PI_BG_STALL_MIN: '99999' }), 24 * 60 * 60_000);
});

test('the note is one line that names the task, the silence and the three actions', () => {
  const line = stallLine('build', 'bg_1', 612_000);
  assert.equal(line.includes('\n'), false);
  assert.match(line, /"build" \(bg_1\) has written no output for 10 min and is still running/);
  assert.match(line, /check its output with bg_logs, stop it with bg_kill, or keep waiting/);
  assert.equal(formatSilence(45_000), '45 s');
  assert.equal(formatSilence(3 * 3_600_000), '3 h');
});

test('a silence is reported once; output that resumes can be reported again; stop ends the watch', async () => {
  let last = Date.now(), alive = true;
  const reports = [];
  const stop = watchStall({ thresholdMs: 60, lastOutputAt: () => last, active: () => alive, onStall: ms => reports.push(ms) });
  await sleep(200);
  assert.equal(reports.length, 1, 'one report for one silence, however long it lasts');
  assert.ok(reports[0] >= 60);
  last = Date.now();
  await sleep(40);
  assert.equal(reports.length, 1, 'fresh output restarts the clock');
  await sleep(150);
  assert.equal(reports.length, 2, 'a new silence is a new report');
  stop();
  last = Date.now() - 10_000;
  await sleep(150);
  assert.equal(reports.length, 2, 'a stopped watch stays quiet');
  alive = false;
});

test('a threshold of 0 watches nothing', async () => {
  const reports = [];
  watchStall({ thresholdMs: 0, lastOutputAt: () => 0, active: () => true, onStall: ms => reports.push(ms) })();
  await sleep(30);
  assert.deepEqual(reports, []);
});

test('a running task that goes silent wakes its parent once through the completion path, never killing it', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'yunuspi-stall-'));
  const sent = [];
  const registry = new BackgroundTaskRegistry({
    env: { ...process.env, PI_BG_DISABLE_PI_TELEMETRY: '0', PI_BG_STALL_MIN: '0.012' },
    spawn,
    sendCompletionNotification: (message, options) => sent.push({ message, options }),
  });
  const ctx = { cwd, sessionId: 'session-stall', modelRegistry: { getAll: () => [] } };
  const task = await registry.startTask(ctx, "printf 'hello\\n'; sleep 0.4; printf 'again\\n'; sleep 3", { toolCallId: 'stall', name: 'quiet job', notifyOnCompletion: true, triggerOnCompletion: true });
  t.after(async () => { await stopTask(registry, task); fs.rmSync(cwd, { recursive: true, force: true }); });
  await sleep(700);
  const stalls = () => sent.filter(entry => entry.message.customType === 'background-task-stall');
  assert.equal(stalls().length, 0, 'output within the threshold is not a stall');
  await sleep(800);
  assert.equal(stalls().length, 1, 'one note for the silence after the first output');
  assert.equal(task.status, 'running', 'the watch never stops the task');
  const { message, options } = stalls()[0];
  assert.match(message.content, /"quiet job"/);
  assert.equal(message.content.includes('\n'), false);
  assert.deepEqual(options, { deliverAs: 'followUp', triggerTurn: true });
  await sleep(1000);
  assert.equal(stalls().length, 1, 'the same silence is not reported twice');
});

test('a stall note is not sent for a task whose parent asked for no notifications', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'yunuspi-stall-quiet-'));
  const sent = [];
  const registry = new BackgroundTaskRegistry({
    env: { ...process.env, PI_BG_DISABLE_PI_TELEMETRY: '0', PI_BG_STALL_MIN: '0.001' },
    spawn,
    sendCompletionNotification: message => sent.push(message),
  });
  const task = await registry.startTask({ cwd, sessionId: 's', modelRegistry: { getAll: () => [] } }, 'sleep 2', { toolCallId: 'q', notifyOnCompletion: false });
  t.after(async () => { await stopTask(registry, task); fs.rmSync(cwd, { recursive: true, force: true }); });
  await sleep(500);
  assert.deepEqual(sent, []);
});

test('the wake for a stall names the stall, and completions keep their wording', async () => {
  const handlers = new Map(), woken = [];
  const pi = {
    on: (name, handler) => handlers.set(name, handler),
    sendMessage: (message, options) => {
      if (message.customType === 'background-completion-wake') { woken.push(message.content); options.onAccepted?.(); return Promise.resolve(); }
      options.onAccepted?.();
      return Promise.resolve();
    },
  };
  const ctx = { isIdle: () => true, signal: undefined, sessionManager: { getBranch: () => [] } };
  const notify = createCompletionNotifier(pi, () => ctx, { graceMs: 0 });
  handlers.get('session_start')({}, ctx);
  notify({ customType: 'background-task-stall', content: 'x', display: true, details: { id: 'bg_1' } }, { triggerTurn: true });
  await sleep(50);
  assert.equal(woken.length, 1);
  assert.match(woken[0], /^1 running background task\(s\) were reported silent above\./);
  assert.doesNotMatch(woken[0], /completion/);
  notify({ customType: 'background-task-notification', content: 'x', display: true, details: { id: 'bg_2' } }, { triggerTurn: true });
  await sleep(50);
  assert.equal(woken[1], '1 background task completion(s) were recorded above. Use their durable terminal results; do not rerun completed work.');
});
