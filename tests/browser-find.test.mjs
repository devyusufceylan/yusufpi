import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { validateToolArguments } from '../core/ai/src/utils/validation.js';
import { registerBrowserSession } from '../agent/extensions/lib/browser-session.ts';

function fixtureTool() {
  let tool;
  const hooks = {};
  registerBrowserSession({ registerTool: value => tool = value, on: (name, fn) => hooks[name] = fn });
  return { tool, hooks };
}

test('find schema requires a query and limits matches without changing read', () => {
  const { tool } = fixtureTool();
  const validate = args => validateToolArguments(tool, { name: tool.name, arguments: args });
  assert.equal(validate({ action: 'find', query: 'sign in', limit: 10 }).limit, 10);
  assert.equal(validate({ action: 'find', query: 'a'.repeat(200) }).query.length, 200);
  for (const query of [undefined, '', 'a'.repeat(201), 'a'.repeat(300)]) {
    assert.throws(() => validate({ action: 'find', ...(query === undefined ? {} : { query }) }), /Validation failed/);
  }
  assert.throws(() => validate({ action: 'find', query: 'sign in', limit: 11 }), /Validation failed/);
  assert.equal(validate({ action: 'read', query: 'a'.repeat(256) }).query.length, 256);
});

test('Chromium find ranks controls and produces actionable snapshot refs', { timeout: 90000 }, async t => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-find-test-'));
  const { tool, hooks } = fixtureTool();
  t.after(async () => {
    await hooks.session_shutdown();
    await fs.rm(cwd, { recursive: true, force: true });
  });
  await fs.writeFile(path.join(cwd, 'index.html'), `<!doctype html><meta charset=utf-8>
    <button hidden>Sign in</button><button disabled>Sign in</button>
    <a href='#other'>Sign in with Google</a><button id=submit>Sign in</button>
    <input type=email placeholder='Email address'><button>Giriş Yap</button>
    <button hidden>Backup access</button><output></output>
    <iframe id=embedded srcdoc='<button>Frame control</button>'></iframe>
    <script>document.querySelector('#submit').onclick = () => { document.querySelector('output').textContent = 'Clicked sign in'; };</script>`);
  let session;
  const execute = p => tool.execute('fixture', { session, ...p }, undefined, undefined, { cwd });
  const call = async p => {
    const reply = (await execute(p)).details;
    assert.equal(reply.ok, true, JSON.stringify(reply));
    return reply;
  };
  let opened;
  try { opened = await execute({ action: 'open', url: 'index.html' }); }
  catch (error) {
    if (process.env.PI_BROWSER_REQUIRE === '1') throw error;
    t.skip('Chromium unavailable; set PI_BROWSER_REQUIRE=1 to require it');
    return;
  }
  assert.equal(opened.details.ok, true, JSON.stringify(opened.details));
  session = opened.details.session;
  const find = (query, extra) => call({ action: 'find', query, ...extra });
  const found = await find('sign in', { tab: opened.details.tab });
  assert.deepEqual(found.matches.map(({ name, role, enabled, visible }) => [name, role, enabled, visible]), [
    ['Sign in', 'button', true, true], ['Sign in with Google', 'link', true, true], ['Sign in', 'button', false, true],
  ]);
  assert.equal(found.lease.actionsRemaining, opened.details.lease.actionsRemaining);
  assert.ok(found.matches[0].bounds.width > 0);
  // Snapshot refs remain valid after a subsequent find call, and find refs stay actionable too.
  const snap = await call({ action: 'snapshot', tab: opened.details.tab });
  const snapSubmit = snap.targets.find(el => el.name === 'Sign in' && !el.disabled);
  assert.ok(snapSubmit?.ref, 'snapshot should include enabled Sign in button');
  await find('email field', { role: 'textbox' });
  await call({ action: 'click', ref: snapSubmit.ref });
  assert.match((await call({ action: 'read' })).reading.text, /Clicked sign in/);
  assert.deepEqual((await find('sign in', { role: 'link' })).matches.map(row => row.name), ['Sign in with Google']);
  assert.deepEqual((await find('sign in button', { limit: 1 })).matches.map(row => row.name), ['Sign in']);
  assert.equal((await find('email field', { role: 'textbox' })).matches[0].name, 'Email address');
  assert.equal((await find('email textbox')).matches[0].name, 'Email address');
  assert.equal((await find('giris')).matches[0].name, 'Giriş Yap');
  const hidden = (await find('backup access')).matches[0];
  assert.equal(hidden.visible, false);
  assert.equal((await call({ action: 'verify', ref: hidden.ref, state: 'hidden' })).verification.matches, true);
  const missing = await find('sign in unicorn');
  assert.deepEqual(missing.matches, []);
  const [lead, closest] = missing.message.split(': ');
  assert.equal(lead, 'Nothing matched; closest names');
  const names = JSON.parse('[' + closest.slice(0, -1) + ']');
  assert.equal(names.length, 3);
  assert.deepEqual(names.slice(0, 2).sort(), ['Sign in', 'Sign in with Google']);
  const frame = (await find('frame control', { frame: '#embedded' })).matches[0];
  await call({ action: 'click', ref: frame.ref });
  const batch = await execute({ action: 'batch', steps: [{ action: 'find', query: 'sign in' }] });
  assert.equal(batch.details.ok, false);
  assert.match(batch.details.failure.reason, /Unsupported batch step action: find/);
});
