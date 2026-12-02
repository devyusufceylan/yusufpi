import test from 'node:test';
import assert from 'node:assert/strict';

const { default: register, innerTimeoutSeconds } = await import('../agent/extensions/managed-bash.ts');

test('a command that sets its own timeout is read for its length', () => {
  assert.equal(innerTimeoutSeconds('timeout 900 pytest -q'), 900);
  assert.equal(innerTimeoutSeconds('cd /x && timeout -s KILL 240 node --test a.mjs'), 240);
  assert.equal(innerTimeoutSeconds('FOO=1 timeout --signal=KILL 2m make'), 120);
  assert.equal(innerTimeoutSeconds('timeout 1h a; timeout 30 b'), 3630);
  assert.equal(innerTimeoutSeconds('timeout 0.5s x'), 0.5);
});

test('a kill-after window runs after the duration and counts toward the deadline', () => {
  assert.equal(innerTimeoutSeconds('timeout -k 5 100 sleep 200'), 105);
  assert.equal(innerTimeoutSeconds('timeout --kill-after=2m 30 make'), 150);
  assert.equal(innerTimeoutSeconds('timeout -s KILL --kill-after=10 60 job'), 70);
  assert.equal(innerTimeoutSeconds('timeout -k 1h --signal=INT 1h x'), 7200);
  assert.equal(innerTimeoutSeconds('timeout -k 5 10 a; timeout 20 b'), 35);
  assert.equal(innerTimeoutSeconds('timeout -k 5 0 never-times-out'), 0);
});

test('words that only look like a timeout call count for nothing', () => {
  assert.equal(innerTimeoutSeconds('echo timeout 5 is fine'), 0);
  assert.equal(innerTimeoutSeconds('grep -rn timeout 5 src'), 0);
  assert.equal(innerTimeoutSeconds('ls'), 0);
});

function bashCall(input) {
  const handlers = [];
  register({ registerTool() {}, on: (name, handler) => { if (name === 'tool_call') handlers.push(handler); } });
  const event = { toolName: 'bash', toolCallId: 'call-1', input };
  let verdict;
  for (const handler of handlers) verdict = handler(event) ?? verdict;
  return { event, verdict };
}

test('the foreground default follows the command own timeout, never shortens it', () => {
  assert.equal(bashCall({ command: 'timeout 900 pytest -q' }).event.input.timeout, 910);
  assert.equal(bashCall({ command: 'timeout 30 ls' }).event.input.timeout, 120);
  assert.equal(bashCall({ command: 'make' }).event.input.timeout, 120);
  assert.equal(bashCall({ command: 'timeout 900 pytest', timeout: 60 }).event.input.timeout, 60);
  assert.equal(bashCall({ command: 'timeout -k 60 900 pytest -q' }).event.input.timeout, 970);
});

test('a background flag on bash is still refused with the way to bg_run', () => {
  const { verdict } = bashCall({ command: 'sleep 400', run_in_background: true });
  assert.equal(verdict?.block, true);
  assert.match(verdict.reason, /bg_run/);
});
