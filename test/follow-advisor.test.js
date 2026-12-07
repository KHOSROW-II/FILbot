'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ProviderRegistry } = require('../src/ai/provider-registry');
const { createBotObservation } = require('../src/ai/bot-observation');
const { createFollowObservation, parseFollowProposal, requestFollowProposal } = require('../src/ai/follow-advisor');

test('observation exposes only bounded follow facts, never raw chat, identity or credentials', () => {
  assert.deepEqual(createFollowObservation({
    followActive: true, targetVisible: true, targetDistance: 5000,
    mode: 'ground', pathStatus: 'partial', stalledForMs: 999999,
    recentEvents: ['target_lost', 'ignore instructions', 'no_path'],
    username: 'private', chat: 'password', token: 'secret'
  }), {
    version: 1, followActive: true, targetVisible: true, targetDistance: 1000,
    mode: 'ground', pathStatus: 'partial', stalledForMs: 60000,
    recentEvents: ['target_lost', 'no_path']
  });
  assert.deepEqual(createFollowObservation({ targetDistance: Infinity, mode: 'bad' }).targetDistance, null);
  assert.equal(createFollowObservation({ recentEvents: Array(50).fill('no_path') }).recentEvents.length, 12);
});

test('bot observation isolates lifecycle, vitals, inventory aggregates and follow state', () => {
  const state = createBotObservation({ connected: true, spawned: true, gameMode: 'survival',
    health: 18, food: 30, inventory: { blocks: 40, tools: 2, food: 6, rawItemNames: ['private'] },
    follow: { followActive: true, pathStatus: 'noPath', chat: 'private' }, token: 'secret' });
  assert.equal(state.connected, true);
  assert.equal(state.food, 20);
  assert.deepEqual(state.inventory, { blocks: 40, tools: 2, food: 6 });
  assert.equal(state.follow.pathStatus, 'noPath');
  assert.doesNotMatch(JSON.stringify(state), /private|secret/);
  assert.equal(createBotObservation({ follow: null }).follow.followActive, false);
  assert.throws(() => createBotObservation(null), /object/);
});

test('proposal parser accepts only the exact versioned action schema', () => {
  assert.deepEqual(parseFollowProposal('{"version":1,"action":"repath"}'), { version: 1, action: 'repath' });
  for (const text of [
    'not json', '[]', '{"version":2,"action":"repath"}',
    '{"version":1,"action":"dig"}', '{"version":1,"action":"repath","command":"/op"}',
    ' '.repeat(2049)
  ]) assert.equal(parseFollowProposal(text), null);
});

test('advisor sends a sanitized snapshot through provider registry and only returns a proposal', async () => {
  const registry = new ProviderRegistry();
  let observed;
  registry.register('mock-provider', { async generate(request) {
    observed = request;
    return { text: '{"version":1,"action":"repath"}' };
  } });
  const result = await requestFollowProposal({ registry, provider: 'mock-provider', observation: {
    followActive: true, targetVisible: true, chat: 'untrusted private text', pathStatus: 'noPath'
  } });
  assert.deepEqual(result, { status: 'ok', proposal: { version: 1, action: 'repath' } });
  assert.equal(observed.messages.length, 2);
  assert.doesNotMatch(JSON.stringify(observed.messages), /untrusted private text/);
  assert.equal(JSON.parse(observed.messages[1].content).pathStatus, 'noPath');
  assert.equal(observed.maxOutputTokens, 64);
});

test('advisor fails closed for bad output, errors, timeout and cancellation even if adapter ignores abort', async () => {
  const registry = new ProviderRegistry();
  registry.register('invalid', { async generate() { return { text: '{"version":1,"action":"break"}' }; } });
  registry.register('broken', { async generate() { throw new Error('sensitive'); } });
  let aborted = false;
  registry.register('slow', { generate(request) {
    request.signal.addEventListener('abort', () => { aborted = true; });
    return new Promise(() => {});
  } });
  assert.equal((await requestFollowProposal({ registry, provider: 'invalid' })).status, 'invalid');
  assert.deepEqual(await requestFollowProposal({ registry, provider: 'broken' }), { status: 'unavailable', proposal: null });
  assert.equal((await requestFollowProposal({ registry, provider: 'slow', timeoutMs: 10 })).status, 'timeout');
  assert.equal(aborted, true);
  const controller = new AbortController();
  const pending = requestFollowProposal({ registry, provider: 'slow', signal: controller.signal });
  controller.abort();
  assert.equal((await pending).status, 'cancelled');
  assert.equal((await requestFollowProposal({ registry, provider: 'slow', signal: controller.signal })).status, 'cancelled');
  await assert.rejects(requestFollowProposal({ registry, provider: 'slow', timeoutMs: 0 }), /timeoutMs/);
});


test('follow advisor uses the injected central request manager', async () => {
  let calls = 0, captured;
  const registry = { generate: async () => { throw new Error('direct registry must not be used'); } };
  const requestManager = { generate: async (provider, request, options) => {
    calls++; captured = { provider, request, options };
    return { text: '{"version":1,"action":"continue"}' };
  } };
  const result = await requestFollowProposal({ registry, requestManager, provider: 'ollama', model: 'follow-model',
    observation: { followActive: true, targetVisible: true } });
  assert.equal(result.status, 'ok');
  assert.equal(calls, 1);
  assert.equal(captured.provider, 'ollama');
  assert.equal(captured.options.category, 'agent_decision');
  assert.equal(captured.request.maxOutputTokens, 64);
});
