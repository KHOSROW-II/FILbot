'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  parseOfflineRows,
  readOfflineChatMessages
} = require('../tools/recover-player-profile');
const { createOfflineProfileRecovery } = require('../src/social/offline-profile-recovery');

const HOST = 'mc.example.test';
const PORT = 25565;
const PLAYER = 'Alice';
const SERVER = HOST + ':' + PORT;

function row(overrides = {}) {
  return {
    timestamp: new Date(1700000000000).toISOString(),
    server: SERVER,
    player: PLAYER,
    position: 'chat',
    verified: true,
    message: 'I usually help new players when they get stuck.',
    ...overrides
  };
}

test('offline row parser scopes by player and server, deduplicates, and filters high-risk secrets', () => {
  const lines = [
    row(),
    row({ timestamp: new Date(1700000001000).toISOString(), message: 'I enjoy explaining redstone to new players.' }),
    row({ player: 'Bob' }),
    row({ server: 'other.example.test:25565' }),
    row({ message: 'My password is not safe to share.' }),
    row({ message: 'I was born in Tehran.' }),
    row({ timestamp: 'invalid' }),
    row()
  ].map(item => JSON.stringify(item)).join('\n');

  const result = parseOfflineRows(lines, { player: 'alice', server: SERVER, maxMessages: 24 });
  assert.equal(result.messages.length, 2);
  assert.equal(result.totalEligible, 2);
  assert.equal(result.skippedSensitive, 1);
  assert.equal(result.skippedPrivate, 1);
  assert.ok(result.wrongScope >= 2);
  assert.equal(result.messages[0].text, 'I usually help new players when they get stuck.');
});

test('offline reader uses only the selected player log and refuses unsafe file permissions', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-offline-recovery-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'data', 'offline-logs');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await fs.chmod(path.join(root, 'data'), 0o700);
  await fs.chmod(directory, 0o700);
  const filename = path.join(directory, 'alice.jsonl');
  const data = [
    row(),
    row({ timestamp: new Date(1700000001000).toISOString(), message: 'I enjoy explaining redstone to new players.' })
  ].map(item => JSON.stringify(item)).join('\n') + '\n';
  await fs.writeFile(filename, data, { mode: 0o600 });
  await fs.chmod(filename, 0o600);

  const result = await readOfflineChatMessages({ root, host: HOST, port: PORT, player: PLAYER });
  assert.equal(result.status, 'ready');
  assert.equal(result.messages.length, 2);

  await fs.chmod(filename, 0o644);
  await assert.rejects(
    readOfflineChatMessages({ root, host: HOST, port: PORT, player: PLAYER }),
    { code: 'OFFLINE_LOG_UNSAFE' }
  );
});

test('offline AI recovery uses the configured request manager and writes facts through the live encrypted store', async () => {
  const messages = [
    { at: 1700000000000, text: 'I usually help new players when they get stuck.' },
    { at: 1700000001000, text: 'I enjoy explaining redstone and server mechanics to newcomers.' },
    { at: 1700000002000, text: 'I prefer working together on community farms rather than building alone.' }
  ];
  const facts = [];
  let request;
  let storedPlayer = '';
  const providerResponse = JSON.stringify({
    version: 1,
    privateMessageIndexes: [0, 1, 2],
    items: [
      {
        category: 'psychology_inferred',
        value: 'Patient and collaborative in player interactions',
        confidence: 'strong',
        evidence: [messages[0].text, messages[2].text]
      },
      {
        category: 'social_behavior',
        value: 'Often helps newer players and explains game mechanics',
        confidence: 'strong',
        evidence: [messages[0].text, messages[1].text]
      }
    ]
  });
  const recovery = createOfflineProfileRecovery({
    requestManager: {
      async generate(provider, body, options) {
        request = { provider, body, options };
        return { text: providerResponse, provider: 'primary-api', model: 'test-model' };
      }
    },
    getProvider: () => 'primary-api',
    getModel: () => 'test-model',
    getEndpointId: () => 'profile-engine',
    profileStore: {
      async recordSemanticFacts({ player, facts: incoming }) {
        storedPlayer = player;
        facts.push(...incoming);
        return { saved: incoming.length, updated: 0 };
      },
      async get(player) {
        assert.equal(player, PLAYER);
        return { semanticFacts: facts };
      }
    },
    readMessages: async input => {
      assert.equal(input.player, PLAYER);
      assert.equal(input.host, HOST);
      return { status: 'ready', messages, totalEligible: 3, skippedSensitive: 1, skippedPrivate: 2 };
    },
    isAvailable: () => true,
    now: () => 1800000000000
  });

  const result = await recovery.recover({ player: PLAYER, host: HOST, port: PORT });
  assert.equal(result.status, 'recovered');
  assert.equal(result.messages, 3);
  assert.equal(result.skippedSensitive, 1);
  assert.equal(result.skippedPrivate, 2);
  assert.equal(result.saved, 2);
  assert.deepEqual(result.facts.map(item => item.category), ['psychology_inferred', 'social_behavior']);
  assert.equal(storedPlayer, PLAYER);
  assert.equal(request.provider, 'primary-api');
  assert.equal(request.body.model, 'test-model');
  assert.equal(request.options.category, 'profile_analysis');
  assert.equal(request.options.endpointId, 'profile-engine');
  assert.equal(request.body.maxOutputTokens, 512);
  assert.equal(request.body.messages[0].content.includes('psychology_inferred'), true);
});

test('offline AI recovery requires availability, a ready encrypted store, and prevents overlapping runs', async () => {
  const unavailable = createOfflineProfileRecovery({
    requestManager: { async generate() { throw new Error('must not dispatch'); } },
    getProvider: () => 'primary-api',
    getModel: () => 'test-model',
    profileStore: { async get() {}, async recordSemanticFacts() {}, enabled: () => true },
    readMessages: async () => ({ status: 'ready', messages: [] }),
    isAvailable: () => false
  });
  assert.deepEqual(await unavailable.recover({ player: PLAYER, host: HOST, port: PORT }), { status: 'ai_unavailable' });

  let readCount = 0;
  const notReady = createOfflineProfileRecovery({
    requestManager: { async generate() { throw new Error('must not dispatch'); } },
    getProvider: () => 'primary-api',
    getModel: () => 'test-model',
    profileStore: { async get() {}, async recordSemanticFacts() {}, enabled: () => false },
    profileReady: Promise.resolve(false),
    readMessages: async () => { readCount++; throw new Error('must not read logs'); },
    isAvailable: () => true
  });
  assert.deepEqual(await notReady.recover({ player: PLAYER, host: HOST, port: PORT }), { status: 'profile_store_unavailable' });
  assert.equal(readCount, 0);

  let started;
  const startedPromise = new Promise(resolve => { started = resolve; });
  let releaseRead;
  const pendingRead = new Promise(resolve => { releaseRead = resolve; });
  const recovery = createOfflineProfileRecovery({
    requestManager: { async generate() { throw new Error('must not dispatch without messages'); } },
    getProvider: () => 'primary-api',
    getModel: () => 'test-model',
    profileStore: { async get() {}, async recordSemanticFacts() {}, enabled: () => true },
    profileReady: Promise.resolve(true),
    readMessages: async () => {
      readCount++;
      started();
      return pendingRead;
    },
    isAvailable: () => true
  });
  const first = recovery.recover({ player: PLAYER, host: HOST, port: PORT });
  await startedPromise;
  assert.deepEqual(await recovery.recover({ player: PLAYER, host: HOST, port: PORT }), { status: 'busy' });
  releaseRead({ status: 'no_eligible_messages', messages: [] });
  assert.equal((await first).status, 'no_eligible_messages');
  assert.equal(recovery.status().running, false);
  assert.equal(readCount, 1);
});
