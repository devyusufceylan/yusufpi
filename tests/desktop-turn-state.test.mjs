import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SessionStore } from '../desktop/session-store.mjs';

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'yunuspi-turn-state-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
const saved = directory => JSON.parse(readFileSync(join(directory, 'workspace.json'), 'utf8'));

test('a running turn is marked interrupted on restart even when no version is given', t => {
  const directory = scratch(t);
  const first = new SessionStore(directory);
  const session = first.create(first.addProject(directory).id);
  first.setTurnState(session.id, 'running');
  const second = new SessionStore(directory);
  assert.equal(second.session(session.id).turnState, 'interrupted');
  assert.equal(second.session(session.id).versionTransition, undefined);
  assert.equal(saved(directory).sessions[0].turnState, 'interrupted');
});

test('steady typing reaches disk within two seconds of the first unsaved edit', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const directory = scratch(t);
  const store = new SessionStore(directory);
  const session = store.create(store.addProject(directory).id);
  // A keystroke every 200 ms never lets the 300 ms pause elapse.
  for (let typed = 1; typed <= 10; typed++) {
    store.setDraft(session.id, 'x'.repeat(typed));
    t.mock.timers.tick(200);
  }
  assert.equal(saved(directory).sessions[0].draft.length >= 9, true);
  store.setDraft(session.id, 'x'.repeat(11));
  t.mock.timers.tick(300);
  assert.equal(saved(directory).sessions[0].draft, 'x'.repeat(11));
});
