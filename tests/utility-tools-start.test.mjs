// utility-tools session start: the MCP handshake runs beside the session start,
// a failing start is reported once, and a tool call made meanwhile joins it.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const extensionUrl = pathToFileURL(path.join(root, 'agent/extensions/utility-tools.ts')).href;
const { default: register } = await import(extensionUrl);

const workspaces = [];
const makeWorkspace = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yunuspi-utility-start-'));
  workspaces.push(dir);
  return dir;
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function install() {
  const hooks = new Map();
  const tools = new Map();
  const pi = {
    on(event, handler) {
      if (!hooks.has(event)) hooks.set(event, []);
      hooks.get(event).push(handler);
    },
    registerTool(spec) { tools.set(spec.name, spec); },
    registerCommand() {},
    appendEntry() {},
    getThinkingLevel() { return 'high'; },
    setThinkingLevel() {},
  };
  register(pi);
  return {
    hooks,
    tools,
    emit(event, ctx, payload = {}) {
      const results = [];
      for (const handler of hooks.get(event) ?? []) results.push(handler({ type: event, ...payload }, ctx));
      return results;
    },
  };
}

function fakeCtx(cwd) {
  const notifications = [];
  return { cwd, ui: { notify: (text, kind) => notifications.push({ text, kind }) }, notifications };
}

async function waitForNoServer(workspace, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const processes = execFileSync('ps', ['-eo', 'args='], { encoding: 'utf8' });
    const alive = processes.split('\n').some(line => line.includes('utility-mcp/server.mjs') && line.includes(workspace));
    if (!alive) return;
    await sleep(50);
  }
  assert.fail(`utility MCP server for ${workspace} is still running`);
}

test('session_start returns before the handshake and a tool call made meanwhile joins that start', async () => {
  const workspace = makeWorkspace();
  fs.writeFileSync(path.join(workspace, 'notes.txt'), 'the needle is here\n');
  const f = install();
  const ctx = fakeCtx(workspace);

  try {
    const started = performance.now();
    const results = f.emit('session_start', ctx);
    const elapsed = performance.now() - started;
    assert.ok(results.length > 0);
    for (const result of results) assert.equal(result, undefined, 'every start handler is synchronous, not a pending promise');
    assert.ok(elapsed < 1_000, `session_start returned without waiting for the handshake (${Math.round(elapsed)} ms)`);

    const response = await f.tools.get('workspace_search').execute(
      'call-1', { root: '.', query: 'notes', mode: 'path' }, new AbortController().signal, undefined, ctx,
    );
    assert.equal(response.isError, false, JSON.stringify(response));
    assert.match(response.content[0].text, /notes\.txt/);
  } finally {
    f.emit('session_shutdown', ctx);
  }
  await waitForNoServer(workspace);
});

test('a workspace that cannot be opened reports startup failure once and does not throw', () => {
  const missing = path.join(os.tmpdir(), `yunuspi-utility-missing-${process.pid}-${Date.now()}`);
  const f = install();
  const ctx = fakeCtx(missing);

  assert.doesNotThrow(() => f.emit('session_start', ctx));
  assert.equal(ctx.notifications.length, 1);
  assert.equal(ctx.notifications[0].kind, 'warning');
  assert.match(ctx.notifications[0].text, /Utility MCP startup failed/);
});

after(async () => {
  await sleep(800);
  for (const workspace of workspaces) {
    try { await waitForNoServer(workspace); }
    finally { fs.rmSync(workspace, { recursive: true, force: true }); }
  }
});
