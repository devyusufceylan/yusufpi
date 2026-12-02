import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDiagnosticsLog } from '../desktop/diagnostics-log.mjs';

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yp-diag-'));
const lines = log => fs.readFileSync(log.path, 'utf8').trimEnd().split('\n');

test('each event is one tab-separated line with a timestamp and a kind', () => {
  const dir = scratch();
  const log = createDiagnosticsLog(dir, { now: () => new Date('2026-12-02T10:00:00Z') });
  log.write('render-process-gone', 'crashed, exit code 11');
  assert.deepEqual(lines(log), ['2026-12-02T10:00:00.000Z\trender-process-gone\tcrashed, exit code 11']);
  fs.rmSync(dir, { recursive: true });
});

test('keys, bearer tokens and the home folder never reach the file', () => {
  const dir = scratch();
  const fakeHome = ['', 'home', 'someone'].join('/');
  const log = createDiagnosticsLog(dir, { home: fakeHome });
  log.write('renderer-error', `fetch failed with sk-abcdefghijklmnop1234 at ${fakeHome}/project/app.js`);
  log.write('renderer-error', 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz');
  const text = fs.readFileSync(log.path, 'utf8');
  assert.doesNotMatch(text, /sk-abcdefghijklmnop1234|abcdefghijklmnopqrstuvwxyz|someone\/project/);
  assert.match(text, /~\/project\/app\.js/);
  fs.rmSync(dir, { recursive: true });
});

test('an error keeps its stack on one line and long details are cut', () => {
  const dir = scratch();
  const log = createDiagnosticsLog(dir);
  log.write('uncaught-exception', new Error('boom'));
  log.write('renderer-error', 'x'.repeat(5000));
  const [first, second] = lines(log);
  assert.match(first, /^\S+\tuncaught-exception\tError: boom \| /);
  assert.ok(second.split('\t')[2].length <= 2000);
  assert.equal(lines(log).length, 2);
  fs.rmSync(dir, { recursive: true });
});

test('the file turns over once it passes its size and keeps one older copy', () => {
  const dir = scratch();
  const log = createDiagnosticsLog(dir, { maxBytes: 400 });
  for (let index = 0; index < 30; index++) log.write('tick', `line ${index} ${'.'.repeat(40)}`);
  assert.ok(fs.existsSync(`${log.path}.1`));
  assert.ok(fs.statSync(log.path).size < 800);
  assert.ok(!fs.existsSync(`${log.path}.2`));
  assert.match(lines(log).at(-1), /line 29/);
  fs.rmSync(dir, { recursive: true });
});

test('the file is private to its owner', { skip: process.platform === 'win32' }, () => {
  const dir = scratch();
  const log = createDiagnosticsLog(path.join(dir, 'nested'));
  log.write('start', 'ok');
  assert.equal(fs.statSync(log.path).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(log.path)).mode & 0o777, 0o700);
  fs.rmSync(dir, { recursive: true });
});

test('a folder that cannot be written is ignored, never thrown', () => {
  const dir = scratch();
  const blocker = path.join(dir, 'file');
  fs.writeFileSync(blocker, 'not a folder');
  const log = createDiagnosticsLog(path.join(blocker, 'inside'));
  assert.doesNotThrow(() => log.write('start', 'ok'));
  fs.rmSync(dir, { recursive: true });
});
