import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { pythonModuleHint } = await import('../agent/extensions/managed-bash.ts');

function binDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-pyhint-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function executable(dir, name, mode = 0o755) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, '#!/bin/sh\n');
  fs.chmodSync(file, mode);
  return file;
}

test('a module installed as a command is named with its path', (t) => {
  const dir = binDir(t);
  const ruff = executable(dir, 'ruff');
  const note = pythonModuleHint('python3 -m ruff check .', "No module named 'ruff'", dir);
  assert.ok(note.includes(`installed as a command: ${ruff}.`));
  assert.match(note, /Run `ruff …` directly instead of `python -m ruff`\./);
});

test('an underscore module is found through its hyphenated command', (t) => {
  const dir = binDir(t);
  const hyp = executable(dir, 'my-tool');
  const note = pythonModuleHint('python3.12 -m my_tool run', 'No module named my_tool', dir);
  assert.ok(note.includes(`installed as a command: ${hyp}.`));
  assert.match(note, /Run `my-tool …` directly instead of `python -m my_tool`\./);
});

test('a plain `python -m` command is recognized', (t) => {
  const dir = binDir(t);
  executable(dir, 'ruff');
  assert.ok(pythonModuleHint('python -m ruff', "No module named 'ruff'", dir));
});

test('nothing is said when the command is not installed', (t) => {
  const dir = binDir(t);
  assert.equal(pythonModuleHint('python3 -m ruff check .', "No module named 'ruff'", dir), undefined);
});

test('a command without -m is ignored', (t) => {
  const dir = binDir(t);
  executable(dir, 'ruff');
  assert.equal(pythonModuleHint('ruff check .', "No module named 'ruff'", dir), undefined);
});

test('a module that is not the one in the command is ignored', (t) => {
  const dir = binDir(t);
  executable(dir, 'ruff');
  assert.equal(pythonModuleHint('python3 -m other', "No module named 'ruff'", dir), undefined);
});

test('output without the missing-module error is ignored', (t) => {
  const dir = binDir(t);
  executable(dir, 'ruff');
  assert.equal(pythonModuleHint('python3 -m ruff', 'all checks passed', dir), undefined);
});

test('a file without the executable bit is not a command', (t) => {
  const dir = binDir(t);
  executable(dir, 'ruff', 0o644);
  assert.equal(pythonModuleHint('python3 -m ruff', "No module named 'ruff'", dir), undefined);
});

test('an empty or missing PATH says nothing', () => {
  assert.equal(pythonModuleHint('python3 -m ruff', "No module named 'ruff'", undefined), undefined);
  assert.equal(pythonModuleHint('python3 -m ruff', "No module named 'ruff'", ''), undefined);
});
