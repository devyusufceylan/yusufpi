import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createJiti } from 'jiti';
import { SettingsManager as SourceSettings } from '../core/coding-agent/src/core/settings-manager.js';
import { SettingsManager } from '@yunuspi/coding-agent';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-reconcile-'));
process.env.PI_CODING_AGENT_DIR = dir;
const modelsPath = path.join(dir, 'models.json');
const settingsPath = path.join(dir, 'settings.json');
const model = { provider: 'openrouter', id: 'z-ai/glm-5', name: 'GLM' };
const notes = [];
const ctx = { model, modelRegistry: { getAll: () => [model], refresh: async () => {} }, ui: { notify: (message, level) => notes.push({ message, level }) }, hasUI: false };
const mod = await createJiti(import.meta.url).import(path.resolve('agent/extensions/provider-cmd.ts'));
let command;
await mod.default({ registerCommand: (_, options) => { command = options; } });
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: { id: model.id, endpoints: [{ tag: 'deepinfra' }, { tag: 'novita' }] } }) });
test.after(() => { globalThis.fetch = originalFetch; fs.rmSync(dir, { recursive: true, force: true }); });

test('provider writer refuses forbidden routes and allows clearing', async () => {
  const settings = SourceSettings.inMemory({ modelProviders: { 'openai/gpt-5': 'openrouter' } });
  assert.throws(() => settings.setModelProviderChoice('openai/gpt-5', 'openrouter'), /reaches GPT through openrouter/);
  assert.throws(() => settings.setRoutingChoice('modelProviders', 'openai/gpt-5', 'openrouter'), /reaches GPT through openrouter/);
  settings.setModelProviderChoice('openai/gpt-5', undefined);
  assert.deepEqual(settings.getModelProviders(), {});
  await settings.flush();
});

test('order reconciles the upstream and rolls back when settings fails', async () => {
  await command.handler('upstream z-ai/glm-5 deepinfra', ctx);
  assert.equal(read(settingsPath).openrouterUpstream[model.id], 'deepinfra');
  const beforeModels = read(modelsPath), beforeSettings = read(settingsPath);
  const create = SettingsManager.create;
  SettingsManager.create = (...args) => {
    const manager = create.apply(SettingsManager, args);
    manager.setOpenrouterUpstreamChoice = () => { throw new Error('synthetic settings failure'); };
    return manager;
  };
  try { await assert.rejects(command.handler('order z-ai/glm-5 deepinfra novita', ctx), /synthetic settings failure/); }
  finally { SettingsManager.create = create; }
  assert.deepEqual(read(modelsPath), beforeModels);
  assert.deepEqual(read(settingsPath), beforeSettings);
  await command.handler('order z-ai/glm-5 deepinfra novita', ctx);
  assert.equal(read(settingsPath).openrouterUpstream, undefined);
  await command.handler('saved', ctx);
  assert.match(notes.at(-1).message, /order deepinfra → novita/);
  assert.doesNotMatch(notes.at(-1).message, /upstream deepinfra/);
});

test('clear removes only emptied containers and preserves neighbouring routing', async () => {
  await command.handler('json {"only":["deepinfra"],"allow_fallbacks":false}', ctx);
  const json = read(modelsPath);
  json.providers.openrouter.modelOverrides['other/model'] = { compat: { openRouterRouting: { order: ['novita'] } } };
  fs.writeFileSync(modelsPath, JSON.stringify(json));
  await command.handler('clear z-ai/glm-5', ctx);
  assert.deepEqual(read(modelsPath).providers.openrouter.modelOverrides, { 'other/model': { compat: { openRouterRouting: { order: ['novita'] } } } });
  fs.writeFileSync(modelsPath, JSON.stringify({ providers: { openrouter: { modelOverrides: { [model.id]: { compat: { openRouterRouting: { order: ['novita'] } } } } } } }));
  await command.handler('clear z-ai/glm-5', ctx);
  assert.deepEqual(read(modelsPath), {});
});
