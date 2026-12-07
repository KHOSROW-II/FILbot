'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createManagedProviderRegistry } = require('../src/ai/managed-provider-registry');

function fakeRegistry() {
  const providers = new Map([['ollama', { name: 'first' }]]);
  return {
    providers,
    has: id => providers.has(id),
    get: id => { if (!providers.has(id)) throw new Error('unknown provider'); return providers.get(id); },
    list: () => [...providers.keys()].sort(),
    register(id, adapter) { if (providers.has(id)) throw new Error('duplicate'); providers.set(id, adapter); },
    async generate(id, request) { return { provider: id, text: request.messages[0].content }; }
  };
}

test('routes generation through the process request manager with category and cancellation', async () => {
  const registry = fakeRegistry();
  const controller = new AbortController();
  const observed = [];
  const manager = {
    submit(provider, request, options) {
      observed.push({ provider, request, options });
      return { promise: Promise.resolve({ provider, text: 'managed' }) };
    }
  };
  const facade = createManagedProviderRegistry({
    registry,
    getRequestManager: () => manager
  });
  const request = { model: 'model-a', messages: [{ role: 'user', content: 'private' }], signal: controller.signal };
  const result = await facade.generate('ollama', request, { category: 'interactive_chat' });
  assert.equal(result.text, 'managed');
  assert.equal(observed.length, 1);
  assert.equal(observed[0].provider, 'ollama');
  assert.equal(observed[0].request, request);
  assert.equal(observed[0].options.category, 'interactive_chat');
  assert.equal(observed[0].options.signal, controller.signal);
});

test('defaults agent calls to agent_decision and uses direct registry only before manager startup', async () => {
  const registry = fakeRegistry();
  let manager = null;
  const observed = [];
  const facade = createManagedProviderRegistry({
    registry,
    getRequestManager: () => manager
  });
  const direct = await facade.generate('ollama', { messages: [{ role: 'user', content: 'direct' }] });
  assert.equal(direct.text, 'direct');

  manager = {
    submit(provider, request, options) {
      observed.push(options.category);
      return { promise: Promise.resolve({ provider, text: 'queued' }) };
    }
  };
  const queued = await facade.generate('ollama', { messages: [{ role: 'user', content: 'queued' }] });
  assert.equal(queued.text, 'queued');
  assert.deepEqual(observed, ['agent_decision']);
});

test('provider reload mutates the live underlying map without replacing the facade', async () => {
  const registry = fakeRegistry();
  const facade = createManagedProviderRegistry({ registry, getRequestManager: () => null });
  const original = facade;
  facade.providers = new Map([['openai-compatible', { name: 'second' }]]);
  assert.equal(facade, original);
  assert.deepEqual(facade.list(), ['openai-compatible']);
  assert.equal(facade.get('openai-compatible').name, 'second');
});
