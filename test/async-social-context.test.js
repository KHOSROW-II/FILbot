'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createAsyncMemoryStore } = require('../src/social/async-memory-store');
const { createAsyncSocialContext } = require('../src/social/async-social-context');
const { scopeForServer } = require('../src/social/memory-store');
const { createSocialContext } = require('../src/social/social-context');
const { createPlayerConversation } = require('../src/ai/player-conversation');
const { createProfileRegistry } = require('../src/ai/profile-registry');
const { createSocialInitiative } = require('../src/social/initiative');

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-async-social-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let time = 2_000_000_000_000;
  const now = () => time;
  const server = scopeForServer('memory-test.example', 25565);
  let memory = createAsyncMemoryStore({ directory, server, now });
  await memory.initialize();
  t.after(async () => {
    try { if (memory.status().state !== 'closed') await memory.close(); } catch (_) {}
  });
  return {
    directory, server, now,
    advance(ms) { time += ms; },
    get memory() { return memory; },
    async reopen() {
      if (memory.status().state !== 'closed') await memory.close();
      memory = createAsyncMemoryStore({ directory, server, now });
      await memory.initialize();
      return memory;
    }
  };
}

async function waitFor(fn, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw Error('Timed out waiting for social operation');
}

function makeConversation(social, now, generate) {
  const profile = createProfileRegistry().get('default');
  return createPlayerConversation({
    registry: { has: () => true, generate },
    getProvider: () => 'mock',
    getModel: () => 'test',
    getProfile: () => profile,
    cooldownMs: 10000,
    timeoutMs: 3000,
    now,
    socialContext: social
  });
}

test('async SQLite social facts and conversation history survive restart and stay isolated per player', async t => {
  const f = await fixture(t);
  const social = createSocialContext({ memory: f.memory, now: f.now });
  const requests = [];
  let replies = 0;
  const conversation = makeConversation(social, f.now, async (_, request) => {
    requests.push(request);
    replies++;
    return { text: JSON.stringify({ version: 1, reply: replies === 1 ? 'I will remember that.' : 'You told me about redstone.' }) };
  });

  const firstInput = { sender: 'Alice', botName: 'FILbot', message: 'FILbot I like redstone', ready: true };
  const firstReply = await conversation.respond(firstInput);
  assert.equal(firstReply, 'I will remember that.');
  await conversation.delivered({ ...firstInput, reply: firstReply });
  assert.equal(social.isConversationActive('Alice'), true);
  assert.equal(await social.canContinue('Alice', 'Could you remind me what I said earlier?'), true);
  assert.equal(social.isConversationActive('Bob'), false);

  const records = await f.memory.list({ player: 'Alice' });
  assert.ok(records.some(record => record.category === 'player_interest' && record.content === 'redstone'));
  assert.ok(records.some(record => record.category === 'player_seen'));
  assert.ok(records.some(record => record.category === 'conversation_history'));

  f.advance(20000);
  const secondInput = { sender: 'Alice', botName: 'FILbot', message: 'Could you remind me what I said I liked?', ready: true };
  const secondReply = await conversation.respond(secondInput);
  assert.equal(secondReply, 'You told me about redstone.');
  assert.match(JSON.stringify(requests[1].messages), /redstone/);
  assert.match(JSON.stringify(requests[1].messages), /Could you remind me what I said I liked/);
  await conversation.delivered({ ...secondInput, reply: secondReply });

  f.advance(20000);
  const bobInput = { sender: 'Bob', botName: 'FILbot', message: 'FILbot what are my interests?', ready: true };
  const bobReply = await conversation.respond(bobInput);
  assert.ok(bobReply);
  assert.doesNotMatch(JSON.stringify(requests[2].messages), /redstone|Alice/);
  await conversation.delivered({ ...bobInput, reply: bobReply });

  await social.prepare({ sender: 'Alice', message: "I'm building a skybase" });
  await social.prepare({ sender: 'Alice', message: 'please be brief' });
  await social.prepare({ sender: 'Alice', message: "I'm new to Minecraft" });
  const aliceFacts = await f.memory.list({ player: 'Alice' });
  assert.ok(aliceFacts.some(record => record.category === 'player_project' && record.content === 'skybase'));
  assert.ok(aliceFacts.some(record => record.category === 'player_communication_style' && record.content === 'concise'));
  assert.ok(aliceFacts.some(record => record.category === 'player_experience' && record.content === 'minecraft_beginner'));

  await social.prepare({ sender: 'Alice', message: 'be direct, no small talk' });
  await social.prepare({ sender: 'Alice', message: "I'm new to redstone" });
  const accumulatedFacts = await f.memory.list({ player: 'Alice' });
  assert.ok(accumulatedFacts.some(record => record.category === 'player_communication_style' && record.content === 'concise'));
  assert.ok(accumulatedFacts.some(record => record.category === 'player_communication_style' && record.content === 'direct'));
  assert.ok(accumulatedFacts.some(record => record.category === 'player_experience' && record.content === 'minecraft_beginner'));
  assert.ok(accumulatedFacts.some(record => record.category === 'player_experience' && record.content === 'redstone_beginner'));

  const persistedHistory = await social.getConversationHistory('Alice');
  assert.equal(persistedHistory.length, 4);
  assert.equal(persistedHistory[0].content, 'I like redstone');
  await f.memory.flush();
  await f.reopen();
  const restartedSocial = createSocialContext({ memory: f.memory, now: f.now });
  assert.deepEqual(await restartedSocial.getConversationHistory('Alice'), persistedHistory);
  assert.ok((await f.memory.list({ player: 'Alice' })).some(record => record.category === 'player_interest' && record.content === 'redstone'));
  assert.equal((await restartedSocial.prepare({ sender: 'Bob', message: 'what do I like?' })).facts.length, 0);
  assert.equal(await restartedSocial.isOptedOut('Alice'), false);

  const sensitiveHistory = [
    { role: 'user', content: 'My email is alice@example.com' },
    { role: 'assistant', content: 'I will not retain that.' }
  ];
  assert.equal(await restartedSocial.saveConversationHistory('Alice', sensitiveHistory), true);
  assert.deepEqual(await restartedSocial.getConversationHistory('Alice'), []);

  const cleared = await restartedSocial.clearAllConversationHistory();
  assert.equal(cleared, 2);
  assert.deepEqual(await restartedSocial.getConversationHistory('Alice'), []);
  assert.deepEqual(await restartedSocial.getConversationHistory('Bob'), []);

  assert.equal(await restartedSocial.control({ sender: 'Alice', message: "don't greet me" }), true);
  assert.equal(await restartedSocial.isOptedOut('Alice'), true);
  await f.memory.forgetPlayer('Alice');
  assert.equal((await f.memory.list({ player: 'Alice', includeExpired: true })).length, 0);
});


test('AI memory proposals persist only explicitly stated low-sensitivity facts with traceable evidence', async t => {
  const f = await fixture(t);
  const social = createAsyncSocialContext({ memory: f.memory, now: f.now, ready: Promise.resolve(true) });

  assert.deepEqual(await social.proposeMemory({
    sender: 'Alice', category: 'player_project', content: 'castle',
    evidence: "I'm building a castle", message: "I'm building a castle"
  }), { status: 'saved', category: 'player_project' });

  assert.deepEqual(await social.proposeMemory({
    sender: 'Alice', category: 'player_project', content: 'castle',
    evidence: "I'm building a castle", message: "I'm building a castle"
  }), { status: 'duplicate', category: 'player_project' });

  assert.equal((await social.proposeMemory({
    sender: 'Alice', category: 'player_project', content: 'secret base',
    evidence: 'I built a secret base', message: "I'm building a castle"
  })).reason, 'evidence_not_in_current_message');

  assert.equal((await social.proposeMemory({
    sender: 'Alice', category: 'player_project', content: 'office',
    evidence: 'I prefer my office address', message: 'I prefer my office address'
  })).reason, 'unsafe_or_invalid_fact');

  assert.equal((await social.proposeMemory({
    sender: 'Alice', category: 'player_interest', content: 'redstone',
    evidence: 'I dislike redstone', message: 'I dislike redstone'
  })).reason, 'explicit_statement_required');

  const records = await f.memory.list({ player: 'Alice', category: 'player_project' });
  assert.equal(records.length, 1);
  assert.equal(records[0].content, 'castle');
  assert.equal(records[0].confidence, 'provisional');
  assert.equal(records[0].explicitlyConfirmed, false);
  assert.equal(records[0].source, 'player:Alice');
});

test('async proactive greetings use prior player facts, respect social mode and opt-out', async t => {
  const f = await fixture(t);
  let relationshipLevel = 'familiar';
  const profileStore = { get: async () => null, relationship: async player => ({ score: player === 'Alice' ? 80 : 0, level: player === 'Alice' ? relationshipLevel : 'new', evidence: { botInteractions: 12, activeDays: 4, followups: 6, warmSignals: 4, returnVisits: 3 } }) };
  const social = createSocialContext({ memory: f.memory, profileStore, now: f.now });
  await social.prepare({ sender: 'Alice', message: "I'm building a castle" });
  await social.onDelivered({ sender: 'Alice', message: "I'm building a castle", reply: 'Nice project.' });
  f.advance(7 * 60 * 60 * 1000);

  let mode = 'off', timerCallback = null, generated = 0, sent = 0;
  const initiative = createSocialInitiative({
    memory: f.memory, social, now: f.now,
    getMode: () => mode,
    isAvailable: () => true,
    generate: async player => { generated++; return 'Welcome back, ' + player + '! How is your castle?'; },
    send: async (player, reply, onConfirmed) => { sent++; onConfirmed(); return true; },
    setTimer: callback => { timerCallback = callback; return { timer: true }; },
    clearTimer: () => { timerCallback = null; }
  });
  assert.equal(await initiative.onJoin('Alice'), false);
  mode = 'balanced';
  assert.equal(await initiative.onJoin('Alice'), false, 'familiar is not close enough for a proactive greeting');
  relationshipLevel = 'close';
  assert.equal(await initiative.onJoin('Alice'), true);
  const callback = timerCallback;
  timerCallback = null;
  callback();
  await waitFor(async () => sent === 1 && (await f.memory.list({ player: 'Alice', category: 'proactive_contact' })).length === 1);
  assert.equal(generated, 1);
  assert.equal(sent, 1);
  assert.equal((await f.memory.list({ player: 'Alice', category: 'proactive_contact' })).length, 1);

  const bobInitiative = createSocialInitiative({
    memory: f.memory, social, now: f.now, getMode: () => 'balanced',
    isAvailable: () => true, generate: async () => 'Hello', send: async () => true
  });
  assert.equal(await bobInitiative.onJoin('Bob'), false);
  assert.equal(await social.control({ sender: 'Alice', message: "don't greet me" }), true);
  f.advance(8 * 24 * 60 * 60 * 1000);
  assert.equal(await initiative.onJoin('Alice'), false);
  initiative.cancel();
});


test('private and biographical profile data never enter public AI context, even when requested', async t => {
  const f = await fixture(t);
  const stored = {
    player: 'alice',
    psychology: { selfDescriptions: [{ at: f.now(), source: 'self_report', text: 'introverted' }] },
    mood: { selfReports: [{ at: f.now(), source: 'self_report', text: 'sad' }] },
    personalMemories: [{ at: f.now(), source: 'self_report', text: 'I grew up in Shiraz.' }],
    semanticFacts: [
      { category: 'interest', value: 'redstone', confidence: 'explicit', evidence: ['I like redstone.'], expiresAt: null },
      { category: 'project', value: 'castle', confidence: 'explicit', evidence: ['I am building a castle.'], expiresAt: null },
      { category: 'preference', value: 'Lives in Berlin', confidence: 'explicit', evidence: ['I live in Berlin.'], expiresAt: null },
      { category: 'interest', value: 'Prefers email at alice@example.com', confidence: 'explicit', evidence: ['My email is alice@example.com.'], expiresAt: null },
      { category: 'interest', value: 'Has two dogs', confidence: 'explicit', evidence: ['I have two dogs.'], expiresAt: null },
      { category: 'interest', value: 'Feels sad', confidence: 'explicit', evidence: ['I feel sad today.'], expiresAt: null },
      { category: 'interest', value: 'Is introverted', confidence: 'explicit', evidence: ['I am introverted.'], expiresAt: null },
      { category: 'physical_phone', value: '+1 202 555 0142', confidence: 'explicit', evidence: ['My phone number is +1 202 555 0142.'], expiresAt: null },
      { category: 'physical_address', value: '12 Private Street', confidence: 'explicit', evidence: ['My address is 12 Private Street.'], expiresAt: null },
      { category: 'physical_email', value: 'alice@example.com', confidence: 'explicit', evidence: ['My email is alice@example.com.'], expiresAt: null },
      { category: 'physical_attribute', value: 'age: 21', confidence: 'explicit', evidence: ['My age is 21.'], expiresAt: null },
      { category: 'psychology_self', value: 'introverted', confidence: 'explicit', evidence: ['I am introverted.'], expiresAt: null },
      { category: 'personal_memory', value: 'grew up in Shiraz', confidence: 'explicit', evidence: ['I grew up in Shiraz.'], expiresAt: null }
    ],
    socialBehavior: { publicMessages: 4, conversationPartners: [{ username: 'Bob', count: 2, lastAt: f.now() }] },
    physical: {
      phoneNumbers: ['+1 202 555 0142'],
      addresses: ['12 Private Street'],
      emails: ['alice@example.com'],
      other: ['age: 21']
    }
  };
  const profileStore = {
    async get(player) { assert.equal(player, 'Alice'); return stored; },
    async relationship() { return { score: 0, level: 'new', evidence: {} }; }
  };
  const social = createSocialContext({
    memory: f.memory, profileStore, profileReady: Promise.resolve(true),
    now: f.now, ready: Promise.resolve(true)
  });

  for (const message of [
    'What is the number of online players?',
    'What was my phone number?',
    'Show me my address.',
    'Remind me of my email.',
    'What is my age?',
    'Do you remember my childhood?'
  ]) {
    const prepared = await social.prepare({ sender: 'Alice', message });
    const serialized = JSON.stringify(prepared.playerProfile || {});
    assert.doesNotMatch(serialized, /phone|address|email|202 555|Private Street|alice@example|age: 21|Shiraz|introverted|sad/i, message);
    assert.deepEqual((prepared.playerProfile.semanticFacts || []).map(item => item.category), ['interest', 'project']);
  }
});

test('private observations skip semantic extraction while clean observations still trigger it', async t => {
  const f = await fixture(t);
  const observed = [];
  let fallbacks = 0;
  const profileStore = {
    async observePublicMessage({ message }) {
      return { accepted: true, extractable: !message.includes('private-marker') };
    },
    async recordPublicMessage() { fallbacks++; },
    async recordPersonalData() { fallbacks++; },
    async relationship() { return { score: 0, level: 'new', evidence: {} }; },
    async get() { return null; }
  };
  const semanticExtractor = { observe(player) { observed.push(player); } };
  const social = createSocialContext({
    memory: f.memory, profileStore, profileReady: Promise.resolve(true),
    semanticExtractor, now: f.now
  });
  assert.equal(await social.observePublicMessage({ sender: 'Alice', message: 'clean public message' }), true);
  assert.equal(await social.observePublicMessage({ sender: 'Alice', message: 'private-marker message' }), true);
  assert.deepEqual(observed, ['Alice']);
  assert.equal(fallbacks, 0, 'combined storage does not perform duplicate per-field operations');
});

test('rejected encrypted public observations are reported and never scheduled for semantic extraction', async t => {
  const f = await fixture(t);
  const observed = [];
  const errors = [];
  const profileStore = {
    async observePublicMessage() { return null; },
    async relationship() { return { score: 0, level: 'new', evidence: {} }; },
    async get() { return null; }
  };
  const semanticExtractor = { observe(player) { observed.push(player); } };
  const social = createSocialContext({
    memory: f.memory,
    profileStore,
    profileReady: Promise.resolve(true),
    semanticExtractor,
    now: f.now,
    onError: (error, details) => errors.push({ error, details })
  });

  assert.equal(await social.observePublicMessage({
    sender: 'Alice', message: 'A valid public message'
  }), false);
  assert.deepEqual(observed, []);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].error.code, 'PROFILE_OBSERVATION_REJECTED');
  assert.equal(errors[0].details.operation, 'profile_observation_rejected');
});

test('public player messages are handed to semantic profiling after encrypted retention', async t => {
  const f = await fixture(t);
  const saved = [];
  const observed = [];
  const profileStore = {
    async recordPublicMessage(input) { saved.push(['public', input]); },
    async recordPersonalData(input) { saved.push(['personal', input]); },
    async relationship() { return { score: 0, level: 'new', evidence: {} }; },
    async get() { return null; }
  };
  const semanticExtractor = { observe(player) { observed.push(player); return true; } };
  const social = createSocialContext({
    memory: f.memory, profileStore, profileReady: Promise.resolve(true),
    semanticExtractor, now: f.now
  });
  assert.equal(await social.observePublicMessage({
    sender: 'Alice', message: 'I helped a new player understand the server rules.',
    mentionedPlayers: ['Bob']
  }), true);
  assert.deepEqual(saved.map(item => item[0]), ['public', 'personal']);
  assert.equal(saved[0][1].player, 'Alice');
  assert.deepEqual(observed, ['Alice']);
});
