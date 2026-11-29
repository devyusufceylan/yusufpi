// Final self-review: once per owner prompt, only after work, after the check gate, never in a child.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

process.env.PI_LOOK_GATE = '0';
const jiti = createJiti(import.meta.dirname);
const { createSelfReview, sharedSelfReview, SELF_REVIEW } = await jiti.import('../agent/extensions/lib/self-review.ts');
const { default: checkGate } = await jiti.import('../agent/extensions/check-gate.ts');

test('due after an edit or eight calls, given once, reset by a new prompt', () => {
  const r = createSelfReview();
  for (let i = 0; i < 7; i++) r.tool(false);
  assert.equal(r.take('settle'), false, 'seven look-ups are a plain question');
  r.tool(false);
  assert.equal(r.take('settle'), true);
  assert.equal(r.take('settle'), false, 'never twice for one prompt');
  r.newPrompt();
  assert.equal(r.take('settle'), false, 'a withdrawing prompt without new work owes nothing');
  r.tool(true);
  assert.equal(r.take('settle'), true);
});

test('a running goal is reviewed at its completion, not at a settle in between', () => {
  const r = createSelfReview();
  r.tool(true); r.goal(true);
  assert.equal(r.take('settle'), false);
  assert.equal(r.take('goal'), true);
  assert.equal(r.take('goal'), false);
  r.goal(false);
  assert.equal(r.take('settle'), false);
});

test('PI_SELF_REVIEW=0 turns it off', () => {
  const r = createSelfReview(); r.tool(true);
  process.env.PI_SELF_REVIEW = '0';
  try { assert.equal(r.take('settle'), false); } finally { delete process.env.PI_SELF_REVIEW; }
  assert.equal(r.take('settle'), true);
});

function session(child = false) {
  const handlers = new Map(), sent = [];
  const pi = { on: (n, f) => handlers.set(n, [...(handlers.get(n) ?? []), f]), events: { on() {} }, async sendMessage(m, o) { sent.push({ ...m, ...o }); } };
  const before = process.env.PI_SUBAGENT_CHILD;
  if (child) process.env.PI_SUBAGENT_CHILD = '1';
  try { checkGate(pi); } finally { if (before === undefined) delete process.env.PI_SUBAGENT_CHILD; else process.env.PI_SUBAGENT_CHILD = before; }
  const emit = async (n, e = {}) => { for (const f of handlers.get(n) ?? []) await f(e, { cwd: '/work', sessionManager: { getBranch: () => [], getSessionId: () => 's' } }); };
  return { emit, sent,
    prompt: (text, source = 'interactive') => emit('input', { text, source }),
    tool: (toolName, input, extra = {}) => emit('tool_result', { toolName, input, isError: false, content: [{ type: 'text', text: 'ok' }], ...extra }),
    finish: async (stopReason = 'stop', text = 'Done.') => { await emit('message_end', { message: { role: 'assistant', stopReason, content: [{ type: 'text', text }] } }); await emit('agent_settled'); } };
}

test('checked work gets one review, as one continuation', async () => {
  const s = session(); await s.emit('session_start');
  await s.prompt('change the notes');
  await s.tool('write', { path: 'a.md' });
  await s.finish();
  assert.deepEqual(s.sent.map(m => m.content), [SELF_REVIEW]);
  assert.equal(s.sent[0].triggerTurn, true);
  await s.prompt('continue', 'extension');
  await s.finish();
  assert.equal(s.sent.length, 1, 'the continuation itself is not a new prompt');
});

test('the check gate speaks first; the review waits for the next settle', async () => {
  const s = session(); await s.emit('session_start');
  await s.prompt('change the code');
  await s.tool('edit', { path: 'a.ts' });
  await s.finish();
  assert.equal(s.sent.length, 1);
  assert.notEqual(s.sent[0].content, SELF_REVIEW);
  await s.tool('bash', { command: 'npm test' }, { details: { exitCode: 0 } });
  await s.finish();
  assert.equal(s.sent.length, 2);
  assert.equal(s.sent[1].content, SELF_REVIEW);
});

test('questions, interrupted turns and children get none', async () => {
  const s = session(); await s.emit('session_start');
  await s.prompt('what does this do?');
  for (let i = 0; i < 4; i++) await s.tool('read', { path: 'a.ts' });
  await s.finish();
  await s.prompt('change it');
  await s.tool('write', { path: 'a.md' });
  await s.finish('aborted');
  assert.equal(s.sent.length, 0);
  sharedSelfReview().newPrompt();
  const c = session(true);
  await c.prompt('task'); await c.tool('write', { path: 'a.md' }); await c.finish();
  assert.equal(c.sent.length, 0);
});

test('a failed edit is no work', async () => {
  const s = session(); await s.emit('session_start');
  await s.prompt('change it');
  await s.tool('edit', { path: 'a.md' }, { isError: true });
  await s.finish();
  assert.equal(s.sent.length, 0);
});
