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

test('uses configured API order and applies each endpoint output-token cap', async () => {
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
    'openai-compatible-primary', 'openai-compatible-primary', 'openai-compatible-primary'
  ]);
  assert.deepEqual(manager.calls.map(call => call.request.maxOutputTokens), [512, 512, 512]);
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

test('profile-analysis endpoint selection stays isolated from the normal chat failover pool', async () => {
  const manager = fakeRequestManager();
  const balancer = createProviderBalancer({ requestManager: manager, getEndpoints: () => endpoints });
  const result = await balancer.generate('ignored', {
    model: 'model-a', messages: [{ role: 'user', content: 'profile batch' }], maxOutputTokens: 128
  }, { category: 'profile_analysis', endpointId: 'openai-compatible-secondary' });
  assert.equal(result.provider, 'openai-compatible-secondary');
  assert.equal(result.model, 'model-b');
  assert.deepEqual(manager.calls.map(call => call.provider), ['openai-compatible-secondary']);

  await assert.rejects(balancer.generate('ignored', {
    model: 'model-a', messages: [{ role: 'user', content: 'invalid profile route' }]
  }, { category: 'profile_analysis', endpointId: 'missing-endpoint' }),
  { code: 'AI_PROFILE_ENDPOINT_UNAVAILABLE' });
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
  assert.equal(status.loadBalancer.strategy, 'configured_order_daily_quota_rotation');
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

test('supports larger endpoint pools and falls through daily exhausted API budgets', async () => {
  const pool = [
    { id: 'api-one', providerType: 'openai-compatible', model: 'model-a', maxOutputTokens: 512 },
    { id: 'api-two', providerType: 'openai-compatible', model: 'model-a', maxOutputTokens: 512 },
    { id: 'api-three', providerType: 'openai-compatible', model: 'model-a', maxOutputTokens: 512 }
  ];
  const manager = fakeRequestManager({ behavior: async (provider, request) => {
    if (provider !== 'api-three') throw Object.assign(new Error('daily cap reached'), { code: 'AI_BUDGET_EXCEEDED' });
    return { provider, model: request.model, text: 'fallback response', usage: null };
  } });
  const balancer = createProviderBalancer({ requestManager: manager, getEndpoints: () => pool });
  const result = await balancer.generate('ignored', {
    model: 'model-a', messages: [{ role: 'user', content: 'hello' }], maxOutputTokens: 100
  });
  assert.equal(result.provider, 'api-three');
  assert.equal(manager.calls.length, 3);
  assert.equal(balancer.status().loadBalancer.configuredEndpoints, 3);
});

test('signals daily exhaustion once after every endpoint daily budget is exhausted and resets on UTC day change', async () => {
  const pool = [
    { id: 'api-one', providerType: 'openai-compatible', model: 'model-a' },
    { id: 'api-two', providerType: 'openai-compatible', model: 'model-a' }
  ];
  let timestamp = Date.UTC(2026, 0, 1, 23, 59);
  let exhausted = 0, reset = 0, quotaAvailable = false;
  const manager = fakeRequestManager({ behavior: async provider => {
    if (quotaAvailable) return { provider, model: 'model-a', text: 'quota reset', usage: null };
    throw Object.assign(new Error('daily cap reached'), { code: 'AI_BUDGET_EXCEEDED' });
  } });
  const balancer = createProviderBalancer({ requestManager: manager, getEndpoints: () => pool,
    now: () => timestamp, onDailyQuotaExhausted: event => { exhausted++; assert.equal(event.endpointIds.length, 2); },
    onDailyQuotaReset: event => { reset++; assert.equal(event.day, '2026-01-02'); } });
  const request = { model: 'model-a', messages: [{ role: 'user', content: 'hello' }] };
  await assert.rejects(balancer.generate('ignored', request), { code: 'AI_DAILY_QUOTA_EXHAUSTED' });
  await assert.rejects(balancer.generate('ignored', request), { code: 'AI_DAILY_QUOTA_EXHAUSTED' });
  assert.equal(exhausted, 1);
  assert.equal(balancer.status().loadBalancer.dailyQuotaExhausted, true);
  timestamp += 2 * 60 * 1000;
  quotaAvailable = true;
  const recovered = await balancer.generate('ignored', request);
  assert.equal(recovered.text, 'quota reset');
  assert.equal(reset, 1);
  assert.equal(balancer.status().loadBalancer.dailyQuotaExhausted, false);
  assert.equal(balancer.status().loadBalancer.awaitingDailyResetProbe, false);
  assert.equal(exhausted, 2);
});

test('does not label a partially unavailable pool as daily quota exhaustion', async () => {
  const pool = [
    { id: 'api-one', providerType: 'openai-compatible', model: 'model-a' },
    { id: 'api-two', providerType: 'openai-compatible', model: 'model-a' }
  ];
  const manager = fakeRequestManager({ behavior: async provider => {
    if (provider === 'api-one') throw Object.assign(new Error('daily cap reached'), { code: 'AI_BUDGET_EXCEEDED' });
    throw Object.assign(new Error('temporary outage'), { status: 503 });
  } });
  const balancer = createProviderBalancer({ requestManager: manager, getEndpoints: () => pool });
  await assert.rejects(balancer.generate('ignored', {
    model: 'model-a', messages: [{ role: 'user', content: 'hello' }]
  }), { status: 503 });
});

test('quarantines an endpoint with an explicit daily quota error until the UTC reset', async () => {
  const pool = [
    { id: 'api-one', providerType: 'openai-compatible', model: 'model-a' },
    { id: 'api-two', providerType: 'openai-compatible', model: 'model-a' }
  ];
  let timestamp = Date.UTC(2026, 0, 1, 23, 59);
  let firstCalls = 0, secondCalls = 0, quotaAvailable = false;
  const manager = fakeRequestManager({ behavior: async provider => {
    if (provider === 'api-one') {
      firstCalls++;
      if (!quotaAvailable) throw Object.assign(new Error('quota exceeded'), { code: 'AI_PROVIDER_HTTP_ERROR', status: 429, providerErrorCode: 'insufficient_quota' });
      return { provider, model: 'model-a', text: 'primary recovered', usage: null };
    }
    secondCalls++;
    return { provider, model: 'model-a', text: 'fallback', usage: null };
  } });
  const balancer = createProviderBalancer({ requestManager: manager, getEndpoints: () => pool, now: () => timestamp });
  const request = { model: 'model-a', messages: [{ role: 'user', content: 'hello' }] };
  assert.equal((await balancer.generate('ignored', request)).provider, 'api-two');
  assert.equal((await balancer.generate('ignored', request)).provider, 'api-two');
  assert.equal(firstCalls, 1, 'daily exhausted endpoint is not retried on every message');
  assert.equal(secondCalls, 2);
  timestamp += 2 * 60 * 1000;
  quotaAvailable = true;
  assert.equal((await balancer.generate('ignored', request)).provider, 'api-one');
  const resetStatus = balancer.status().loadBalancer.endpoints.find(endpoint => endpoint.id === 'api-one');
  assert.equal(resetStatus.dailyQuotaExhausted, false, 'endpoint becomes eligible after the UTC day changes');
  assert.equal(resetStatus.available, true);
  assert.equal(firstCalls, 2);
  assert.equal(secondCalls, 2);
});
