import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SessionStore } from '../desktop/session-store.mjs';
import { loadEntriesFromFile, SessionManager } from '../core/coding-agent/src/core/session-manager.js';

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'yunuspi-crash-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('a cut JSONL tail is retained byte for byte outside the transcript', t => {
  const directory = scratch(t), file = join(directory, 'session.jsonl');
  const prefix = Buffer.from([
    { type: 'session', version: 3, id: 'fixture' },
    { type: 'message', id: 'user', parentId: null, message: { role: 'user', content: 'Saved' } },
  ].map(entry => JSON.stringify(entry) + String.fromCharCode(10)).join(''));
  const cut = Buffer.concat([Buffer.from('{"type":"message","text":"'), Buffer.from([0xe2, 0x82])]);
  writeFileSync(file, Buffer.concat([prefix, cut]));
  assert.equal(loadEntriesFromFile(file).length, 2);
  assert.deepEqual(readFileSync(file), prefix);
  const artifacts = readdirSync(directory).filter(name => name.startsWith('session.jsonl.incomplete-'));
  assert.equal(artifacts.length, 1);
  assert.deepEqual(readFileSync(join(directory, artifacts[0])), cut);
  assert.equal(loadEntriesFromFile(file).length, 2);
});

test('reopening repairs an interrupted batch before later complete turns without rewriting history', t => {
  const file = join(scratch(t), 'session.jsonl');
  const user = content => ({ role: 'user', content });
  const call = id => ({ type: 'toolCall', id, name: 'fixtureTool', arguments: {} });
  const assistant = (...content) => ({ role: 'assistant', content, stopReason: 'toolUse', timestamp: 1 });
  const result = toolCallId => ({ role: 'toolResult', toolCallId, toolName: 'fixtureTool', content: [], isError: false });
  const messages = [
    user('first'), assistant(call('missing'), call('saved')), result('saved'),
    user('second'), assistant(call('second')), result('second'),
    user('third'), assistant(call('third')), result('third'),
  ];
  const entries = [{ type: 'session', version: 3, id: 'fixture' }, ...messages.map((message, i) => ({
    type: 'message', id: `entry-${i}`, parentId: i ? `entry-${i - 1}` : null, message,
  }))];
  const transcript = entries.map(entry => JSON.stringify(entry) + '\n').join('');
  writeFileSync(file, transcript);
  const reopened = () => SessionManager.open(file).buildSessionContext().messages;
  const context = reopened();
  assert.deepEqual(context.map(message => message.role === 'toolResult' ? message.toolCallId : message.role), [
    'user', 'assistant', 'missing', 'saved', 'user', 'assistant', 'second', 'user', 'assistant', 'third',
  ]);
  assert.equal(context[2].isError, true);
  assert.match(context[2].content[0].text, /outcome is unknown/);
  assert.deepEqual(context[3], result('saved'));
  assert.deepEqual(reopened(), context);
  assert.equal(readFileSync(file, 'utf8'), transcript);
});

test('a workspace reopens the same tabs, draft and interrupted turn across updates', t => {
  const directory = scratch(t);
  const first = new SessionStore(directory, { harnessVersion: '0.61.0' });
  const project = first.addProject(directory);
  const a = first.create(project.id), b = first.create(project.id);
  first.setDraft(a.id, 'Keep my draft');
  first.setTurnState(a.id, 'running');
  const second = new SessionStore(directory, { harnessVersion: '0.62.0' });
  assert.equal(second.snapshot().activeId, b.id);
  assert.deepEqual(second.snapshot().sessions.map(session => session.state), ['open', 'open']);
  assert.equal(second.session(a.id).turnState, 'interrupted');
  assert.equal(second.session(a.id).draft, 'Keep my draft');
  assert.equal(second.session(b.id).turnState, undefined);
  assert.deepEqual(second.session(a.id).versionTransition, { from: '0.61.0', to: '0.62.0' });
  assert.equal(second.session(a.id).harnessVersion, '0.62.0');
  // A later restart on the same version clears the one-shot update notice.
  const third = new SessionStore(directory, { harnessVersion: '0.62.0' });
  assert.equal(third.session(a.id).versionTransition, undefined);
  assert.equal(third.session(a.id).harnessVersion, '0.62.0');
});
