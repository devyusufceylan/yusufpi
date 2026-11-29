import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, statSync, writeFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readModelsJson } from '../agent/extensions/live-models.ts';
import thinking from '../agent/extensions/thinking.ts';
import { resolveConfigValue, clearConfigValueCache } from '../core/coding-agent/src/core/resolve-config-value.js';
import { retryAssistantCall } from '../core/ai/src/utils/retry.js';

test('models config memo is reused, invalidated on edits and missing files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'models-memo-')), file = join(dir, 'models.json');
  try {
    writeFileSync(file, '{"providers":{}}');
    const first = readModelsJson(file);
    assert.strictEqual(readModelsJson(file), first);
    writeFileSync(file, '{"providers":{"a":{}}}');
    assert.deepEqual(readModelsJson(file).providers, { a: {} });
    unlinkSync(file);
    assert.throws(() => readModelsJson(file));
    writeFileSync(file, '{"providers":{}}');
    assert.notStrictEqual(readModelsJson(file), first);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('models config memo is invalidated when the file becomes unreadable', (t) => {
  if (process.platform === 'win32' || process.getuid?.() === 0) { t.skip('chmod permissions are not enforced on Windows or for root'); return; }
  const dir = mkdtempSync(join(tmpdir(), 'models-permissions-')), file = join(dir, 'models.json');
  try {
    writeFileSync(file, '{"providers":{}}');
    const first = readModelsJson(file);
    const before = statSync(file);
    chmodSync(file, 0o000);
    const after = statSync(file);
    assert.equal(after.mtimeMs, before.mtimeMs);
    assert.equal(after.size, before.size);
    assert.throws(() => readModelsJson(file), /Unable to read models\.json/);
    chmodSync(file, 0o600);
    assert.notStrictEqual(readModelsJson(file), first);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('failed command secret lookup retries and caches only its successful result', () => {
  const dir = mkdtempSync(join(tmpdir(), 'secret-retry-')), file = join(dir, 'value');
  const command = `!cat '${file}'`;
  try {
    clearConfigValueCache();
    assert.equal(resolveConfigValue(command), undefined);
    writeFileSync(file, 'value-one');
    assert.equal(resolveConfigValue(command), 'value-one');
    writeFileSync(file, 'value-two');
    assert.equal(resolveConfigValue(command), 'value-one');
  } finally { clearConfigValueCache(); rmSync(dir, { recursive: true, force: true }); }
});

test('effort rejects unsupported levels without changing state', () => {
  let handler, level = 'off'; const notices = [];
  thinking({ registerCommand: (_, command) => { handler = command.handler; }, getThinkingLevel: () => level, setThinkingLevel: next => { level = next; } });
  const ctx = { model: { reasoning: false }, ui: { notify: (...args) => notices.push(args) } };
  handler('high', ctx);
  assert.equal(level, 'off'); assert.match(notices.pop()[0], /does not support reasoning.*Available: off/);
  ctx.model = { reasoning: true, thinkingLevelMap: { high: null, xhigh: 'high' } };
  handler('high', ctx);
  assert.equal(level, 'off'); assert.match(notices.pop()[0], /does not support "high".*xhigh/);
  handler(' XHIGH ', ctx);
  assert.equal(level, 'xhigh');
});

test('empty stop response is converted to an error and retried when enabled', async () => {
  let calls = 0;
  const empty = { stopReason: 'stop', content: [{ type: 'thinking', thinking: 'hmm' }] };
  const result = await retryAssistantCall(async () => ++calls === 1 ? empty : { stopReason: 'stop', content: [{ type: 'text', text: 'ok' }] }, { enabled: true, maxRetries: 1, baseDelayMs: 1 });
  assert.equal(calls, 2); assert.equal(empty.stopReason, 'error'); assert.match(empty.errorMessage, /no actionable content/); assert.equal(result.content[0].text, 'ok');
  const unchanged = { stopReason: 'stop', content: [] };
  assert.equal(await retryAssistantCall(async () => unchanged, { enabled: false }), unchanged);
  assert.equal(unchanged.stopReason, 'stop');
});
