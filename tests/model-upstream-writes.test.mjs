import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// provider-cmd.ts reads PI_CODING_AGENT_DIR once, at import: set it before loading it.
const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-upstream-cmd-'));
process.env.PI_CODING_AGENT_DIR = agentDir;
const modelsPath = path.join(agentDir, 'models.json');
const settingsPath = path.join(agentDir, 'settings.json');

const core = name => import(pathToFileURL(path.join(root, 'core/coding-agent/dist/core', name)).href);
const prefs = await core('model-preferences.js');
const { SettingsManager } = await core('settings-manager.js');
const { createModelChoices } = await import(pathToFileURL(path.join(root, 'desktop/model-choices.mjs')).href);

const GLM = { provider: 'openrouter', id: 'z-ai/glm-5', name: 'GLM 5' };
const GPT_OR = { provider: 'openrouter', id: 'openai/gpt-5', name: 'GPT 5 (OR)' };
const OPUS_OR = { provider: 'openrouter', id: 'anthropic/claude-opus-4-8', name: 'Opus (OR)' };
const GLM_ZAI = { provider: 'zai', id: 'z-ai/glm-5', name: 'GLM 5' };
const GPT_OPENAI = { provider: 'openai', id: 'openai/gpt-5', name: 'GPT 5' };
const OPUS = { provider: 'anthropic', id: 'claude-opus-4-8', name: 'Opus' };
const models = [GLM, GPT_OR, OPUS_OR, GLM_ZAI, GPT_OPENAI, OPUS];
const ONE_PIN = { only: ['deepinfra'], allow_fallbacks: false };

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pi-upstream-writes-'));
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

/** The /provider command handler, loaded the way the extension loader loads it (jiti, TypeScript). */
async function loadProviderCommand() {
  const { createJiti } = await import(pathToFileURL(path.join(root, 'node_modules/jiti/lib/jiti.mjs')).href);
  const jiti = createJiti(import.meta.url);
  const mod = await jiti.import(path.join(root, 'agent/extensions/provider-cmd.ts'));
  let command;
  await mod.default({ registerCommand: (name, options) => { if (name === 'provider') command = options; } });
  return command;
}

function fakeCommandContext(model) {
  const notes = [];
  const ctx = {
    model,
    modelRegistry: { getAll: () => models, refresh: async () => {} },
    ui: { notify: (message, level) => notes.push({ message, level }), select: async () => undefined },
    hasUI: false,
  };
  return { ctx, notes };
}

test('the /provider pin commands refuse Claude and GPT through OpenRouter and write nothing', async () => {
  const provider = await loadProviderCommand();
  const gpt = fakeCommandContext(GPT_OR);
  await provider.handler('order openai/gpt-5 deepinfra', gpt.ctx);
  await provider.handler('only openai/gpt-5 deepinfra', gpt.ctx);
  await provider.handler('sort openai/gpt-5 price', gpt.ctx);
  await provider.handler('json {"only":["deepinfra"],"allow_fallbacks":false}', gpt.ctx);
  const opus = fakeCommandContext(GLM);
  await provider.handler('json anthropic/claude-opus-4-8 {"only":["deepinfra"],"allow_fallbacks":false}', opus.ctx);
  assert.equal(fs.existsSync(modelsPath), false, 'no models.json write for refused routes');
  const refused = [...gpt.notes, ...opus.notes];
  assert.equal(refused.length, 5);
  assert.ok(refused.every(n => n.level === 'warning' && /OpenRouter refused for "/.test(n.message) && /Nothing was changed/.test(n.message)), JSON.stringify(refused));
  assert.match(refused[0].message, /reaches GPT through openrouter/);
  assert.match(opus.notes[0].message, /reaches Claude through openrouter/);
});

test('the /provider json pin is still written for an allowed OpenRouter model, and clear removes it', async () => {
  const provider = await loadProviderCommand();
  const glm = fakeCommandContext(GLM);
  await provider.handler('json {"only":["deepinfra"],"allow_fallbacks":false}', glm.ctx);
  assert.deepEqual(readJson(modelsPath).providers.openrouter.modelOverrides['z-ai/glm-5'].compat.openRouterRouting, ONE_PIN);
  await provider.handler('clear z-ai/glm-5', glm.ctx);
  assert.equal(readJson(modelsPath).providers?.openrouter?.modelOverrides, undefined);
  assert.equal(glm.notes.at(-1).level, 'info');
});

test('/provider upstream: a typed spelling is stored under the catalogue id; clearing removes every casing', async () => {
  const provider = await loadProviderCommand();
  const glm = fakeCommandContext(GLM);
  await provider.handler('upstream Z-AI/GLM-5 deepinfra', glm.ctx);
  const set = readJson(modelsPath).providers.openrouter.modelOverrides;
  assert.deepEqual(Object.keys(set), ['z-ai/glm-5']);
  assert.deepEqual(set['z-ai/glm-5'].compat.openRouterRouting, ONE_PIN);
  assert.deepEqual(readJson(settingsPath).openrouterUpstream, { 'z-ai/glm-5': 'deepinfra' });
  await provider.handler('upstream Z-Ai/Glm-5 clear', glm.ctx);
  assert.deepEqual(readJson(modelsPath), {});
  assert.equal(readJson(settingsPath).openrouterUpstream, undefined);
  // an older pin written under another casing is removed by a clear as well
  fs.writeFileSync(modelsPath, JSON.stringify({ providers: { openrouter: { modelOverrides: { 'Z-AI/GLM-5': { compat: { openRouterRouting: ONE_PIN } } } } } }));
  await provider.handler('upstream z-ai/glm-5 clear', glm.ctx);
  assert.deepEqual(readJson(modelsPath), {});
  const gpt = fakeCommandContext(GPT_OR);
  await provider.handler('upstream openai/gpt-5 deepinfra', gpt.ctx);
  assert.match(gpt.notes[0].message, /reaches GPT through openrouter/);
  assert.deepEqual(readJson(modelsPath), {}, 'a refused upstream writes nothing');
});

function fakeIo(initial) {
  const store = { json: structuredClone(initial), writes: 0 };
  return {
    store,
    readModelsJson: () => structuredClone(store.json),
    writeModelsJson: json => { store.writes++; store.json = structuredClone(json); },
  };
}

function fakeSettings({ onSet, drained = [], persist = true, stored = {} } = {}) {
  const table = { ...stored };
  return {
    table,
    setOpenrouterUpstreamChoice(id, slug) {
      if (onSet) onSet(id, slug);
      if (!persist) return;
      if (slug === null) delete table[id]; else table[id] = slug;
    },
    getOpenrouterUpstreams: () => ({ ...table }),
    flush: async () => {},
    drainErrors: () => drained.splice(0),
  };
}

const pinned = { providers: { openrouter: { apiKey: 'synthetic-key', modelOverrides: { 'z-ai/glm-5': { compat: { openRouterRouting: ONE_PIN } } } } } };

test('writeUpstreamPin: when the settings write throws, models.json is restored and the error is rethrown', async () => {
  const io = fakeIo({ providers: { openrouter: { apiKey: 'synthetic-key', modelOverrides: { 'other/model': { compat: { openRouterRouting: { order: ['x'], allow_fallbacks: true } } } } } } });
  const before = structuredClone(io.store.json);
  const settings = fakeSettings({
    onSet: () => {
      // another session edits models.json while this write is in flight
      io.store.json.providers.openrouter.modelOverrides['mine/extra'] = { compat: { openRouterRouting: ONE_PIN } };
      throw new Error('settings disk full');
    },
  });
  await assert.rejects(prefs.writeUpstreamPin({ modelId: 'z-ai/glm-5', upstream: 'deepinfra', ...io, settings }), /settings disk full/);
  assert.equal(io.store.writes, 2, 'models.json written once, then restored');
  const overrides = io.store.json.providers.openrouter.modelOverrides;
  assert.equal(overrides['z-ai/glm-5'], undefined);
  assert.deepEqual(overrides['other/model'], before.providers.openrouter.modelOverrides['other/model']);
  assert.deepEqual(overrides['mine/extra'], { compat: { openRouterRouting: ONE_PIN } }, 'other edits made meanwhile survive the undo');
  assert.equal(io.store.json.providers.openrouter.apiKey, 'synthetic-key');
  assert.deepEqual(settings.table, {});
});

test('writeUpstreamPin: a recorded settings write error or a value that did not persist is a failed write', async () => {
  const io = fakeIo({});
  const failedFlush = fakeSettings({ drained: [{ scope: 'global', error: new Error('EACCES: settings.json') }] });
  await assert.rejects(prefs.writeUpstreamPin({ modelId: 'z-ai/glm-5', upstream: 'deepinfra', ...io, settings: failedFlush }), /EACCES/);
  assert.deepEqual(io.store.json, {});
  const silent = fakeSettings({ persist: false });
  await assert.rejects(prefs.writeUpstreamPin({ modelId: 'z-ai/glm-5', upstream: 'deepinfra', ...io, settings: silent }), /did not persist in settings/);
  assert.deepEqual(io.store.json, {});
});

test('writeUpstreamPin: a failed undo is reported together with the original error', async () => {
  let writes = 0;
  const store = { json: {} };
  const settings = fakeSettings({ onSet: () => { throw new Error('settings down'); } });
  await assert.rejects(
    prefs.writeUpstreamPin({
      modelId: 'z-ai/glm-5', upstream: 'deepinfra', settings,
      readModelsJson: () => structuredClone(store.json),
      writeModelsJson: json => { if (++writes === 2) throw new Error('models.json locked'); store.json = structuredClone(json); },
    }),
    /was not saved; models.json could not be restored: models.json locked/,
  );
});

test('writeUpstreamPin: success leaves models.json and the settings file agreeing on disk', async () => {
  const dir = tmpDir();
  try {
    const io = fakeIo({ providers: { openrouter: { apiKey: 'synthetic-key' } } });
    const settings = SettingsManager.create(dir, dir);
    const result = await prefs.writeUpstreamPin({ modelId: 'z-ai/glm-5', upstream: 'deepinfra', ...io, settings });
    assert.deepEqual(result, { modelId: 'z-ai/glm-5', upstream: 'deepinfra', foreignRoutingKept: false });
    assert.deepEqual(io.store.json.providers.openrouter.modelOverrides['z-ai/glm-5'].compat.openRouterRouting, ONE_PIN);
    assert.deepEqual(SettingsManager.create(dir, dir).getOpenrouterUpstreams(), { 'z-ai/glm-5': 'deepinfra' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('clearing keeps routing this feature did not write (order list, several slugs) and says so', async () => {
  const order = { order: ['deepinfra', 'novita'], allow_fallbacks: true };
  const twoSlugs = { only: ['deepinfra', 'novita'], allow_fallbacks: false };
  for (const routing of [order, twoSlugs]) {
    const io = fakeIo({ providers: { openrouter: { modelOverrides: { 'z-ai/glm-5': { compat: { openRouterRouting: routing } } } } } });
    const before = structuredClone(io.store.json);
    const settings = fakeSettings({ stored: { 'z-ai/glm-5': 'deepinfra' } });
    const result = await prefs.writeUpstreamPin({ modelId: 'z-ai/glm-5', upstream: null, ...io, settings });
    assert.deepEqual(io.store.json, before, 'routing left as it was');
    assert.deepEqual(settings.table, {}, 'the settings entry is cleared');
    assert.equal(result.foreignRoutingKept, true);
  }
});

test('clearing removes the single pin, keeps other fields, and tidies the containers it empties', async () => {
  const io = fakeIo(pinned);
  const settings = fakeSettings({ stored: { 'z-ai/glm-5': 'deepinfra' } });
  const result = await prefs.writeUpstreamPin({ modelId: 'z-ai/glm-5', upstream: null, ...io, settings });
  assert.deepEqual(io.store.json, { providers: { openrouter: { apiKey: 'synthetic-key' } } });
  assert.equal(result.foreignRoutingKept, false);
  const kept = prefs.applyUpstreamToModelsJson({ providers: { openrouter: { modelOverrides: { 'z-ai/glm-5': { compat: { foo: 1, openRouterRouting: ONE_PIN } } } } } }, 'z-ai/glm-5', null);
  assert.deepEqual(kept, { providers: { openrouter: { modelOverrides: { 'z-ai/glm-5': { compat: { foo: 1 } } } } } });
  const withExtraKey = { providers: { openrouter: { modelOverrides: { 'z-ai/glm-5': { compat: { openRouterRouting: { only: ['deepinfra'], allow_fallbacks: false, ignore: ['x'] } } } } } } };
  assert.deepEqual(prefs.applyUpstreamToModelsJson(structuredClone(withExtraKey), 'z-ai/glm-5', null), withExtraKey);
});

test('a set writes the catalogue spelling and replaces every casing of the model in settings and models.json', async () => {
  const dir = tmpDir();
  try {
    const seeded = SettingsManager.create(dir, dir);
    seeded.setOpenrouterUpstreamChoice('Z-AI/GLM-5', 'novita');
    await seeded.flush();
    const io = fakeIo({ providers: { openrouter: { modelOverrides: { 'Z-AI/GLM-5': { compat: { openRouterRouting: ONE_PIN } } } } } });
    const settings = SettingsManager.create(dir, dir);
    await prefs.writeUpstreamPin({ modelId: 'z-ai/glm-5', upstream: 'deepinfra', ...io, settings });
    assert.deepEqual(Object.keys(io.store.json.providers.openrouter.modelOverrides), ['z-ai/glm-5']);
    assert.deepEqual(SettingsManager.create(dir, dir).getOpenrouterUpstreams(), { 'z-ai/glm-5': 'deepinfra' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a model with no override and no routing is left alone by a clear', () => {
  const json = { providers: { openrouter: { apiKey: 'synthetic-key' } } };
  assert.equal(prefs.applyUpstreamToModelsJson(json, 'z-ai/glm-5', null), json);
  assert.deepEqual(json, { providers: { openrouter: { apiKey: 'synthetic-key' } } });
});

function harness(dir, listModels, extra = {}) {
  const manager = SettingsManager.create(dir, dir);
  return {
    manager,
    api: createModelChoices({
      prefs, settings: async () => manager, listModels,
      cacheFile: path.join(dir, 'cache.json'), modelsJsonPath: path.join(dir, 'models.json'),
      currentModelOf: async () => null, emit: () => {}, ...extra,
    }),
  };
}

test('desktop setUpstream: a typed spelling is stored under the catalogue id, clearing removes every casing', async () => {
  const dir = tmpDir();
  try {
    const { api } = harness(dir, async () => models);
    const set = await api.setUpstream({ modelId: 'Z-AI/GLM-5', upstream: 'deepinfra' });
    assert.equal(set.modelId, 'z-ai/glm-5');
    assert.deepEqual(set.openrouterUpstream, { 'z-ai/glm-5': 'deepinfra' });
    assert.deepEqual(Object.keys(readJson(path.join(dir, 'models.json')).providers.openrouter.modelOverrides), ['z-ai/glm-5']);
    const cleared = await api.setUpstream({ modelId: 'Z-ai/GLM-5', upstream: null });
    assert.deepEqual(cleared.openrouterUpstream, {});
    assert.deepEqual(readJson(path.join(dir, 'models.json')), {});
    // an older mis-cased pin and settings entry are removed by a clear too
    fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify({ providers: { openrouter: { modelOverrides: { 'Z-AI/GLM-5': { compat: { openRouterRouting: ONE_PIN } } } } } }));
    const manager = SettingsManager.create(dir, dir);
    manager.setOpenrouterUpstreamChoice('Z-AI/GLM-5', 'deepinfra');
    await manager.flush();
    const { api: again } = harness(dir, async () => models);
    assert.deepEqual((await again.setUpstream({ modelId: 'z-ai/glm-5', upstream: null })).openrouterUpstream, {});
    assert.deepEqual(readJson(path.join(dir, 'models.json')), {});
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('SettingsManager: a choice replaces every casing of its model id', async () => {
  const dir = tmpDir();
  try {
    const manager = SettingsManager.create(dir, dir);
    manager.setOpenrouterUpstreamChoice('z-ai/glm-5', 'a');
    manager.setOpenrouterUpstreamChoice('Z-AI/GLM-5', 'b');
    assert.deepEqual(manager.getOpenrouterUpstreams(), { 'Z-AI/GLM-5': 'b' });
    manager.setOpenrouterUpstreamChoice('z-AI/glm-5', null);
    assert.deepEqual(manager.getOpenrouterUpstreams(), {});
    await manager.flush();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('SettingsManager: a choice is refused, not silently dropped, while settings.json cannot be read', async () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, 'settings.json'), '{ not json');
    const manager = SettingsManager.create(dir, dir);
    assert.throws(() => manager.setOpenrouterUpstreamChoice('z-ai/glm-5', 'deepinfra'), /settings.json could not be read/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('desktop upstreams: lists the OpenRouter endpoints of the canonical id with saved and pinned slugs, refuses the rest', async () => {
  const dir = tmpDir();
  try {
    const seeded = SettingsManager.create(dir, dir);
    seeded.setOpenrouterUpstreamChoice('z-ai/glm-5', 'deepinfra');
    await seeded.flush();
    fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify({ providers: { openrouter: { modelOverrides: { 'z-ai/glm-5': { compat: { openRouterRouting: { only: ['novita'], allow_fallbacks: false } } } } } } }));
    const calls = [];
    const catalog = {
      list: async (id, savedSlugs) => { calls.push([id, savedSlugs]); return { upstreams: ['deepinfra', 'novita'], upstreamDetails: [{ tag: 'deepinfra' }] }; },
    };
    const { api } = harness(dir, async () => models, { upstreamCatalog: catalog });
    assert.deepEqual(await api.upstreams({ modelId: 'Z-AI/GLM-5' }), { modelId: 'z-ai/glm-5', upstreams: ['deepinfra', 'novita'], upstreamDetails: [{ tag: 'deepinfra' }] });
    assert.deepEqual(calls, [['z-ai/glm-5', ['deepinfra', 'novita']]]);
    await assert.rejects(api.upstreams({ modelId: 'openai/gpt-5' }), /refused for "openai\/gpt-5": reaches GPT through openrouter/);
    await assert.rejects(api.upstreams({ modelId: 'anthropic/claude-opus-4-8' }), /refused for "anthropic\/claude-opus-4-8"/);
    await assert.rejects(api.upstreams({ modelId: 'claude-opus-4-8' }), /is not served by OpenRouter/);
    await assert.rejects(api.upstreams({ modelId: 'missing/model' }), /is not served by OpenRouter/);
    await assert.rejects(api.upstreams({ modelId: 5 }), /Invalid input/);
    assert.equal(calls.length, 1);
    const noCatalog = harness(dir, async () => models).api;
    await assert.rejects(noCatalog.upstreams({ modelId: 'z-ai/glm-5' }), /Upstream listing is unavailable\./);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('desktop upstreams: a catalogue error is passed through, not thrown', async () => {
  const dir = tmpDir();
  try {
    const catalog = { list: async () => ({ upstreams: [], upstreamDetails: [], error: 'offline' }) };
    const { api } = harness(dir, async () => models, { upstreamCatalog: catalog });
    assert.deepEqual(await api.upstreams({ modelId: 'z-ai/glm-5' }), { modelId: 'z-ai/glm-5', upstreams: [], upstreamDetails: [], error: 'offline' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test.after(() => fs.rmSync(agentDir, { recursive: true, force: true }));
