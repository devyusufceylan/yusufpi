import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isConfiguredSkillPath, isWindowsSystemPath, scopeTooBroad,
  sensitiveExternalPath, windowsSystemDirectories,
} from '../agent/extensions/filesystem-safety.ts';
import { hasProtocolPrefix } from '../agent/extensions/lib/path-safety.ts';
import coordinate from '../agent/extensions/siblings.ts';

async function withWindowsPlatform(run) {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    return await run();
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
}

test('Windows sensitive segments match both separators and ignore case', () => {
  for (const file of [
    'C:\\Users\\user\\.SSH\\config', 'C:/Users/user/.GNUPG/keyring',
    'C:\\Users/user\\AUTH.JSON', 'C:\\Users\\user\\.Env.Local',
    'C:\\Users\\user\\Credentials.json', 'C:\\Users\\user\\secret.KEY',
  ]) assert.equal(sensitiveExternalPath(file, 'win32'), true, file);
  assert.equal(sensitiveExternalPath('C:\\Users\\user\\.ssh-notes\\readme', 'win32'), false);
  assert.equal(sensitiveExternalPath('/work/name\\.ssh\\readme', 'linux'), false);
  assert.equal(sensitiveExternalPath('/work/.ssh/readme', 'darwin'), true);
});

test('Windows system directories and bare drive roots are protected on their own drive', () => {
  const roots = windowsSystemDirectories({
    SystemRoot: 'C:/Windows/', ProgramFiles: 'D:/Programs',
    'ProgramFiles(x86)': 'D:/Programs (x86)', ProgramData: 'E:/Shared/Data',
  });
  for (const file of [
    'c:\\WINDOWS', 'c:\\WINDOWS\\system32\\file', 'd:/programs/file',
    'D:\\PROGRAMS (X86)\\file', 'e:/shared/data/file',
  ]) assert.equal(isWindowsSystemPath(file, false, roots), true, file);
  for (const file of ['C:/Windows.old/file', 'D:/Windows/file', 'D:/Programs-old/file']) {
    assert.equal(isWindowsSystemPath(file, false, roots), false, file);
  }
  assert.equal(isWindowsSystemPath('E:/Shared', true, roots), true);
  assert.equal(isWindowsSystemPath('E:/Shared', false, roots), false);
  assert.equal(isWindowsSystemPath('F:/', true, roots), false);
  assert.equal(scopeTooBroad('F:/', path.win32), true);
  assert.equal(scopeTooBroad('f:\\', path.win32), true);
  assert.equal(scopeTooBroad('F:/project', path.win32), false);
});

test('configured skill paths accept Windows absolute paths and home paths, not drive-relative paths', () => {
  for (const configured of ['D:\\skills', 'D:/skills', '~\\skills', '~/skills']) {
    assert.equal(isConfiguredSkillPath(configured, path.win32), true, configured);
  }
  for (const configured of ['D:skills', '../skills', 'skills']) {
    assert.equal(isConfiguredSkillPath(configured, path.win32), false, configured);
  }
  assert.equal(isConfiguredSkillPath('~\\skills', path.posix), false);
  assert.equal(isConfiguredSkillPath('/skills', path.posix), true);
});

test('local media paths exempt only absolute Windows drive paths from protocol rejection', () => {
  for (const file of ['c:\\clock.mov', 'Z:/clock.mov']) {
    assert.equal(hasProtocolPrefix(file, 'win32'), false, file);
    assert.equal(hasProtocolPrefix(file, 'linux'), true, file);
  }
  for (const file of ['C:clock.mov', 'file:///clock.mov', 'HTTP://example.invalid', 'concat:clock.mov', 'pipe:0']) {
    assert.equal(hasProtocolPrefix(file, 'win32'), true, file);
  }
  assert.equal(hasProtocolPrefix('assets/clock.mov', 'win32'), false);
});

test('Windows containment canonicalizes both root and file with the native API', async t => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'yunuspi-windows-paths-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'root');
  const file = path.join(root, 'file');
  const outside = path.join(scratch, 'outside');
  fs.mkdirSync(root);
  fs.writeFileSync(file, 'file');
  fs.writeFileSync(outside, 'outside');
  const native = fs.realpathSync.native;
  const nativeCalls = t.mock.method(fs.realpathSync, 'native', native);
  const safety = await withWindowsPlatform(() => import('../agent/extensions/lib/path-safety.ts?win32'));
  assert.equal(safety.realRoot(root), await fs.promises.realpath(root));
  assert.equal(safety.resolveWithinRoot(root, 'file'), await fs.promises.realpath(file));
  assert.equal(nativeCalls.mock.callCount(), 3);
  assert.throws(() => safety.resolveWithinRoot(root, outside), /must stay inside the workspace/);
});

test('Windows sessions discover peers and queue messages with synthetic permission bits', async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'yunuspi-windows-peers-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const directory = path.join(cwd, 'bridge');
  function session(sid) {
    const hooks = new Map();
    let tool;
    coordinate({
      on: (name, hook) => hooks.set(name, hook),
      registerTool: value => { tool = value; },
      appendEntry() {}, sendMessage() {},
    }, { directory });
    const ctx = { cwd, sessionManager: { getSessionId: () => sid, getBranch: () => [] } };
    return {
      fire: name => hooks.get(name)({}, ctx),
      execute: input => tool.execute('windows-paths', input, undefined, undefined, ctx),
    };
  }
  const sender = session('sender');
  const recipient = session('recipient');
  try {
    await sender.fire('session_start');
    await recipient.fire('session_start');
    if (process.platform !== 'win32') {
      const active = path.join(directory, 'active');
      for (const file of fs.readdirSync(active)) fs.chmodSync(path.join(active, file), 0o666);
      const inbox = path.join(directory, 'inbox');
      for (const entry of fs.readdirSync(inbox)) fs.chmodSync(path.join(inbox, entry), 0o777);
    }
    await withWindowsPlatform(async () => {
      const { details } = await sender.execute({ action: 'status' });
      const peer = details.peers.find(peer => peer.sid === 'recipient');
      assert.ok(peer?.bridgeEpoch);
      const sent = await sender.execute({
        action: 'send', to: peer.sid, recipientEpoch: peer.bridgeEpoch, message: 'A peer observation.',
      });
      assert.equal(sent.details.queued, true, sent.content[0].text);
    });
  } finally {
    await sender.fire('session_shutdown');
    await recipient.fire('session_shutdown');
  }
});
