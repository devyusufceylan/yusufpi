// Route policy and saved provider choices on the model resolver paths:
// resolveCliModel (explicit, saved, fuzzy) and the scope API.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resolver = await import(pathToFileURL(path.join(root, 'core/coding-agent/src/core/model-resolver.js')).href);
const { resolveCliModel, resolveModelScopeFromModels, resolveModelScope, resolveModelScopeWithDiagnostics } = resolver;

const model = (provider, id) => ({ provider, id, name: id });
const runtime = (models, authed = () => true) => ({
  getModels: () => models,
  getAvailable: async () => models,
  hasConfiguredAuth: (provider) => authed(provider),
  getProvider: () => ({}),
});

const glmOpenrouter = model('openrouter', 'z-ai/glm-5');
const glmZai = model('zai', 'z-ai/glm-5');
const gptOpenrouter = model('openrouter', 'openai/gpt-5');
const gptZai = model('zai', 'openai/gpt-5');
const gptCodex = model('openai-codex', 'openai/gpt-5');
const sonnetOpenrouter = model('openrouter', 'anthropic/claude-sonnet-4-5');
const kimi = model('openrouter', 'moonshotai/kimi-k2.6');

test('explicit forbidden provider/model is refused with the reason and not rewritten', () => {
  // gpt-5 also exists on zai, an allowed provider: the explicit openrouter route must not move there.
  const result = resolveCliModel({ cliModel: 'openrouter/openai/gpt-5', modelRuntime: runtime([gptOpenrouter, gptZai]) });
  assert.equal(result.model, undefined);
  assert.equal(
    result.error,
    'Model "openrouter/openai/gpt-5" resolves to openrouter/openai/gpt-5, which is refused: reaches GPT through openrouter, which is not a subscription login; GPT runs only on a subscription.',
  );
});

test('explicit --provider with a forbidden model is refused with the reason', () => {
  const result = resolveCliModel({ cliProvider: 'openrouter', cliModel: 'openai/gpt-5', modelRuntime: runtime([gptOpenrouter]) });
  assert.equal(result.model, undefined);
  assert.match(result.error, /^Model "openrouter\/openai\/gpt-5" resolves to openrouter\/openai\/gpt-5, which is refused: reaches GPT/);
});

test('an allowed explicit reference is returned unchanged', () => {
  const result = resolveCliModel({ cliModel: 'openrouter/moonshotai/kimi-k2.6', modelRuntime: runtime([kimi]) });
  assert.equal(result.error, undefined);
  assert.equal(result.model?.id, 'moonshotai/kimi-k2.6');
});

test('a saved forbidden choice is ignored and reported, and resolution continues', () => {
  // openai-codex is a subscription route, so GPT may run there; only it is authenticated.
  const result = resolveCliModel({
    cliModel: 'openai/gpt-5',
    modelRuntime: runtime([gptOpenrouter, gptCodex], (provider) => provider === 'openai-codex'),
    modelProviders: { 'openai/gpt-5': 'openrouter' },
  });
  assert.equal(result.error, undefined);
  assert.equal(result.model?.provider, 'openai-codex');
  assert.equal(
    result.warning,
    'Saved provider choice for openai/gpt-5 (openrouter) is refused: reaches GPT through openrouter, which is not a subscription login; GPT runs only on a subscription; ignored.',
  );
});

test('a refused saved choice is appended to an ambiguous error only', () => {
  const id = 'claude-sonnet-4-5';
  const result = resolveCliModel({ cliModel: id, modelRuntime: runtime([model('anthropic', id), model('openrouter', id), model('zai', id)]), modelProviders: { [id]: 'openrouter' } });
  assert.equal(result.model, undefined);
  assert.match(result.error, /ambiguous across providers/);
  assert.match(result.error, /Saved provider choice.*reaches Claude through openrouter.*ignored\.$/);
  assert.equal(result.warning, undefined);
});

test('a saved allowed choice still wins over the authentication guess', () => {
  const result = resolveCliModel({
    cliModel: 'z-ai/glm-5',
    modelRuntime: runtime([glmOpenrouter, glmZai]),
    modelProviders: { 'z-ai/glm-5': 'zai' },
  });
  assert.equal(result.model?.provider, 'zai');
  assert.equal(result.warning, undefined);
});

test('a fuzzy alias match onto a forbidden route is refused', () => {
  const result = resolveCliModel({ cliModel: 'sonnet', modelRuntime: runtime([sonnetOpenrouter]) });
  assert.equal(result.model, undefined);
  assert.match(result.error, /^Model "sonnet" resolves to openrouter\/anthropic\/claude-sonnet-4-5, which is refused: reaches Claude/);
});

test('a provider-inferred custom id that lands on a forbidden route is refused, not returned', () => {
  const result = resolveCliModel({ cliModel: 'openrouter/anthropic/claude-custom-9', modelRuntime: runtime([kimi]) });
  assert.equal(result.model, undefined);
  assert.match(result.error, /which is refused: reaches Claude through openrouter/);
});

test('scope: no saved choice keeps the first listed provider, as before', () => {
  assert.deepEqual(resolveModelScopeFromModels(['z-ai/glm-5'], [glmOpenrouter, glmZai]).scopedModels.map((s) => s.model.provider), ['openrouter']);
  assert.deepEqual(resolveModelScopeFromModels(['z-ai/glm-5'], [glmZai, glmOpenrouter]).scopedModels.map((s) => s.model.provider), ['zai']);
});

test('scope: a saved choice makes the exact bare id resolve to the chosen provider', () => {
  const { scopedModels, diagnostics } = resolveModelScopeFromModels(['z-ai/glm-5'], [glmOpenrouter, glmZai], {
    modelProviders: { 'z-ai/glm-5': 'zai' },
  });
  assert.deepEqual(scopedModels.map((s) => s.model.provider), ['zai']);
  assert.deepEqual(diagnostics, []);
});

test('scope: an explicit forbidden pattern gives a route-refused diagnostic and stays out of scope', () => {
  const { scopedModels, diagnostics } = resolveModelScopeFromModels(['openrouter/openai/gpt-5', 'moonshotai/kimi-k2.6'], [gptOpenrouter, kimi]);
  assert.deepEqual(scopedModels.map((s) => s.model.id), ['moonshotai/kimi-k2.6']);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].code, 'route-refused');
  assert.equal(diagnostics[0].pattern, 'openrouter/openai/gpt-5');
});

test('scope: a glob that matches a forbidden route reports it once and keeps the allowed matches', () => {
  const { scopedModels, diagnostics } = resolveModelScopeFromModels(['openrouter/**'], [gptOpenrouter, kimi]);
  assert.deepEqual(scopedModels.map((s) => s.model.id), ['moonshotai/kimi-k2.6']);
  assert.deepEqual(diagnostics.map((d) => d.code), ['route-refused']);
});

test('scope: a glob whose only matches are forbidden gives route-refused, not no-match', () => {
  const { scopedModels, diagnostics } = resolveModelScopeFromModels(['openrouter/openai/*'], [gptOpenrouter]);
  assert.deepEqual(scopedModels, []);
  assert.deepEqual(diagnostics.map((d) => d.code), ['route-refused']);
});

test('scope API passes modelProviders through and keeps auth options out of getAvailable', async () => {
  const seen = [];
  const rt = {
    getAvailable: async (providerId, options) => {
      seen.push({ providerId, options });
      return [glmOpenrouter, glmZai];
    },
  };
  const scoped = await resolveModelScope(['z-ai/glm-5'], rt, {
    signal: AbortSignal.timeout(5000),
    modelProviders: { 'z-ai/glm-5': 'zai' },
  });
  assert.deepEqual(scoped.map((s) => s.model.provider), ['zai']);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].providerId, undefined);
  assert.equal(Object.hasOwn(seen[0].options, 'modelProviders'), false);
  assert.ok(seen[0].options.signal instanceof AbortSignal);
});

test('scope API with diagnostics returns route-refused for a forbidden pattern', async () => {
  const rt = { getAvailable: async () => [gptOpenrouter, kimi] };
  const { scopedModels, diagnostics } = await resolveModelScopeWithDiagnostics(['openrouter/openai/gpt-5'], rt);
  assert.deepEqual(scopedModels, []);
  assert.equal(diagnostics[0].code, 'route-refused');
});
