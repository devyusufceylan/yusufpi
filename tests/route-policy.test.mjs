import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Drift guard: core/coding-agent/src/core/route-policy.js must match agent/extensions/lib/vendor-policy.ts.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { createJiti } = await import(pathToFileURL(path.join(root, 'node_modules/jiti/lib/jiti.mjs')).href);
const jiti = createJiti(import.meta.url, {});
const ts = await jiti.import(path.join(root, 'agent/extensions/lib/vendor-policy.ts'));
const js = await import(pathToFileURL(path.join(root, 'core/coding-agent/dist/core/route-policy.js')).href);
const prefs = await import(pathToFileURL(path.join(root, 'core/coding-agent/dist/core/model-preferences.js')).href);

// [provider, model id, expected for routeRefusal: 'allowed' or 'refused']
const ROUTES = [
  ['openrouter', 'openai/gpt-5', 'refused'],
  ['openrouter', 'openai/o3', 'refused'],
  ['openrouter', 'anthropic/claude-opus-4-8', 'refused'],
  ['openrouter', 'google/gemini-3-pro', 'refused'],
  ['openrouter', '~google/gemini-flash-latest', 'refused'],
  ['openrouter', '~anthropic/claude-opus-latest', 'refused'],
  ['openrouter', '~openrouter/auto', 'refused'],
  ['openrouter', 'OpenAI/GPT-5', 'refused'],
  ['openrouter', 'z-ai/glm-5', 'allowed'],
  ['openrouter', 'openai/gpt-oss-120b', 'allowed'],
  ['openrouter', 'google/gemma-3-27b-it', 'allowed'],
  ['openrouter', 'meta-llama/llama-4-maverick', 'allowed'],
  ['anthropic', 'claude-opus-4-8', 'allowed'],
  ['openai', 'gpt-5', 'allowed'],
  ['google', 'gemini-3-pro', 'allowed'],
  ['google', 'gemma-3-27b-it', 'allowed'],
  ['google-vertex', 'claude-sonnet-4-5', 'allowed'],
  ['google-antigravity', 'claude-opus-4-8', 'allowed'],
  ['google-antigravity', 'gemini-3-pro', 'allowed'],
  ['openai-codex', 'gpt-5', 'allowed'],
  ['google-gemini-cli', 'gemini-2.5-pro', 'allowed'],
  ['github-copilot', 'claude-sonnet-4', 'allowed'],
  ['github-copilot', 'gpt-5', 'allowed'],
  ['vercel-ai-gateway', 'anthropic/claude-opus-4-8', 'refused'],
  ['amazon-bedrock', 'anthropic.claude-3-5-sonnet', 'refused'],
  ['deepinfra', 'anthropic/claude-sonnet-4', 'refused'],
  ['zai', 'glm-5', 'allowed'],
  ['deepseek', 'deepseek-chat', 'allowed'],
  ['xiaomi', 'mimo-v2', 'allowed'],
  ['groq', 'openai/gpt-oss-120b', 'allowed'],
  ['ollama', 'llama3', 'allowed'],
];

const OPTIONS = [undefined, { subscription: false }, { subscription: true }];

test('the table has at least 24 routes', () => {
  assert.ok(ROUTES.length >= 24, `only ${ROUTES.length} rows`);
});

test('the JS port returns the same reason as vendor-policy.ts for every route, with and without subscription', () => {
  for (const [provider, id] of ROUTES) {
    const route = `${provider}/${id}`;
    for (const opts of OPTIONS) {
      assert.equal(js.forbiddenPaidRoute(route, opts), ts.forbiddenPaidRoute(route, opts), `${route} ${JSON.stringify(opts)}`);
    }
  }
});

test('the JS port exports the same provider sets as vendor-policy.ts', () => {
  for (const name of ['SUBSCRIPTION_PROVIDERS', 'SUBSCRIPTION_AGGREGATOR_PROVIDERS', 'FIRST_PARTY_PROVIDERS']) {
    assert.deepEqual([...js[name]].sort(), [...ts[name]].sort(), name);
  }
});

test('routeRefusal agrees with the expected column, and a refusal carries the policy reason', () => {
  for (const [provider, id, expected] of ROUTES) {
    const refusal = prefs.routeRefusal(provider, id);
    assert.equal(refusal === undefined ? 'allowed' : 'refused', expected, `${provider}/${id}`);
    if (refusal !== undefined) assert.equal(refusal, ts.forbiddenPaidRoute(`${provider}/${id}`, { subscription: true }));
  }
});
