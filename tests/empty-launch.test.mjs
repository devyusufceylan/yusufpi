import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyLaunchHint } from '../core/coding-agent/src/cli/empty-launch.js';

test('a terminal launch with flags and no prompt says what to run', () => {
  const hint = emptyLaunchHint({ appMode: 'print', hasPrompt: false, stdinIsTTY: true });
  assert.match(hint, /no prompt/);
  assert.match(hint, /yunuspi -p/);
  assert.match(hint, /--mode rpc/);
});

test('a prompt, piped input or a structured mode is left alone', () => {
  assert.equal(emptyLaunchHint({ appMode: 'print', hasPrompt: true, stdinIsTTY: true }), undefined);
  assert.equal(emptyLaunchHint({ appMode: 'print', hasPrompt: false, stdinIsTTY: false }), undefined);
  assert.equal(emptyLaunchHint({ appMode: 'json', hasPrompt: false, stdinIsTTY: true }), undefined);
  assert.equal(emptyLaunchHint({ appMode: 'rpc', hasPrompt: false, stdinIsTTY: true }), undefined);
});
