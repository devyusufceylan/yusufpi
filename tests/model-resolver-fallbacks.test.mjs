import test from 'node:test';
import assert from 'node:assert/strict';
import { findInitialModel, findExactModelReferenceMatch, parseModelPattern } from '../core/coding-agent/src/core/model-resolver.js';

const model = (provider, id) => ({ provider, id, name: id });
const refused = model('openrouter', 'anthropic/claude-sonnet-4-5');
const allowed = model('zai', 'glm-custom');
const runtime = (models) => ({
  getModel: (provider, id) => models.find((m) => m.provider === provider && m.id === id),
  hasConfiguredAuth: () => true,
  getAvailableSnapshot: () => models,
});

test('initial selection skips refused scoped and fallback models', async () => {
  const base = { isContinuing: false, modelRuntime: runtime([refused, allowed]) };
  assert.equal((await findInitialModel({ ...base, scopedModels: [{ model: refused }, { model: allowed }] })).model, allowed);
  assert.equal((await findInitialModel({ ...base, scopedModels: [] })).model, allowed);
  assert.equal((await findInitialModel({ ...base, modelRuntime: runtime([refused]), scopedModels: [] })).model, undefined);
});

test('refused saved default reports the selected fallback', async () => {
  const result = await findInitialModel({ scopedModels: [], isContinuing: false, defaultProvider: refused.provider, defaultModelId: refused.id, modelRuntime: runtime([refused, allowed]) });
  assert.equal(result.model, allowed);
  assert.match(result.fallbackMessage, /^Saved default openrouter\/anthropic\/claude-sonnet-4-5 is refused: reaches Claude through openrouter.*\. Using zai\/glm-custom\.$/);
});

test('exact reference and pattern refuse forbidden routes', () => {
  for (const reference of [refused.id, `${refused.provider}/${refused.id}`]) {
    assert.equal(findExactModelReferenceMatch(reference, [refused]), undefined);
    const result = parseModelPattern(reference, [refused]);
    assert.equal(result.model, undefined);
    assert.match(result.warning, /resolves to openrouter\/anthropic\/claude-sonnet-4-5, which is refused: reaches Claude through openrouter/);
  }
  assert.equal(findExactModelReferenceMatch(allowed.id, [allowed]), allowed);
});
