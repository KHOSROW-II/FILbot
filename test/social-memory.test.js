'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMemoryStore, scopeForServer, MAX_RECORDS } = require('../test-support/legacy-memory-store');
const { createSocialContext } = require('../src/social/social-context');
const { createServerObserver } = require('../src/social/server-observer');
const { createPlayerConversation } = require('../src/ai/player-conversation');
const { parseAgentConfig } = require('../src/agents/config');
const { createProfileRegistry } = require('../src/ai/profile-registry');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-social-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const server = scopeForServer('example.org', 25565);
  let time = 100000;
  const store = () => createMemoryStore({ directory: dir, server, now: () => time });
  return { dir, server, store, advance(ms) { time += ms; }, now: () => time };
}
function claim(player = 'Alice', value = 'teams') {
  return { category: 'clan_mechanic', player: null, content: value, source: 'player:' + player, confidence: 'provisional', explicitlyConfirmed: true };
}
test('social memory directory override is optional and settings are validated', () => {
  assert.equal(parseAgentConfig([], {}).socialMemoryDir, '');
  assert.equal(parseAgentConfig(['--social-memory-dir', '/tmp/data'], {}).socialMemoryDir, '/tmp/data');
  assert.throws(() => parseAgentConfig(['--social-memory-dir', 'bad\npath'], {}));
});
test('persistence restarts, scopes endpoints, and tracks timestamps without confidence promotion', t => {
  const f = fixture(t), a = f.store(); a.put(claim()); f.advance(1000); a.put(claim());
  const [r] = f.store().list(); assert.equal(r.confidence, 'provisional'); assert.equal(r.lastConfirmedAt - r.createdAt, 1000); assert.equal(r.explicitlyConfirmed, true);
  assert.equal(createMemoryStore({ directory: f.dir, server: scopeForServer('other.example', 25565) }).list().length, 0);
  assert.equal(scopeForServer('EXAMPLE.ORG', 25565), f.server);
  assert.notEqual(scopeForServer('example.org', 25566), f.server);
  assert.ok((fs.statSync(a.status().filename).mode & 0o077) === 0);
});
test('conflicting claims retained without inventing consensus and player erasure removes sourced facts', t => {
  const f = fixture(t), a = f.store(); a.put(claim()); a.put(claim('Bob', 'individuals')); a.put(claim('Carol', 'teams'));
  assert.equal(a.list().length, 3); assert.ok(a.list().every(r => r.conflict && r.confidence === 'provisional'));
  a.forgetPlayer('Alice'); assert.equal(a.list().length, 2); assert.ok(a.list().every(r => r.source !== 'player:Alice'));
});
test('schemas reject raw text, improper provenance, sensitive extra fields and corrupted files', t => {
  const f = fixture(t), a = f.store();
  assert.throws(() => a.put({ ...claim(), confidence: 'confirmed' }));
  assert.throws(() => a.put({ ...claim(), content: 'password is secret' }));
  assert.throws(() => a.put({ category: 'player_interest', player: 'Alice', content: 'mining', source: 'player:Bob', confidence: 'provisional' }));
  a.put(claim()); const file = a.status().filename, doc = JSON.parse(fs.readFileSync(file));
  doc.records[0].password = 'secret'; fs.writeFileSync(file, JSON.stringify(doc));
  const bad = f.store(); assert.ok(bad.status().fault); assert.throws(() => bad.put(claim()));
  bad.clear(); assert.equal(f.store().status().fault, null); assert.equal(f.store().list().length, 0);
  assert.ok(fs.readdirSync(f.dir).some(name => name.includes('.corrupt-')));
});
test('v0 schema loads, expiry hides stale facts and explicit clear persists', t => {
  const f = fixture(t), a = f.store(); a.put(claim()); const file = a.status().filename, doc = JSON.parse(fs.readFileSync(file));
  fs.writeFileSync(file, JSON.stringify({ version: 0, server: doc.server, facts: doc.records }));
  assert.equal(f.store().list().length, 1); f.advance(31 * 86400000);
  assert.equal(f.store().list().length, 0); assert.equal(f.store().list({ includeExpired: true })[0].confidence, 'expired');
  a.clear(); assert.equal(f.store().list({ includeExpired: true }).length, 0);
});
test('bounded memory evicts oldest records', t => {
  const f = fixture(t), a = f.store();
  for (let i = 0; i < MAX_RECORDS + 1; i++) a.put(claim('P' + i));
  assert.equal(a.list().length, MAX_RECORDS); assert.equal(a.list().some(r => r.source === 'player:P0'), false);
});
test('observation accepts only bounded known data and deduplicates events', t => {
  const f = fixture(t), a = f.store(), observer = createServerObserver({ memory: a, now: f.now });
  observer.world({ gameMode: 'creative', dimension: 'minecraft:the_end', rules: 'invented' });
  observer.world({ gameMode: 'owner', dimension: 'unknown' });
  assert.equal(a.list().length, 2); assert.deepEqual(observer.snapshot(), { gameMode: 'creative', dimension: 'the_end', recentEventCount: 2, recentEvents: ['game_mode_changed', 'dimension_changed'] });
  assert.equal(observer.player('join', 'Alice'), true); assert.equal(observer.player('join', 'Alice'), false);
  assert.deepEqual(observer.snapshot().recentEvents, ['game_mode_changed', 'dimension_changed', 'join']);
  assert.doesNotMatch(JSON.stringify(observer.snapshot()), /Alice|invalid name/);
  assert.equal(observer.player('join', 'invalid name'), false); f.advance(5000); assert.equal(observer.player('join', 'Alice'), true);
  for (let i = 0; i < 12; i++) { f.advance(5000); assert.equal(observer.player('join', 'P' + i), true); }
  assert.equal(observer.snapshot().recentEvents.length, 8);
  assert.doesNotMatch(JSON.stringify(observer.snapshot()), /P0|P1|P2|Alice/);
  observer.clear();
  assert.deepEqual(observer.snapshot(), { gameMode: null, dimension: null, recentEventCount: 0, recentEvents: [] });
});
test('only enumerated explicit player facts are captured and retrieval isolates players', t => {
  const f = fixture(t), a = f.store(), social = createSocialContext({ memory: a, now: f.now });
  social.prepare({ sender: 'Alice', message: 'remember I like mining' });
  social.prepare({ sender: 'Alice', message: 'remember I prefer Swedish' });
  social.prepare({ sender: 'Alice', message: 'remember my password is secret' });
  const bob = social.prepare({ sender: 'Bob', message: 'what do I like or prefer?' });
  const alice = social.prepare({ sender: 'Alice', message: 'what do I like or prefer?' });
  assert.equal(bob.facts.length, 0); assert.equal(alice.facts.length, 2);
  assert.doesNotMatch(fs.readFileSync(a.status().filename, 'utf8'), /password|secret/);
  assert.equal(social.prepare({ sender: 'Alice', message: 'hello' }).facts.length, 2, 'same-player facts are always passed to the model within a small bound');
});
test('active conversation follow-ups are time-bounded and scoped to the same player', t => {
  const f = fixture(t), a = f.store(), social = createSocialContext({ memory: a, now: f.now });
  social.onDelivered({ sender: 'Alice', message: 'tell me about the server', reply: 'Sure, what are you curious about?' });
  assert.equal(social.isConversationActive('Alice'), true);
  assert.equal(social.canContinue('Alice', 'That is not quite what I meant; explain the other part.'), true);
  assert.equal(social.canContinue('Bob', 'That is not quite what I meant.'), false);
  f.advance(180000);
  assert.equal(social.isConversationActive('Alice'), false);
  assert.equal(social.canContinue('Alice', 'Another follow-up'), false);
});

test('curiosity records delivered questions, accepts scoped answer, and avoids reasking', t => {
  const f = fixture(t), a = f.store(), social = createSocialContext({ memory: a, now: f.now });
  assert.ok(social.prepare({ sender: 'Alice', message: 'how do clans work?' }).curiosity);
  assert.equal(social.canContinue('Alice', 'clans use teams'), false);
  social.onDelivered({ sender: 'Alice', message: 'how do clans work?', reply: 'Are clans teams?' });
  assert.equal(social.canContinue('Alice', 'clans use teams'), true); assert.equal(social.canContinue('Bob', 'clans use teams'), false);
  assert.equal(social.canContinue('Alice', 'I have an unrelated secret'), false);
  assert.equal(social.prepare({ sender: 'Alice', message: 'how do clans work?' }).curiosity, null);
  social.prepare({ sender: 'Alice', message: 'clans use teams' });
  assert.equal(social.canContinue('Alice', 'clans use teams'), false); assert.equal(a.list({ category: 'clan_mechanic' })[0].confidence, 'provisional');
  assert.equal(a.list({ category: 'question_clans' })[0].content, 'answered');
});
test('conversation integration delivers only relevant structured memories and never executes gameplay', async t => {
  const f = fixture(t), a = f.store(), social = createSocialContext({ memory: a, now: f.now });
  const profile = createProfileRegistry().get('default'); const calls = [];
  const conversation = createPlayerConversation({ registry: { has: () => true, generate: async (_, req) => { calls.push(req); return { text: '{"version":1,"reply":"I am a bot. What kind of clans?"}' }; } }, getProvider: () => 'ollama', getModel: () => 'mock', getProfile: () => profile, now: f.now, socialContext: social });
  await conversation.respond({ sender: 'Alice', botName: 'FILbot', message: 'FILbot remember I like mining', ready: true });
  f.advance(20000);
  await conversation.respond({ sender: 'Bob', botName: 'FILbot', message: 'FILbot what do I like?', ready: true });
  assert.doesNotMatch(JSON.stringify(calls[1].messages), /mining|Alice/);
  f.advance(20000);
  await conversation.respond({ sender: 'Alice', botName: 'FILbot', message: 'FILbot what do I like?', ready: true });
  assert.match(JSON.stringify(calls[2].messages), /mining/); assert.match(calls[2].messages[0].content, /not output commands/);
});
test('follow-up is local, short-lived, cleared on disconnect, and refusal survives restart', t => {
  const f = fixture(t), a = f.store(), social = createSocialContext({ memory: a, now: f.now });
  const data = { sender: 'Alice', message: 'how do clans work?', reply: 'How do clans work here?' };
  social.onDelivered(data); f.advance(180000); assert.equal(social.canContinue('Alice', 'clans use teams'), false);
  social.clear(); assert.equal(social.canContinue('Alice', 'clans use teams'), false);
  social.prepare({ sender: 'Alice', message: 'skip' });
  const later = createSocialContext({ memory: f.store(), now: f.now });
  assert.equal(later.prepare({ sender: 'Alice', message: 'how do clans work?' }).curiosity, null);
  assert.equal(later.canContinue('Alice', 'clans use teams'), false);
});
test('a question unrelated to clans is not recorded as a clan question', t => {
  const f = fixture(t), a = f.store(), social = createSocialContext({ memory: a, now: f.now });
  social.onDelivered({ sender: 'Alice', message: 'how do clans work?', reply: 'What is your favorite color?' });
  assert.equal(a.list().length, 0);
});
test('names with different case do not share conversation or profile data', async t => {
  const f = fixture(t), a = f.store(), social = createSocialContext({ memory: a, now: f.now }), requests = [];
  const c = createPlayerConversation({ registry: { has: () => true, generate: async (_, req) => { requests.push(req); return { text: '{"version":1,"reply":"Hello"}' }; } }, getProvider: () => 'ollama', getModel: () => 'test', getProfile: () => createProfileRegistry().get('default'), now: f.now, socialContext: social });
  await c.respond({ sender: 'Alice', botName: 'FILbot', message: 'FILbot remember I like mining', ready: true }); f.advance(20000);
  await c.respond({ sender: 'alice', botName: 'FILbot', message: 'FILbot what do I like?', ready: true });
  assert.equal(requests[1].messages.length, 2); assert.doesNotMatch(JSON.stringify(requests[1].messages), /mining/);
});
test('store rejects invalid top-level fields and mismatched server', t => {
  const f = fixture(t), a = f.store(); a.put(claim()); const file = a.status().filename;
  const raw = JSON.parse(fs.readFileSync(file)); raw.secret = 'unsafe'; fs.writeFileSync(file, JSON.stringify(raw));
  assert.ok(f.store().status().fault); delete raw.secret; raw.server = 'a'.repeat(64); fs.writeFileSync(file, JSON.stringify(raw)); assert.ok(f.store().status().fault);
});
test('default cooldown permits only an explicit answer to a recently attempted question', async t => {
  const f = fixture(t), a = f.store(), social = createSocialContext({ memory: a, now: f.now }), requests = [];
  const c = createPlayerConversation({ registry: { has: () => true, generate: async (_, req) => { requests.push(req); return { text: '{"version":1,"reply":"Are clans teams?"}' }; } }, getProvider: () => 'ollama', getModel: () => 'test', getProfile: () => createProfileRegistry().get('default'), cooldownMs: 60000, now: f.now, socialContext: social });
  const input = { sender: 'Alice', botName: 'FILbot', message: 'FILbot how do clans work?', ready: true };
  const reply = await c.respond(input); c.delivered({ ...input, reply }); f.advance(120000);
  assert.equal(await c.respond({ ...input, message: 'I am talking to somebody else' }), null);
  assert.equal(await c.respond({ ...input, message: 'clans use teams' }), 'Are clans teams?');
  assert.equal(requests.length, 2); assert.equal(a.list({ category: 'clan_mechanic' })[0].content, 'teams');
});


test('server observer normalizes vanilla numeric game modes', () => {
  const observer = createServerObserver();
  observer.world({ gameMode: 2, dimension: 'minecraft:the_nether' });
  assert.deepEqual(observer.snapshot(), {
    gameMode: 'adventure',
    dimension: 'the_nether',
    recentEventCount: 2,
    recentEvents: ['game_mode_changed', 'dimension_changed']
  });
  observer.world({ gameMode: 99, dimension: 'minecraft:unknown' });
  assert.equal(observer.snapshot().gameMode, 'adventure');
  assert.equal(observer.snapshot().dimension, 'the_nether');
});
