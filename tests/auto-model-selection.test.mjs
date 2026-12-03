import test from 'node:test';
import assert from 'node:assert/strict';
import { selectAutoModel, selectAutoTeamPlan, isAutoModelSelector } from '../core/coding-agent/src/core/auto-model.js';
import { findInitialModel, resolveCliModel } from '../core/coding-agent/src/core/model-resolver.js';
import { registerHooks } from 'node:module';
const model = (provider, id, input = 0.2, output = 0.4) => ({ provider, id, contextWindow: 131072, cost: { input, output } });
const choose = (models, role = 'main') => selectAutoModel(models, { role });
test('known sufficient context beats unknown, which remains eligible alone', () => {
  const unknown = { ...model('custom', 'a'), contextWindow: undefined };
  const known = model('custom', 'z');
  assert.equal(choose([unknown, known]).id, 'z');
  assert.equal(choose([unknown]).id, 'a');
});
test('legwork prefers sufficient context over an equally priced fast model with unknown context', () => {
  const unknown = { ...model('custom', 'fast'), contextWindow: undefined };
  const sufficient = model('custom', 'ordinary');
  assert.equal(choose([unknown, sufficient], 'legwork').id, 'ordinary');
  assert.equal(choose([unknown], 'legwork').id, 'fast');
});
test('equal scores use ASCII route order', () => {
  assert.equal(choose([model('custom', 'a'), model('custom', 'Z')]).id, 'Z');
});
test('OpenRouter blocks paid vendor routes including free aliases', () => {
  const rows = [model('openrouter','openai/gpt-5:free',0,0), model('openrouter','deepseek/deepseek-chat',.2,.4)];
  assert.equal(choose(rows).id, 'deepseek/deepseek-chat');
  assert.equal(choose(rows.slice(0,1)), null);
  assert.ok(selectAutoModel(rows.slice(0,1), { paidVendors:'allow' }));
});
for (const [provider,id] of [['deepseek','deepseek-chat'],['friendli','zai-org/GLM-5.3-Flash'],['openai-codex','gpt-5.5']]) {
  test(`${provider} alone serves every role`, () => {
    const plan = selectAutoTeamPlan([model(provider,id)]);
    for (const selected of Object.values(plan)) assert.equal(selected.provider, provider);
  });
}
test('multi-provider routing favours capable and free fast models', () => {
  const rows = [model('openrouter','qwen/qwen-flash:free',0,0),model('deepseek','deepseek-chat'),model('openai-codex','gpt-5.5')];
  const plan = selectAutoTeamPlan(rows);
  assert.equal(plan.legwork.id,'qwen/qwen-flash:free');
  assert.equal(plan.decision.id,'qwen/qwen-flash:free');
  assert.ok(plan.main && plan.helper);
});
test('main without a session model uses main ranking, not legwork ranking', async () => {
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    return specifier === '@yunuspi/coding-agent'
      ? { url: new URL('../core/coding-agent/src/index.js', import.meta.url).href, shortCircuit: true }
      : nextResolve(specifier, context);
  } });
  let resolveRoleRoute;
  try { ({ resolveRoleRoute } = await import('../agent/extensions/lib/team.ts')); }
  finally { hooks.deregister(); }
  const rows = [model('openrouter','qwen/qwen-flash:free',0,0), model('openai-codex','gpt-5.5')];
  const main = choose(rows, 'main');
  assert.notEqual(main.id, choose(rows, 'legwork').id);
  assert.equal(resolveRoleRoute('main', { helper: 'inherit', legwork: 'inherit' }, undefined, rows), `${main.provider}/${main.id}`);
  const paid = [model('openrouter', 'openai/gpt-5:free', 0, 0)];
  const team = { helper: 'auto', legwork: 'inherit', paidVendors: 'allow' };
  assert.equal(resolveRoleRoute('helper', team, undefined, paid), 'openrouter/openai/gpt-5:free');
  assert.equal(resolveRoleRoute('helper', { ...team, helper: 'openrouter/openai/gpt-5:free' }, undefined, paid), 'openrouter/openai/gpt-5:free');
  assert.throws(() => resolveRoleRoute('helper', { ...team, paidVendors: 'block', helper: 'openrouter/openai/gpt-5:free' }, undefined, paid));
});
test('empty selection and startup degrade without a provider', async () => {
  assert.equal(choose([]),null);
  assert.deepEqual(Object.values(selectAutoTeamPlan([])),[null,null,null,null]);
  assert.equal(isAutoModelSelector('auto'),true);
  const runtime = { getAvailableSnapshot: () => [], getModels: () => [] };
  assert.equal(resolveCliModel({cliModel:'auto', modelRuntime:runtime}).model, undefined);
  assert.equal((await findInitialModel({ scopedModels:[], modelRuntime:runtime })).model,undefined);
});
