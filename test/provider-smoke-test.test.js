'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runProviderSmokeTest } = require('../src/ai/provider-smoke-test');

test('provider smoke test submits a bounded maintenance inference through the shared request manager', async () => {
  let captured;
  const requestManager = {
    hasModel: model => model === 'verified-model',
    async generate(provider, request, options) {
      captured = { provider, request, options };
      return { text: 'FILBOT_OK', model: 'verified-model', usage: { promptTokens: 12, completionTokens: 3 } };
    }
  };
  const result = await runProviderSmokeTest({ requestManager, provider: 'ollama', model: 'verified-model', maxOutputTokens: 8 });
  assert.equal(captured.request.maxOutputTokens, 8);
  assert.equal(result.success, true);
  assert.equal(result.provider, 'ollama');
  assert.equal(result.inputTokens, 12);
  assert.equal(result.outputTokens, 3);
  assert.equal(captured.options.category, 'maintenance');
  assert.equal(captured.request.maxOutputTokens, 8);
  assert.equal(captured.request.structured, false);
  assert.equal(captured.request.messages.at(-1).content, 'Reply with exactly: FILBOT_OK');
});

test('provider smoke test reports the endpoint actually selected by the load balancer', async () => {
  const requestManager = {
    hasModel: () => true,
    async generate() {
      return { provider: 'openai-compatible-secondary', model: 'secondary-model', text: 'FILBOT_OK' };
    }
  };
  const result = await runProviderSmokeTest({ requestManager, provider: 'openai-compatible-primary', model: 'primary-model' });
  assert.equal(result.provider, 'openai-compatible-secondary');
  assert.equal(result.model, 'secondary-model');
});

test('provider smoke test refuses missing model limits before calling the manager', async () => {
  let invoked = false;
  const requestManager = { hasModel: () => false, async generate() { invoked = true; } };
  await assert.rejects(runProviderSmokeTest({ requestManager, provider: 'ollama', model: 'unknown' }), { code: 'AI_MODEL_LIMITS_REQUIRED' });
  assert.equal(invoked, false);
});

test('provider smoke test rejects empty inference responses', async () => {
  const requestManager = { hasModel: () => true, async generate() { return { text: '  ' }; } };
  await assert.rejects(runProviderSmokeTest({ requestManager, provider: 'ollama', model: 'verified-model' }), { code: 'AI_SMOKE_TEST_EMPTY' });
});


test('provider smoke test permits larger output budgets for reasoning models', async () => {
  let captured;
  const requestManager = { hasModel: () => true, async generate(_provider, request) {
    captured = request; return { text: 'FILBOT_OK' };
  } };
  await runProviderSmokeTest({ requestManager, provider: 'openai-compatible', model: 'openai/gpt-oss-120b' });
  assert.equal(captured.maxOutputTokens, 128);
});
