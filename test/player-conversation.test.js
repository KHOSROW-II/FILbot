'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createIdentityResolver } = require('../src/social/identity');
const { scopeForServer } = require('../src/social/memory-store');
const { parsePlayerConversationReply, createPlayerConversation } = require('../src/ai/player-conversation');

const profile = {
  id: 'test',
  version: 1,
  displayName: 'Test',
  description: 'Test conversation persona.',
  identity: { summary: 'An automated Minecraft bot.' },
  personality: { traits: ['helpful'], communicationStyle: 'Short and clear.' },
  behavior: { initiative: 'reactive', riskTolerance: 'low' },
  speech: { language: 'English', tone: 'friendly', humor: 'low', responseLength: 'short', social: 'responsive' },
  boundaries: { neverDo: ['Never claim to be human.'], requiresApproval: ['World changes.'] },
  prompt: { version: 1, text: 'Be concise.' },
  messages: { greeting: 'Hi, I am FILbot, a bot.', response: 'I am FILbot, a bot.' }
};

function makeConversation({ generate, now = () => 100000, cooldownMs = 10000, timeoutMs = 1000, validateIdentity = () => false } = {}) {
  const requests = [];
  const registry = {
    has: () => true,
    async generate(provider, request) {
      requests.push({ provider, request });
      return generate ? generate(provider, request) : { text: JSON.stringify({ version: 1, reply: 'Hello! I am FILbot.' }) };
    }
  };
  const instance = createPlayerConversation({
    registry,
    getProvider: () => 'ollama',
    getModel: () => 'test-model',
    getProfile: () => profile,
    cooldownMs,
    timeoutMs,
    now, validateIdentity
  });
  return { instance, requests };
}

test('reply parser accepts only a bounded plain public-chat response', () => {
  assert.deepEqual(parsePlayerConversationReply('{"version":1,"reply":"Hello!"}'), { version: 1, reply: 'Hello!' });
  for (const value of [
    'not json',
    '{"version":2,"reply":"Hello"}',
    '{"version":1,"reply":"/op player"}',
    '{"version":1,"reply":"hello\\nworld"}',
    '{"version":1,"reply":" "}',
    '{"version":1,"reply":"ok","command":"/op"}',
    '{"version":1,"reply":"' + 'x'.repeat(241) + '"}',
    JSON.stringify({ version: 1, reply: 'سلام'.repeat(61) })
  ]) assert.equal(parsePlayerConversationReply(value), null);
});

test('only a ready, valid player who mentions the bot can trigger model conversation', async () => {
  const { instance, requests } = makeConversation();
  assert.equal(await instance.respond({ sender: 'Alice', botName: 'FILbot', message: 'hello', ready: true }), null);
  assert.equal(await instance.respond({ sender: 'FILbot', botName: 'FILbot', message: '@FILbot hi', ready: true }), null);
  assert.equal(await instance.respond({ sender: 'Alice', botName: 'FILbot', message: '@FILbot hi', ready: false }), null);
  assert.equal(await instance.respond({ sender: 'Alice', botName: 'FILbot', message: '@FILbot hi', ready: true }), 'Hello! I am FILbot.');
  assert.equal(requests.length, 1);
});

test('provider receives only the addressed player message and bounded public context, not identities or secrets', async () => {
  const { instance, requests } = makeConversation();
  await instance.respond({
    sender: 'SecretPlayerName',
    botName: 'FILbot',
    message: 'Hey FILbot, what can you do?',
    ready: true,
    context: {
      gameMode: 'creative',
      onlinePlayers: 12,
      server: 'private.example',
      coordinates: { x: 1, y: 2, z: 3 },
      password: 'secret'
    }
  });
  const request = requests[0].request;
  const serialized = JSON.stringify(request.messages);
  assert.match(serialized, /creative/);
  assert.match(serialized, /what can you do/);
  assert.doesNotMatch(serialized, /SecretPlayerName|private\.example|password|secret|coordinates/);
  assert.match(request.messages[0].content, /Persona settings/);
  assert.equal(request.maxOutputTokens, 80);
});

test('conversation history is local, per-player, bounded by the player cooldown and clearable', async () => {
  let time = 100000;
  const resolver = createIdentityResolver({ server: scopeForServer('example.test', 25565), now: () => time });
  const player = { username: 'Alice', uuid: '12345678-1234-4234-8234-123456789abc' };
  const identity = resolver.issue(resolver.observeJoin(player), 'verified');
  const { instance, requests } = makeConversation({ now: () => time, validateIdentity: resolver.isCurrent });
  assert.equal(await instance.respond({ sender: 'Alice', identityContext: identity, botName: 'FILbot', message: '@FILbot hi', ready: true }), 'Hello! I am FILbot.');
  assert.equal(instance.snapshot().rememberedPlayers, 1);
  time += 1000;
  assert.equal(await instance.respond({ sender: 'Alice', identityContext: identity, botName: 'FILbot', message: '@FILbot again', ready: true }), null);
  time += 20000;
  assert.equal(await instance.respond({ sender: 'Alice', identityContext: identity, botName: 'FILbot', message: '@FILbot again', ready: true }), 'Hello! I am FILbot.');
  assert.equal(requests[1].request.messages.filter(message => message.role !== 'system').length, 3);
  instance.clear();
  assert.deepEqual(instance.snapshot(), { rememberedPlayers: 0, pendingPlayers: 0 });
});

test('invalid model output and provider errors fail closed without sending chat', async () => {
  const invalid = makeConversation({ generate: async () => ({ text: '{"version":1,"reply":"/gamemode creative"}' }) });
  assert.equal(await invalid.instance.respond({ sender: 'Alice', botName: 'FILbot', message: '@FILbot hi', ready: true }), null);
  assert.equal(invalid.instance.snapshot().rememberedPlayers, 0);

  const failed = makeConversation({ generate: async () => { throw new Error('private provider detail'); } });
  assert.equal(await failed.instance.respond({ sender: 'Alice', botName: 'FILbot', message: '@FILbot hi', ready: true }), null);
});

test('timeout aborts provider work and returns no reply', async () => {
  let wasAborted = false;
  const { instance } = makeConversation({
    timeoutMs: 100,
    generate: (provider, request) => new Promise(() => {
      request.signal.addEventListener('abort', () => { wasAborted = true; });
    })
  });
  assert.equal(await instance.respond({ sender: 'Alice', botName: 'FILbot', message: '@FILbot hi', ready: true }), null);
  assert.equal(wasAborted, true);
  assert.equal(instance.snapshot().rememberedPlayers, 0);
});

test('clear cancels an in-flight response', async () => {
  let resolveResponse;
  let observedSignal;
  const { instance } = makeConversation({
    generate: (provider, request) => {
      observedSignal = request.signal;
      return new Promise(resolve => { resolveResponse = resolve; });
    }
  });
  const pending = instance.respond({ sender: 'Alice', botName: 'FILbot', message: '@FILbot hi', ready: true });
  instance.clear();
  assert.equal(observedSignal.aborted, true);
  resolveResponse({ text: '{"version":1,"reply":"too late"}' });
  assert.equal(await pending, null);
});
