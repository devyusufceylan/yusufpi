import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { registerBrowserSession } from '../agent/extensions/lib/browser-session.ts';

test('Chromium actions report observable changes without failing on probe errors', { timeout: 90000 }, async t => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-changed-test-'));
  let tool, session;
  const hooks = {};
  registerBrowserSession({ registerTool: value => tool = value, on: (name, fn) => hooks[name] = fn });
  t.after(async () => {
    await hooks.session_shutdown();
    await fs.rm(cwd, { recursive: true, force: true });
  });
  await fs.writeFile(path.join(cwd, 'start.html'), `<!doctype html>
    <title>Start</title><button id=show>Show</button><button id=idle autofocus>Do nothing</button>
    <button id=fail>Fail probe</button><button id=more>More controls</button>
    <dialog id=dialog aria-label='Settings'><button id=close>Close</button></dialog>
    <label>Email <input id=email></label><input id=choice type=checkbox>
    <select id=mode><option>First</option><option>Second</option></select>
    <input id=file type=file><a id=next href='next.html?step=2'>Next</a><output id=status hidden></output>
    <a id=popup href='about:blank' target=_blank>Popup</a>
    <a id=download href='data:text/plain,fixture' download='test.txt'>Download</a>
    <script>
    const get = id => document.getElementById(id);
    get('show').onclick = () => get('dialog').showModal();
    get('close').onclick = () => get('dialog').close();
    get('choice').onchange = () => { get('status').textContent = 'Choice saved'; get('status').hidden = false; };
    get('more').onclick = () => { document.body.insertAdjacentHTML('beforeend', '<button>Extra</button>'.repeat(5)); document.title = 'Expanded'; };
    get('fail').onclick = () => Object.defineProperty(performance, 'timeOrigin', { get() { throw Error('probe unavailable'); } });
    </script>`);
  await fs.writeFile(path.join(cwd, 'next.html'), '<title>Next</title><p>Next page</p>');
  await fs.writeFile(path.join(cwd, 'test.txt'), 'attachment');
  const execute = p => tool.execute('fixture', { session, ...p }, undefined, undefined, { cwd });
  const call = async p => {
    const reply = await execute(p);
    assert.equal(reply.details.ok, true, JSON.stringify(reply.details));
    return reply.details;
  };
  let opened;
  try { opened = await execute({ action: 'open', url: 'start.html' }); }
  catch (error) {
    if (process.env.PI_BROWSER_REQUIRE === '1') throw error;
    t.skip('Chromium unavailable; set PI_BROWSER_REQUIRE=1 to require it');
    return;
  }
  assert.equal(opened.details.ok, true, JSON.stringify(opened.details));
  session = opened.details.session;
  const click = selector => call({ action: 'click', selector });
  assert.equal((await click('#idle')).changed, 'nothing observable');
  assert.match((await click('#show')).changed, /dialog opened: Settings/);
  assert.match((await click('#close')).changed, /dialog closed: Settings/);
  assert.match((await call({ action: 'fill', selector: '#email', text: 'name@example.test' })).changed, /value: .*name@example\.test/);
  assert.match((await call({ action: 'press', key: 'End' })).changed, /nothing observable/);
  assert.match((await call({ action: 'press', key: 'X' })).changed, /value: .*example\.testx/i);
  const checked = (await call({ action: 'check', selector: '#choice', checked: true })).changed;
  assert.match(checked, /checked: true/);
  assert.ok(checked.includes('new alert/status: Choice saved'), checked);
  assert.match((await call({ action: 'select', selector: '#mode', option: 'Second' })).changed, /value: .*Second/);
  assert.match((await call({ action: 'upload', selector: '#file', files: ['test.txt'] })).changed, /files selected: 1/);
  const more = (await click('#more')).changed;
  assert.match(more, /title: Start → Expanded/);
  assert.match(more, /visible controls: \d+ → \d+/);
  const batch = await call({ action: 'batch', steps: [
    { action: 'click', selector: '#idle' }, { action: 'fill', selector: '#email', text: 'batch' },
    { action: 'check', selector: '#choice', checked: false },
  ] });
  assert.match(batch.changed, /value: .*batch/);
  assert.match(batch.changed, /checked: false/);
  assert.ok(batch.changed.length <= 240);
  assert.ok(batch.batch.stepResults.every(step => !('changed' in step)));
  assert.match((await click('#popup')).changed, /popup tab opened/);
  assert.match((await click('#download')).changed, /download started/);
  assert.equal((await click('#next')).changed, 'url: /start.html → /next.html?step=2');
  await call({ action: 'navigate', url: 'start.html' });
  assert.equal((await click('#fail')).changed, undefined);
});
