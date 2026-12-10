'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createProviderBalancer } = require('../src/ai/provider-balancer');

function fakeRequestManager({ behavior = null } = {}) {
  const active = [];
  const calls = [];
  const providers = {};
  return {
    calls,
    status() {
      return { active: active.map(item => ({ provider: item.provider })),
        queued: [], providers: Object.fromEntries(Object.entries(providers).map(([key, value]) => [key, { ...value }])) };
    },
    hasModel: model => ['model-a', 'model-b'].includes(model),
    async generate(provider, request) {
      const entry = { provider, request };
      calls.push(entry);
      active.push(entry);
      try {
        if (behavior) return await behavior(provider, request, entry);
        return { provider, model: request.model, text: 'ok', usage: null };
      } finally {
        const index = active.indexOf(entry);
        if (index >= 0) active.splice(index, 1);
      }
    },
    pause() {}, resume() {}, cancel() { return true; }, cancelByCategory() { return 0; },
    cancelAll() { return 0; }, close() {}
  };
}

const endpoints = [
  { id: 'openai-compatible-primary', providerType: 'openai-compatible', model: 'model-a', maxOutputTokens: 512 },
  { id: 'openai-compatible-secondary', providerType: 'openai-compatible', model: 'model-b', maxOutputTokens: 256 }
];

test('balances concurrent requests by least active load and uses a rotating tie-breaker', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const manager = fakeRequestManager({ behavior: async (provider, request) => {
    await gate;
    return { provider, model: request.model, text: 'ok', usage: null };
  } });
  const balancer = createProviderBalancer({ requestManager: manager, getEndpoints: () => endpoints });
  const request = n => ({ model: 'model-a', messages: [{ role: 'user', content: String(n) }], maxOutputTokens: 800 });
  const first = balancer.generate('ignored', request(1));
  const second = balancer.generate('ignored', request(2));
  const third = balancer.generate('ignored', request(3));
  assert.deepEqual(manager.calls.map(call => call.provider), [
    'openai-compatible-primary', 'openai-compatible-secondary', 'openai-compatible-primary'
  ]);
  assert.equal(manager.calls[0].request.maxOutputTokens, 512);
  assert.equal(manager.calls[1].request.maxOutputTokens, 256);
  release();
  await Promise.all([first, second, third]);
});

test('fails over on explicit unavailable responses and returns the successful endpoint identity', async () => {
  let firstCalls = 0;
  const manager = fakeRequestManager({ behavior: async (provider, request) => {
    if (provider.endsWith('-primary')) {
      firstCalls++;
      const error = new Error('temporarily unavailable');
      error.status = 503;
      throw error;
    }
    return { provider, model: request.model, text: 'secondary answer', usage: null };
  } });
  const balancer = createProviderBalancer({ requestManager: manager, getEndpoints: () => endpoints });
  const result = await balancer.generate('ignored', {
    model: 'model-a', messages: [{ role: 'user', content: 'hello' }], maxOutputTokens: 100
  });
  assert.equal(firstCalls, 1);
  assert.equal(result.provider, 'openai-compatible-secondary');
  assert.equal(result.model, 'model-b');
  assert.equal(result.text, 'secondary answer');
  assert.equal(manager.calls.length, 2);
});

test('does not replay an ambiguous network failure, but routes later requests to the healthy endpoint', async () => {
  let fail = true;
  const manager = fakeRequestManager({ behavior: async (provider, request) => {
    if (provider.endsWith('-primary') && fail) throw new Error('connection lost');
    return { provider, model: request.model, text: 'ok', usage: null };
  } });
  const balancer = createProviderBalancer({ requestManager: manager, getEndpoints: () => endpoints });
  const request = { model: 'model-a', messages: [{ role: 'user', content: 'hello' }], maxOutputTokens: 64 };
  await assert.rejects(balancer.generate('ignored', request), /connection lost/u);
  assert.equal(manager.calls.length, 1);
  fail = false;
  const result = await balancer.generate('ignored', request);
  assert.equal(result.provider, 'openai-compatible-secondary');
  assert.equal(manager.calls.length, 2);
});

test('context-limit rejection can be tried on another model before provider dispatch', async () => {
  const manager = fakeRequestManager({ behavior: async (provider, request) => {
    if (provider.endsWith('-primary')) {
      const error = new Error('context too large');
      error.code = 'AI_CONTEXT_LIMIT';
      throw error;
    }
    return { provider, model: request.model, text: 'ok', usage: null };
  } });
  const balancer = createProviderBalancer({ requestManager: manager, getEndpoints: () => endpoints });
  const result = await balancer.generate('ignored', {
    model: 'model-a', messages: [{ role: 'user', content: 'long input' }], maxOutputTokens: 64
  });
  assert.equal(result.provider, 'openai-compatible-secondary');
});

test('reports endpoint load without exposing endpoint URLs or credentials', () => {
  const manager = fakeRequestManager();
  const balancer = createProviderBalancer({ requestManager: manager, getEndpoints: () => endpoints });
  const status = balancer.status();
  assert.equal(status.loadBalancer.configuredEndpoints, 2);
  assert.equal(status.loadBalancer.strategy, 'least_active_round_robin_tiebreak');
  assert.equal(status.loadBalancer.endpoints[0].model, 'model-a');
  assert.doesNotMatch(JSON.stringify(status.loadBalancer), /https?:|api[_-]?key|secret/u);
});

test('rejects empty or invalid endpoint pools', async () => {
  const manager = fakeRequestManager();
  const empty = createProviderBalancer({ requestManager: manager, getEndpoints: () => [] });
  await assert.rejects(empty.generate('ignored', { model: 'model-a', messages: [{ role: 'user', content: 'x' }] }),
    { code: 'AI_PROVIDER_UNAVAILABLE' });
  const invalid = createProviderBalancer({ requestManager: manager, getEndpoints: () => [
    { id: 'same', providerType: 'openai-compatible', model: 'model-a' },
    { id: 'same', providerType: 'openai-compatible', model: 'model-b' }
  ] });
  assert.throws(() => invalid.status(), /Invalid AI provider pool endpoint/u);
});
