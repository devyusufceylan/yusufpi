import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.dirname);
const {
  STALE_AFTER_MS, QUIET_AFTER_MS, STALE_REPEAT_MS, LOAD_REPEAT_MS,
  shellWatchEnabled, isStaleJob, staleJobNote, isHeavyCommand, isLoadHigh, loadGuardNote,
  resolveLoad, createShellWatch,
} = await jiti.import('../agent/extensions/lib/shell-watch.ts');
const managedBash = await jiti.import('../agent/extensions/managed-bash.ts');

const MIN = 60_000;
const NOW = 100 * MIN;
const job = (over = {}) => ({
  id: 'abc123', command: 'sleep 999', state: 'running',
  startedAt: NOW - 20 * MIN, lastOutputAt: NOW - 10 * MIN, ...over,
});

test('stale threshold holds just under and at ten minutes running and five quiet', () => {
  const run = (ran, quiet) => isStaleJob(job({ startedAt: NOW - ran, lastOutputAt: NOW - quiet }), NOW);
  assert.equal(run(STALE_AFTER_MS - 1, QUIET_AFTER_MS), false, 'one ms short of ten minutes is not stale');
  assert.equal(run(STALE_AFTER_MS, QUIET_AFTER_MS - 1), false, 'one ms short of five quiet minutes is not stale');
  assert.equal(run(STALE_AFTER_MS, QUIET_AFTER_MS), true, 'exactly ten minutes and five quiet is stale');
  assert.equal(isStaleJob(job({ state: 'completed' }), NOW), false, 'a finished job is never stale');
});

test('the stale line is exactly the designed sentence, and a secret in the command is masked', () => {
  const secret = ['sk', 'ant', 'A'.repeat(24)].join('-');
  const text = staleJobNote(job({
    id: 'f00d01', command: `${secret} npm test -- --watch`, startedAt: NOW - 12 * MIN, lastOutputAt: NOW - 6 * MIN,
  }), NOW, {});
  assert.match(text, /^\[managed bash\] job f00d01 \(.*\): running 12 min, no new output for 6 min\. Look at its log once; stop it if it hangs, or leave it if it is known to be quiet\.$/);
  assert.ok(!text.includes(secret), 'the credential must not reach the tool result');
  assert.match(text, /\[redacted\]/, 'the credential is replaced, not dropped');
});

test('a stale job is mentioned once per fifteen minutes, also across watch instances sharing the job id', () => {
  const watch = createShellWatch();
  const stale = job();
  assert.equal(watch.staleNotes({ now: NOW, jobs: [stale] }).length, 1);
  assert.deepEqual(watch.staleNotes({ now: NOW + STALE_REPEAT_MS - 1, jobs: [stale] }), [], 'just under the window is silent');
  assert.equal(watch.staleNotes({ now: NOW + STALE_REPEAT_MS, jobs: [stale] }).length, 1, 'at the window it speaks again');
});

test('a job the model just inspected is not mentioned back, and is not consumed by that call', () => {
  const watch = createShellWatch();
  const a = job({ id: 'aaaaaa' });
  const b = job({ id: 'bbbbbb' });
  const notes = watch.staleNotes({ now: NOW, jobs: [a, b], askedJobIds: ['aaaaaa'] });
  assert.equal(notes.length, 1);
  assert.match(notes[0], /job bbbbbb/);
  assert.equal(watch.staleNotes({ now: NOW + 1, jobs: [a], askedJobIds: [] }).length, 1, 'the skipped job was not marked as told');
});

test('load guard holds just under and at twice the cores, and says nothing when loadavg is unsupported', () => {
  assert.equal(isLoadHigh(2 * 12 - 0.1, 12), false);
  assert.equal(isLoadHigh(2 * 12, 12), true);
  assert.equal(isLoadHigh(0, 12), false, 'platforms without loadavg report 0');
  assert.equal(isLoadHigh(-1, 12), false);
  assert.equal(loadGuardNote(2 * 12, 12), '[managed bash] machine load is 24 on 12 cores: run one heavy job at a time (nice -n 10) and bound it.');
  assert.equal(loadGuardNote(23.9, 12), undefined);
});

test('load is sampled once per session per ten minutes', () => {
  const watch = createShellWatch();
  const ask = (now, sessionKey = 's1') => watch.loadNote({ now, load: 30, cores: 12, sessionKey });
  assert.ok(ask(NOW));
  assert.equal(ask(NOW + LOAD_REPEAT_MS - 1), undefined);
  assert.ok(ask(NOW + LOAD_REPEAT_MS));
  assert.ok(ask(NOW + LOAD_REPEAT_MS, 's2'), 'another session has its own window');
});

test('a throwing load reader is silent and never throws', () => {
  const boom = () => { throw new Error('loadavg unavailable'); };
  assert.equal(resolveLoad(boom), undefined);
  assert.equal(isLoadHigh(boom, 12), false);
  assert.equal(loadGuardNote(boom, 12), undefined);
  const watch = createShellWatch();
  assert.equal(watch.loadNote({ now: NOW, load: boom, cores: 12, sessionKey: 's' }), undefined);
});

test('heavy commands are judged by command words, never by text inside quotes', () => {
  for (const command of [
    'npm test', 'npm run build', 'pnpm test', 'yarn run build',
    'node --test tests/x.test.mjs', 'pytest -q', 'tsc --noEmit',
    'vite build', 'webpack --mode production', 'next build',
    'cargo build', 'cargo test', 'go test ./...', 'mvn test', './gradlew build',
    'ffmpeg -i a.mp4 b.mp4', 'blender -b scene.blend', 'npx remotion render',
    'docker build -t app .', 'sudo nice -n 10 npm test', 'timeout 600 npm run build',
    'echo hi; npm test', 'echo hi && ffmpeg -i a b',
  ]) assert.equal(isHeavyCommand(command), true, command);
  for (const command of [
    'echo npm test', 'echo "npm test"', 'grep "ffmpeg" build.log', "printf 'npm run build\\n'",
    'npm run lint', 'node app.js', 'vite', 'next dev', 'docker run app',
    'git commit -m "npm test"', '',
  ]) assert.equal(isHeavyCommand(command), false, command);
});

test('PI_SHELL_WATCH=0 turns both notes off', () => {
  assert.equal(shellWatchEnabled({ PI_SHELL_WATCH: '0' }), false);
  assert.equal(shellWatchEnabled({ PI_SHELL_WATCH: '1' }), true);
  assert.equal(shellWatchEnabled({}), true);
});

test('the extension appends the stale line to a real bash result, and stays quiet when switched off', { timeout: 30_000 }, async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-watch-'));
  const handlers = new Map();
  const pi = {
    on(name, fn) { handlers.set(name, [...(handlers.get(name) ?? []), fn]); },
    registerTool() {},
  };
  const emit = async (name, payload, ctx) => {
    const out = [];
    for (const fn of handlers.get(name) ?? []) {
      const result = await fn(payload, ctx);
      if (result !== undefined) out.push(result);
    }
    return out;
  };
  const ctx = { cwd: scratch, sessionManager: { getSessionId: () => 'shell-watch-session' } };
  const realNow = Date.now;
  const base = 1_000_000_000_000;
  const bashResult = (id, command) => ({
    toolName: 'bash', toolCallId: id, input: { command }, content: [{ type: 'text', text: 'ok' }], isError: false,
  });
  const saved = process.env.PI_SHELL_WATCH;
  delete process.env.PI_SHELL_WATCH;
  try {
    managedBash.default(pi);
    Date.now = () => base;
    // A real managed job that detaches at once and stays quiet.
    await managedBash.runManagedCommand('sleep 30', scratch, 60, undefined, 10);
    Date.now = () => base + 11 * MIN;

    const [annotated] = await emit('tool_result', bashResult('call-1', 'echo ok'), ctx);
    assert.ok(annotated, 'the enabled watch must annotate the result');
    assert.equal(annotated.content[0].text, 'ok', 'the original result text stays first and unchanged');
    assert.match(annotated.content.at(-1).text, /^\[managed bash\] job [0-9a-z]+ \(sleep 30\): running 11 min, no new output for 11 min\./);

    process.env.PI_SHELL_WATCH = '0';
    Date.now = () => base + 12 * MIN;
    assert.deepEqual(await emit('tool_result', bashResult('call-2', 'echo ok'), ctx), [], 'the switch suppresses the note');
  } finally {
    Date.now = realNow;
    if (saved === undefined) delete process.env.PI_SHELL_WATCH;
    else process.env.PI_SHELL_WATCH = saved;
    try { await emit('session_shutdown', {}, ctx); } catch { /* no job left */ }
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
