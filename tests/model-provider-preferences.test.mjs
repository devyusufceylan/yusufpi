import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const core = name => import(pathToFileURL(path.join(root, 'core/coding-agent/dist/core', name)).href);
const prefs = await core('model-preferences.js');
const { resolveCliModel, parseModelPattern } = await core('model-resolver.js');
const { SettingsManager } = await core('settings-manager.js');
const { createModelChoices } = await import(pathToFileURL(path.join(root, 'desktop/model-choices.mjs')).href);

const models = [
  { provider: 'openrouter', id: 'z-ai/glm-5', name: 'GLM 5' },
  { provider: 'zai', id: 'z-ai/glm-5', name: 'GLM 5' },
  { provider: 'openrouter', id: 'anthropic/claude-opus-4-8', name: 'Opus (OR)' },
  { provider: 'anthropic', id: 'claude-opus-4-8', name: 'Opus' },
  { provider: 'openrouter', id: 'only-or', name: 'Only OR' },
];
const runtime = { getModels: () => models, hasConfiguredAuth: () => false };
const resolve = (cliModel, extra = {}) => resolveCliModel({ cliModel, modelRuntime: runtime, ...extra });

test('a saved provider settles a bare id several providers offer', () => {
  const r = resolve('z-ai/glm-5', { modelProviders: { 'z-ai/glm-5': 'zai' } });
  assert.equal(r.error, undefined);
  assert.equal(r.model.provider, 'zai');
});

test('an explicit provider/model wins over the saved choice', () => {
  const r = resolve('openrouter/z-ai/glm-5', { modelProviders: { 'z-ai/glm-5': 'zai' } });
  assert.equal(r.model.provider, 'openrouter');
  assert.equal(resolveCliModel({ cliProvider: 'openrouter', cliModel: 'z-ai/glm-5', modelRuntime: runtime, modelProviders: { 'z-ai/glm-5': 'zai' } }).model.provider, 'openrouter');
});

test('without a choice the bare id is refused and the message lists providers and the command', () => {
  const r = resolve('z-ai/glm-5');
  assert.equal(r.model, undefined);
  assert.match(r.error, /openrouter\/z-ai\/glm-5, zai\/z-ai\/glm-5/);
  assert.match(r.error, /\/provider use z-ai\/glm-5 <provider>/);
});

test('a stale saved choice (provider no longer offers it) is ignored', () => {
  assert.match(resolve('z-ai/glm-5', { modelProviders: { 'z-ai/glm-5': 'gone' } }).error, /ambiguous/);
});

test('a saved choice also settles scope patterns', () => {
  const { model } = parseModelPattern('z-ai/glm-5', models, { modelProviders: { 'z-ai/glm-5': 'zai' } });
  assert.equal(model.provider, 'zai');
});

test('Claude never runs through OpenRouter: validation, resolver and picker entries', () => {
  assert.throws(() => prefs.validateProviderChoice(models, 'anthropic/claude-opus-4-8', 'openrouter'), /refused for "anthropic\/claude-opus-4-8"/);
  assert.throws(() => prefs.validateUpstreamChoice(models, 'anthropic/claude-opus-4-8', 'deepinfra'), /refused for "anthropic\/claude-opus-4-8"/);
  const ambiguous = [...models, { provider: 'zai', id: 'claude-opus-4-8' }, { provider: 'openrouter', id: 'claude-opus-4-8' }];
  const r = resolveCliModel({ cliModel: 'claude-opus-4-8', modelRuntime: { getModels: () => ambiguous, hasConfiguredAuth: () => false }, modelProviders: { 'claude-opus-4-8': 'openrouter' } });
  assert.match(r.error, /reaches Claude through openrouter/);
  const entries = prefs.buildChoiceEntries(ambiguous);
  assert.ok(entries.filter(e => e.id === 'claude-opus-4-8').every(e => !e.providers.includes('openrouter') && !e.providers.includes('zai')));
  assert.ok(prefs.validateProviderChoice(models, 'claude-opus-4-8', 'anthropic'));
});

test('unknown provider and unknown model name the valid ones', () => {
  assert.throws(() => prefs.validateProviderChoice(models, 'z-ai/glm-5', 'nope'), /Valid: openrouter, zai/);
  assert.throws(() => prefs.validateProviderChoice(models, 'missing', 'zai'), /Unknown model "missing"/);
  assert.throws(() => prefs.validateUpstreamChoice(models, 'z-ai/glm-5', 'bad slug!'), /Invalid upstream/);
  assert.throws(() => prefs.validateUpstreamChoice(models, 'z-ai/glm-5', 'x', ['deepinfra']), /Valid: deepinfra/);
  assert.throws(() => prefs.validateUpstreamChoice(models, 'a/b', 'deepinfra'), /Unknown model/);
});

test('settings round trip for both keys, clearing and prototype keys', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-prefs-'));
  try {
    const manager = SettingsManager.create(dir, dir);
    manager.setModelProviderChoice('z-ai/glm-5', 'zai');
    manager.setOpenrouterUpstreamChoice('z-ai/glm-5', 'deepinfra');
    await manager.flush?.();
    await new Promise(r => setTimeout(r, 300));
    const stored = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    assert.deepEqual(stored.modelProviders, { 'z-ai/glm-5': 'zai' });
    assert.deepEqual(stored.openrouterUpstream, { 'z-ai/glm-5': 'deepinfra' });
    assert.deepEqual(SettingsManager.create(dir, dir).getModelProviders(), { 'z-ai/glm-5': 'zai' });
    manager.setModelProviderChoice('z-ai/glm-5', null);
    assert.deepEqual(manager.getModelProviders(), {});
    assert.throws(() => manager.setModelProviderChoice('__proto__', 'x'), /Invalid model id/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('upstream pin becomes the OpenRouter routing object and clears cleanly', () => {
  const json = prefs.applyUpstreamToModelsJson({ providers: { openrouter: { apiKey: 'synthetic-key' } } }, 'z-ai/glm-5', 'deepinfra');
  const routing = json.providers.openrouter.modelOverrides['z-ai/glm-5'].compat.openRouterRouting;
  assert.deepEqual(routing, { only: ['deepinfra'], allow_fallbacks: false });
  assert.equal(prefs.upstreamOfRouting(routing), 'deepinfra');
  assert.equal(prefs.upstreamOfRouting({ order: ['a'], allow_fallbacks: true }), undefined);
  prefs.applyUpstreamToModelsJson(json, 'z-ai/glm-5', null);
  assert.deepEqual(json, { providers: { openrouter: { apiKey: 'synthetic-key' } } });
});

function harness(dir, listModels) {
  const manager = SettingsManager.create(dir, dir);
  const events = [];
  return {
    events, manager,
    api: createModelChoices({ prefs, settings: async () => manager, listModels, cacheFile: path.join(dir, 'cache.json'), modelsJsonPath: path.join(dir, 'models.json'), currentModelOf: async id => (id === 's1' ? { provider: 'zai', id: 'z-ai/glm-5' } : null), emit: e => events.push(e) }),
  };
}

test('desktop handlers: list, set and clear provider and upstream, errors, cache', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-desk-'));
  try {
    let calls = 0;
    const { api, events } = harness(dir, async () => { calls++; return models; });
    const first = await api.choices({ id: 's1' });
    assert.equal(first.stale, false);
    assert.deepEqual(first.current, { provider: 'zai', id: 'z-ai/glm-5' });
    const glm = first.models.find(m => m.provider === 'zai' && m.id === 'z-ai/glm-5');
    assert.deepEqual(glm.providers, ['openrouter', 'zai']);
    assert.equal(glm.preferred, null);
    assert.deepEqual((await api.setProvider({ modelId: 'z-ai/glm-5', provider: 'zai' })).modelProviders, { 'z-ai/glm-5': 'zai' });
    await assert.rejects(api.setProvider({ modelId: 'z-ai/glm-5', provider: 'nope' }), /Valid: openrouter, zai/);
    await assert.rejects(api.setProvider({ modelId: 'anthropic/claude-opus-4-8', provider: 'openrouter' }), /refused for "anthropic\/claude-opus-4-8"/);
    await assert.rejects(api.setProvider({ modelId: 5, provider: 'zai' }), /Invalid input/);
    const up = await api.setUpstream({ modelId: 'z-ai/glm-5', upstream: 'deepinfra' });
    assert.deepEqual(up.openrouterUpstream, { 'z-ai/glm-5': 'deepinfra' });
    const body = JSON.parse(fs.readFileSync(path.join(dir, 'models.json'), 'utf8'));
    assert.deepEqual(body.providers.openrouter.modelOverrides['z-ai/glm-5'].compat.openRouterRouting, { only: ['deepinfra'], allow_fallbacks: false });
    await assert.rejects(api.setUpstream({ modelId: 'only-or', upstream: 'Bad Slug' }), /Invalid upstream/);
    // second call: served from cache at once, then a background refresh event
    const second = await api.choices({ id: 's1' });
    assert.equal(second.stale, true);
    const sec = second.models.find(m => m.provider === 'zai' && m.id === 'z-ai/glm-5');
    assert.equal(sec.preferred, 'zai'); assert.equal(sec.upstream, 'deepinfra'); assert.deepEqual(sec.upstreams, ['deepinfra']);
    await new Promise(r => setTimeout(r, 50));
    assert.equal(events.at(-1).type, 'modelChoices');
    assert.equal(calls, 2);
    await api.setUpstream({ modelId: 'z-ai/glm-5', upstream: null });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'models.json'), 'utf8')), {});
    assert.deepEqual((await api.setProvider({ modelId: 'z-ai/glm-5', provider: null })).modelProviders, {});
    assert.deepEqual(await api.current({ id: 's1' }), { provider: 'zai', id: 'z-ai/glm-5' });
    // a fresh process serves the disk cache without listing
    const fresh = harness(dir, async () => { throw Error('no worker'); });
    assert.equal((await fresh.api.choices({})).stale, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an upstream pin reaches the OpenRouter request body as provider routing, and a model without one sends none', async () => {
  const { stream } = await import(pathToFileURL(path.join(root, 'core/ai/dist/api/openai-completions.js')).href);
  const base = {
    id: 'z-ai/glm-5', name: 'GLM 5', provider: 'openrouter', api: 'openai-completions',
    baseUrl: 'https://openrouter.ai/api/v1', input: ['text'], contextWindow: 65536, maxTokens: 8192,
    cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0 },
  };
  const context = { systemPrompt: 'fixed', messages: [{ role: 'user', content: 'hi', timestamp: 1 }] };
  const bodyFor = async model => {
    let body;
    const result = await stream(model, context, {
      apiKey: 'synthetic-key', maxRetries: 0,
      fetch: async (_url, init) => {
        body = JSON.parse(init.body);
        return new Response('data: {"id":"fixture","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
      },
    }).result();
    assert.equal(result.stopReason, 'stop', result.errorMessage);
    return body;
  };
  const routing = { only: ['deepinfra'], allow_fallbacks: false };
  const pinned = await bodyFor({ ...base, compat: { openRouterRouting: routing } });
  assert.deepEqual(pinned.provider, routing);
  const plain = await bodyFor({ ...base });
  assert.equal(Object.prototype.hasOwnProperty.call(plain, 'provider'), false);
});

test('GPT through OpenRouter is refused by validation and kept out of the picker providers', () => {
  const gptModels = [
    { provider: 'openrouter', id: 'openai/gpt-5', name: 'GPT 5 (OR)' },
    { provider: 'openai', id: 'openai/gpt-5', name: 'GPT 5' },
    { provider: 'openrouter', id: 'z-ai/glm-5', name: 'GLM 5' },
    { provider: 'zai', id: 'z-ai/glm-5', name: 'GLM 5' },
  ];
  assert.throws(() => prefs.validateProviderChoice(gptModels, 'openai/gpt-5', 'openrouter'), /refused for "openai\/gpt-5": reaches GPT through openrouter/);
  assert.ok(prefs.validateProviderChoice(gptModels, 'openai/gpt-5', 'openai'));
  const entries = prefs.buildChoiceEntries(gptModels);
  const gpt = entries.find(e => e.id === 'openai/gpt-5');
  assert.deepEqual(gpt.providers, ['openai']);
  assert.equal(gpt.upstream, null);
  assert.deepEqual(gpt.upstreams, []);
  const glm = entries.find(e => e.id === 'z-ai/glm-5' && e.provider === 'zai');
  assert.deepEqual(glm.providers, ['openrouter', 'zai']);
});

test('Claude through OpenRouter stays refused, first-party Claude stays allowed', () => {
  assert.match(prefs.routeRefusal('openrouter', 'anthropic/claude-opus-4-8'), /reaches Claude through openrouter/);
  assert.equal(prefs.routeRefusal('anthropic', 'claude-opus-4-8'), undefined);
  assert.equal(prefs.routeRefusal('openai', 'gpt-5'), undefined);
  assert.equal(prefs.routeRefusal('google', 'gemini-3-pro'), undefined);
  const claude = prefs.buildChoiceEntries(models).find(e => e.id === 'anthropic/claude-opus-4-8');
  assert.deepEqual(claude.providers, []);
  assert.throws(() => prefs.validateProviderChoice(models, 'anthropic/claude-opus-4-8', 'openrouter'), /refused/);
  assert.deepEqual(prefs.validateProviderChoice(models, 'claude-opus-4-8', 'anthropic'), { modelId: 'claude-opus-4-8', provider: 'anthropic' });
});
