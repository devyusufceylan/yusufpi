import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const root = path.resolve(import.meta.dirname, '..');
const agent = [path.join(root, 'agent'), path.resolve(root, '..'), path.resolve(root, '../..')]
  .find(dir => fs.existsSync(path.join(dir, 'extensions/lib/stall-core.ts')));
assert.ok(agent);
const {createLoopTracker} = await import(pathToFileURL(path.join(agent, 'extensions/lib/stall-core.ts')));

const bash = (command, text, {isError = true, exitCode = 1} = {}) => ({
  toolName: 'bash', input: {command}, isError,
  content: [{type: 'text', text}],
  details: {exitCode},
});
const other = {toolName: 'read', input: {path: 'x'}, isError: false, content: [{type: 'text', text: 'ok'}], details: {}};

test('three same failures with other calls between get the 3rd-failure notice', () => {
  const tracker = createLoopTracker();
  const fail = () => bash('pytest missing_a.py missing_b.py', "ERROR: file or directory not found\nCommand exited with code 4");
  assert.equal(tracker.failureNotice(fail()), undefined);
  tracker.failureNotice(other);
  assert.equal(tracker.failureNotice(fail()), undefined);
  tracker.failureNotice({...other, toolName: 'bash', input: {command: 'ls'}, isError: false, details: {exitCode: 0}});
  const notice = tracker.failureNotice(fail());
  assert.match(notice, /failed 3 times with the same output, not necessarily in a row/);
  assert.match(notice, /report the blocker/);
});

test('a non-digit output change restarts the count; digit-only changes do not', () => {
  const restarted = createLoopTracker();
  const fail = (text) => bash('npm test', text);
  restarted.failureNotice(fail('FAIL suite A'));
  restarted.failureNotice(fail('FAIL suite A'));
  assert.equal(restarted.failureNotice(fail('FAIL suite B')), undefined);
  assert.equal(restarted.failureNotice(fail('FAIL suite B')), undefined);
  assert.ok(restarted.failureNotice(fail('FAIL suite B')));

  const digits = createLoopTracker();
  digits.failureNotice(fail('took 12ms'));
  digits.failureNotice(fail('took 340.5ms'));
  assert.match(digits.failureNotice(fail('took 7ms')), /failed 3 times/);
});

test('a success of the same command clears it', () => {
  const tracker = createLoopTracker();
  const fail = () => bash('make build', 'error: missing target');
  tracker.failureNotice(fail());
  tracker.failureNotice(fail());
  tracker.failureNotice(bash('make build', 'ok', {isError: false, exitCode: 0}));
  assert.equal(tracker.failureNotice(fail()), undefined);
  assert.equal(tracker.failureNotice(fail()), undefined);
  assert.match(tracker.failureNotice(fail()), /failed 3 times/);
});

test('the failure map is capped at 64 keys and drops the oldest', () => {
  const tracker = createLoopTracker();
  tracker.failureNotice(bash('cmd 0', 'same'));
  tracker.failureNotice(bash('cmd 0', 'same'));
  for (let i = 1; i <= 64; i++) tracker.failureNotice(bash(`cmd ${i}`, 'same'));
  // cmd 0 was the oldest and is evicted, so its count starts over.
  assert.equal(tracker.failureNotice(bash('cmd 0', 'same')), undefined);
  tracker.failureNotice(bash('cmd 64', 'same'));
  assert.match(tracker.failureNotice(bash('cmd 64', 'same')), /failed 3 times/);
});

test('non-bash tools never count', () => {
  const tracker = createLoopTracker();
  for (let i = 0; i < 5; i++) assert.equal(tracker.failureNotice({...other, isError: true}), undefined);
  const fail = () => bash('go test ./...', 'FAIL');
  assert.equal(tracker.failureNotice(fail()), undefined);
  assert.equal(tracker.failureNotice(fail()), undefined);
  assert.match(tracker.failureNotice(fail()), /failed 3 times/);
});

test('the 3rd text has no quote, while the 6th and 10th quote the last output line', () => {
  const tracker = createLoopTracker();
  const long = `Traceback: boom ${'x'.repeat(300)}\n\nERROR: cannot open fixture\n`;
  const fail = () => bash('python3 check.py', long);
  const notices = [];
  for (let i = 1; i <= 12; i++) {
    const notice = tracker.failureNotice(fail());
    if (notice) notices.push([i, notice]);
  }
  assert.deepEqual(notices.map(([n]) => n), [3, 6, 10]);
  assert.doesNotMatch(notices[0][1], /Last output line/);
  for (const [, notice] of notices.slice(1)) {
    assert.match(notice, /Last output line: ERROR: cannot open fixture/);
  }
  assert.match(notices[0][1], /failed 3 times/);
  assert.match(notices[1][1], /failed 6 times/);
  assert.match(notices[2][1], /failed 10 times/);
});

test('a numeric exitCode failure counts even without isError', () => {
  const tracker = createLoopTracker();
  const fail = () => ({...bash('tsc --noEmit', 'error TS1'), isError: false});
  tracker.failureNotice(fail());
  tracker.failureNotice(fail());
  assert.match(tracker.failureNotice(fail()), /failed 3 times/);
});

test('passive status polls neither count', () => {
  const tracker = createLoopTracker();
  const poll = () => ({...bash('status check', 'waiting'), input: {command: 'status check', action: 'status'}});
  for (let i = 0; i < 5; i++) assert.equal(tracker.failureNotice(poll()), undefined);
  const fail = () => bash('status check', 'waiting');
  assert.equal(tracker.failureNotice(fail()), undefined);
  assert.equal(tracker.failureNotice(fail()), undefined);
  assert.match(tracker.failureNotice(fail()), /failed 3 times/);
});
