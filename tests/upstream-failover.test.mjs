// Failover away from a dead pinned OpenRouter upstream, decided in
// core/coding-agent/src/core/upstream-failover.js and applied by
// AgentSession._handlePostAgentRun. Nothing here talks to a provider: every
// stream is a fixture and every routing value is asserted on the model object
// the session hands its stream function.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AssistantMessageEventStream } from '../core/ai/src/utils/event-stream.js';
import { DefaultResourceLoader } from '../core/coding-agent/src/core/resource-loader.js';
import { createAgentSession } from '../core/coding-agent/src/core/sdk.js';
import { SessionManager } from '../core/coding-agent/src/core/session-manager.js';
import { SettingsManager } from '../core/coding-agent/src/core/settings-manager.js';
import { upstreamFailure, withoutUpstreamPin } from '../core/coding-agent/src/core/upstream-failover.js';

const PIN = { only: ['sail-research'], allow_fallbacks: false, data_collection: 'deny' };
const model = (overrides = {}) => ({
  id: 'fixture/model', name: 'Fixture', provider: 'openrouter', api: 'openai-completions',
  baseUrl: 'https://example.invalid', input: ['text'], reasoning: false, contextWindow: 32000,
  maxTokens: 1024, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
  compat: { openRouterRouting: { ...PIN, only: [...PIN.only] } }, ...overrides,
});
const plainModel = (provider, id) => model({ id, provider, compat: {}, name: `${provider} ${id}` });

const usage = () => ({
  input: 1, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 1,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, source: 'provider-reported' },
});
const errorReply = (requestedModel, errorMessage) => ({
  role: 'assistant', provider: requestedModel.provider, model: requestedModel.id, api: requestedModel.api,
  timestamp: Date.now(), usage: usage(), content: [], stopReason: 'error', errorMessage,
});
const okReply = (requestedModel) => ({
  role: 'assistant', provider: requestedModel.provider, model: requestedModel.id, api: requestedModel.api,
  timestamp: Date.now(), usage: usage(), content: [{ type: 'text', text: 'Synthetic reply.' }], stopReason: 'stop',
});

/**
 * A real AgentSession over a scripted stream. `replies[i]` is either a string
 * (an errorMessage) or 'stop' for a completed reply.
 * Returns every model and message list the stream saw, the notices the UI
 * context received, and the persisted session entries.
 */
async function fixture(t, { replies = ['stop'], model: selected = model(), models = [selected], auth = ['openrouter'] } = {}) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'yunuspi-upstream-failover-'));
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: true, maxRetries: 2, baseDelayMs: 1, maxDelayMs: 1, provider: { maxRetryDelayMs: 1 } },
  });
  const calls = [];
  const modelRuntime = {
    getModel: (provider, id) => models.find((m) => m.provider === provider && m.id.toLowerCase() === String(id).toLowerCase()),
    getAvailable: () => models,
    getAvailableSnapshot: () => models,
    getModels: (provider) => models.filter((m) => m.provider === provider),
    hasConfiguredAuth: (provider) => auth.includes(provider),
    isUsingOAuth: () => false,
    isUsingSubscription: () => false,
    getProvider: () => undefined,
    checkAuth: async (provider) => (auth.includes(provider) ? { apiKey: 'synthetic' } : undefined),
    getAuth: async () => ({ auth: { apiKey: 'synthetic' } }),
    streamSimple(requestedModel, context) {
      calls.push({ model: requestedModel, messages: context.messages });
      const reply = replies[Math.min(calls.length, replies.length) - 1];
      const stream = new AssistantMessageEventStream();
      if (reply !== 'stop') {
        stream.push({ type: 'error', reason: 'error', error: errorReply(requestedModel, reply) });
      } else {
        stream.push({ type: 'done', reason: 'stop', message: okReply(requestedModel) });
      }
      return stream;
    },
  };
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir: cwd, settingsManager, noContextFiles: true, noExtensions: true, noSkills: true,
    noPromptTemplates: true, noThemes: true,
  });
  await resourceLoader.reload();
  const sessionManager = SessionManager.create(cwd, cwd);
  const { session } = await createAgentSession({
    cwd, agentDir: cwd, model: selected, modelRuntime, settingsManager, resourceLoader, sessionManager,
    tools: [], thinkingLevel: 'off',
  });
  const notices = [];
  const events = [];
  session.subscribe((event) => events.push(event));
  await session.bindExtensions({
    mode: 'print', uiContext: { notify: (text, level) => notices.push({ text, level }) },
  });
  t.after(() => { session.dispose(); rmSync(cwd, { recursive: true, force: true }); });
  const retained = () => SessionManager.open(session.sessionFile, cwd, cwd).getEntries();
  return { session, calls, notices, events, retained, cwd, settingsManager };
}

const failoverEntries = (run) => run.retained().filter((entry) => entry.type === 'custom' && entry.customType === 'upstream-failover');

test('routing 404 switches once and the same turn continues with ignore and no only', async (t) => {
  const notice404 = '404: {"message":"No allowed providers are available for the selected model. Providers serving fixture/model: wafer; this request permits only: sail-research.","code":404}';
  const run = await fixture(t, { replies: [notice404, 'stop'] });
  await run.session.prompt('Retry this synthetic turn.');

  assert.equal(run.calls.length, 2, 'one refused request, one continuation');
  const first = run.calls[0].model.compat.openRouterRouting;
  assert.deepEqual(first, PIN, 'the first request keeps the user pin');
  const second = run.calls[1].model.compat.openRouterRouting;
  assert.deepEqual(second, { data_collection: 'deny', allow_fallbacks: true, ignore: ['sail-research'] });
  assert.equal(second.only, undefined);
  assert.deepEqual(
    run.calls[1].messages.filter((m) => m.role === 'user').map((m) => m.content),
    run.calls[0].messages.filter((m) => m.role === 'user').map((m) => m.content),
    'the same turn is retried',
  );
  assert.equal(run.session.model.compat.openRouterRouting.allow_fallbacks, true, 'the session moved to the wider route');
  assert.equal(run.notices.length, 1);
  assert.equal(run.notices[0].level, 'warning');
  assert.equal(run.notices[0].text,
    'sail-research could not serve fixture/model (no allowed providers). Continuing this session on OpenRouter\'s other providers; price and speed may differ. Your saved choice is unchanged.');
  assert.deepEqual(failoverEntries(run).map((entry) => entry.data), [{
    provider: 'openrouter', model: 'fixture/model', upstream: 'sail-research', reason: 'no allowed providers',
    message: run.notices[0].text,
  }]);
});

test('a 500 gets one plain retry on the pinned host, then the switch', async (t) => {
  const run = await fixture(t, { replies: ['500: {"error":{"message":"Provider returned error"}}', '500: Provider unavailable', 'stop'] });
  await run.session.prompt('Retry this synthetic turn.');

  assert.equal(run.calls.length, 3, 'failed, retried pinned, continued widened');
  assert.deepEqual(run.calls[1].model.compat.openRouterRouting, PIN, 'the first retry stays on the pinned host');
  assert.deepEqual(run.calls[2].model.compat.openRouterRouting,
    { data_collection: 'deny', allow_fallbacks: true, ignore: ['sail-research'] });
  assert.equal(run.calls[1].model.compat.openRouterRouting.only[0], 'sail-research');
  assert.match(run.notices[0].text, /\(HTTP 500\)/);
  assert.equal(failoverEntries(run).length, 1);
});

test('401, 400, 402 and a context overflow never switch', async (t) => {
  const cases = [
    ['401: {"error":{"message":"Invalid API key"}}', '401'],
    ['400: {"error":{"message":"Unsupported parameter: foo"}}', '400'],
    ['402: {"error":{"message":"Insufficient credits"}}', '402'],
    ['context length exceeded: 40000 tokens', 'overflow'],
  ];
  for (const [reply, label] of cases) {
    const run = await fixture(t, { replies: [reply] });
    await run.session.prompt('Do not switch on this failure.');
    assert.ok(run.calls.every((call) => call.model.compat.openRouterRouting.only?.[0] === 'sail-research'), `${label}: still pinned`);
    assert.equal(run.session.model.compat.openRouterRouting.only[0], 'sail-research', `${label}: session route unchanged`);
    assert.equal(run.notices.filter((notice) => /could not serve/.test(notice.text)).length, 0, `${label}: no failover notice`);
    assert.equal(failoverEntries(run).length, 0, `${label}: no failover entry`);
  }
});

test('a switch is written to the transcript only, never to models.json', async (t) => {
  const modelsJson = JSON.stringify({ providers: { openrouter: { modelOverrides: {
    'fixture/model': { compat: { openRouterRouting: { only: ['sail-research'], allow_fallbacks: false }, temperature: 0.2 } },
  } } } }, null, 2);
  const run = await fixture(t, { replies: ['404: No allowed providers are available for the selected model.', 'stop'] });
  writeFileSync(path.join(run.cwd, 'models.json'), modelsJson);

  await run.session.prompt('Switch for this session only.');

  assert.equal(run.calls.length, 2);
  assert.equal(readFileSync(path.join(run.cwd, 'models.json'), 'utf8'), modelsJson, 'models.json holds the saved pin unchanged');
  assert.equal(failoverEntries(run).length, 1);
});

test('at most one switch per model per session: a later failure stays on the wider route', async (t) => {
  const run = await fixture(t, {
    replies: ['404: No allowed providers are available for the selected model.', '500: Provider unavailable', '500: Provider unavailable', 'stop'],
  });
  await run.session.prompt('Switch once, then keep going.');

  assert.equal(run.calls.length, 4);
  assert.equal(run.calls[1].model.compat.openRouterRouting.allow_fallbacks, true, 'the switch happened after the 404');
  assert.equal(run.calls[2].model.compat.openRouterRouting.allow_fallbacks, true, 'the later 500 retried on the wider route');
  assert.equal(run.calls[2].model.compat.openRouterRouting.only, undefined);
  assert.equal(failoverEntries(run).length, 1, 'no second switch');
  assert.equal(run.notices.filter((notice) => /could not serve/.test(notice.text)).length, 1);
});

test('reselecting the model restores its saved pin', async (t) => {
  const run = await fixture(t, { replies: ['404: No allowed providers are available for the selected model.', 'stop'] });
  await run.session.prompt('Switch, then reselect.');
  assert.equal(run.session.model.compat.openRouterRouting.allow_fallbacks, true);

  await run.session.setModel(model(), { persist: false });

  assert.deepEqual(run.session.model.compat.openRouterRouting, { ...PIN, only: ['sail-research'] });
});

const REFUSED = '404: No allowed providers are available for the selected model.';

test('the wider route outlasts the next prompt; picking the model again restores the pin and can switch again', async (t) => {
  const run = await fixture(t, { replies: [REFUSED, 'stop', 'stop', REFUSED, 'stop'] });
  await run.session.prompt('Switch.');
  await run.session.prompt('Still answered?');
  assert.equal(run.calls.length, 3);
  assert.equal(run.calls[2].model.compat.openRouterRouting.only, undefined, 'a new prompt does not bring the dead pin back');

  await run.session.setModel(model(), { persist: false });
  await run.session.prompt('Pinned again, refused again.');
  assert.deepEqual(run.calls[3].model.compat.openRouterRouting, PIN);
  assert.equal(run.calls[4].model.compat.openRouterRouting.only, undefined);
  assert.equal(failoverEntries(run).length, 2);
});

test('a changed saved pin ends the switch', async (t) => {
  const models = [model()];
  const run = await fixture(t, { models, replies: [REFUSED, 'stop', 'stop'] });
  await run.session.prompt('Switch.');
  models[0] = model({ compat: { openRouterRouting: { only: ['wafer'], allow_fallbacks: false } } });
  await run.session.prompt('Use the new choice.');
  assert.deepEqual(run.calls[2].model.compat.openRouterRouting, { only: ['wafer'], allow_fallbacks: false });
});

test('multi-host routing is the user\'s own rule and is left alone', async (t) => {
  const multi = model({ compat: { openRouterRouting: { only: ['sail-research', 'wafer'], allow_fallbacks: false } } });
  const run = await fixture(t, { model: multi, models: [multi], replies: ['500: Provider unavailable', '500: Provider unavailable', 'stop'] });
  await run.session.prompt('Do not touch a multi-host rule.');

  assert.ok(run.calls.every((call) => call.model.compat.openRouterRouting.only.length === 2));
  assert.equal(run.session.model.compat.openRouterRouting.allow_fallbacks, false);
  assert.equal(run.notices.filter((notice) => /could not serve/.test(notice.text)).length, 0);
  assert.equal(failoverEntries(run).length, 0);
});

test('a final provider error suggests another credentialed provider only when one serves the id', async (t) => {
  const shared = plainModel('deepseek', 'fixture/model');
  const failing401 = '401: {"error":{"message":"Invalid API key"}}';
  const withSibling = await fixture(t, { replies: [failing401], models: [model(), shared], auth: ['openrouter', 'deepseek'] });
  await withSibling.session.prompt('Fail over to a suggestion?');
  assert.equal(withSibling.notices.filter((notice) => /deepseek also serves fixture\/model/.test(notice.text)).length, 1);
  assert.match(withSibling.notices.find((notice) => /deepseek also serves/.test(notice.text)).text, /pick deepseek\/fixture\/model in the model picker/);

  const noSibling = await fixture(t, { replies: [failing401], models: [model()], auth: ['openrouter'] });
  await noSibling.session.prompt('No other provider here.');
  assert.equal(noSibling.notices.filter((notice) => /also serves/.test(notice.text)).length, 0);

  const uncredentialed = await fixture(t, { replies: [failing401], models: [model(), shared], auth: ['openrouter'] });
  await uncredentialed.session.prompt('Sibling is not signed in.');
  assert.equal(uncredentialed.notices.filter((notice) => /also serves/.test(notice.text)).length, 0);
});

test('upstreamFailure classifies only the pinned route\'s own failures', () => {
  const pinned = model();
  const message = (errorMessage, extra = {}) => ({ role: 'assistant', stopReason: 'error', content: [], errorMessage, ...extra });

  assert.deepEqual(upstreamFailure(message('404: No allowed providers are available'), pinned), { immediate: true, reason: 'no allowed providers' });
  assert.deepEqual(upstreamFailure(message('404: No endpoints found'), pinned), { immediate: true, reason: 'no endpoints found' });
  assert.equal(upstreamFailure(message('Provider returned error')), undefined, 'a bare provider error has no status to trust');
  assert.deepEqual(upstreamFailure(message('Invalid request'), pinned), undefined);
  assert.deepEqual(upstreamFailure(message('401: {"error":{"message":"bad key"}}'), pinned), undefined);
  assert.deepEqual(upstreamFailure(message('402: Insufficient credits'), pinned), undefined);
  assert.deepEqual(upstreamFailure(message('429 Too Many Requests'), pinned), { immediate: false, reason: 'HTTP 429' });
  assert.deepEqual(upstreamFailure(message('503 Service Unavailable'), pinned), { immediate: false, reason: 'HTTP 503' });
  assert.equal(upstreamFailure(message('502 Bad Gateway'), model({ provider: 'deepseek', compat: {} })), undefined);
  assert.equal(upstreamFailure(message('503 Service Unavailable'), model({ compat: { openRouterRouting: { only: ['a', 'b'], allow_fallbacks: false } } })), undefined);
  assert.equal(upstreamFailure(message('503 Service Unavailable', { content: [{ type: 'toolCall' }] }), pinned), undefined);
});

test('withoutUpstreamPin widens the route and keeps every other routing key', () => {
  const widened = withoutUpstreamPin(model());
  assert.deepEqual(widened.compat.openRouterRouting, { data_collection: 'deny', allow_fallbacks: true, ignore: ['sail-research'] });
  assert.deepEqual(model().compat.openRouterRouting, PIN, 'the input model is not mutated');
  assert.equal(withoutUpstreamPin(model({ compat: { openRouterRouting: { only: ['a', 'b'], allow_fallbacks: false } } })), undefined);
  assert.equal(withoutUpstreamPin(model({ compat: {} })), undefined);
});
