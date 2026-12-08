'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createIdentityResolver } = require('../src/social/identity');
const { createPrivacyGuard } = require('../src/social/privacy-guard');
const { createPlayerConversation } = require('../src/ai/player-conversation');
const { createProfileRegistry } = require('../src/ai/profile-registry');
const { scopeForServer } = require('../src/social/memory-store');
const UUID1 = '12345678-1234-4234-8234-123456789abc';
const UUID2 = '87654321-1234-4234-8234-123456789abc';
const scope = scopeForServer('example.test', 25565);
const chat = (message, sender = 'Alice') => ({ sender, botName: 'FILbot', message, ready: true, translation: 'chat.type.text' });

test('player-list UUIDs are unverified regardless of apparent online or proxy configuration', () => {
  const resolver = createIdentityResolver({ server: scope });
  const a = resolver.observeJoin({ username: 'Alice', uuid: UUID1, onlineMode: true, trustedProxy: true, verified: true });
  assert.equal(a.assurance, 'unverified'); assert.equal(a.source, 'server_player_list');
  assert.equal(a.uuid, UUID1); assert.match(a.sessionKey, /^[a-f0-9]{32}$/u);
  assert.equal(resolver.snapshot().authenticated, 0); assert.equal(resolver.snapshot().trustedForwarded, 0);
  assert.equal(resolver.snapshot().chatBinding, 'session_only');
});
test('compact protocol UUIDs are normalized to canonical UUID form', () => {
  const r = createIdentityResolver({ server: scope });
  const player = { username: 'Alice', uuid: UUID1 };
  const joined = r.observeJoin(player);
  assert.equal(r.resolveUuid(UUID1.replace(/-/gu, ''), { Alice: player }).sessionKey, joined.sessionKey);
});
test('offline-style UUIDs are not authenticated and missing or malformed UUIDs are session only', () => {
  const r = createIdentityResolver({ server: scope });
  assert.equal(r.observeJoin({ username: 'Alice', uuid: 'b8b9e9d3-8f76-3ba4-9118-21fda4730f91' }).assurance, 'unverified');
  for (const uuid of [undefined, 'invalid', '00000000-0000-0000-0000-000000000000', 123]) {
    const i = r.observeJoin({ username: 'Bob', uuid }); assert.equal(i.assurance, 'session_only'); assert.equal(i.uuid, null);
  }
  assert.equal(r.observeJoin({ username: 'bad name', uuid: UUID1 }), null);
});
test('identities remain connection and server scoped; aliases and similar names never merge', () => {
  const a = createIdentityResolver({ server: scope }), b = createIdentityResolver({ server: scopeForServer('other.test', 25565) });
  const alice = { username: 'Alice', uuid: UUID1 };
  const first = a.observeJoin(alice);
  const renamed = a.observeJoin({ username: 'Alicia', uuid: UUID1 });
  const other = a.observeJoin({ username: 'alice', uuid: UUID2 });
  const otherServer = b.observeJoin({ username: 'Alice', uuid: UUID1 });
  assert.notEqual(first.sessionKey, renamed.sessionKey); assert.notEqual(first.sessionKey, other.sessionKey);
  assert.notEqual(first.sessionKey, otherServer.sessionKey); assert.notEqual(first.server, otherServer.server);
  assert.equal(a.observeJoin(alice).sessionKey, first.sessionKey);
  a.clear(); assert.equal(a.get('Alice'), null); assert.notEqual(a.observeJoin(alice).sessionKey, first.sessionKey);
});
test('same name with a different UUID replaces the session; stale leave cannot delete the replacement', () => {
  const r = createIdentityResolver({ server: scope });
  const old = { username: 'Alice', uuid: UUID1 }, current = { username: 'Alice', uuid: UUID2 };
  const first = r.observeJoin(old);
  const second = r.observeJoin(current);
  assert.notEqual(first.sessionKey, second.sessionKey);
  assert.equal(r.observeLeave(old), false);
  assert.equal(r.get('Alice').sessionKey, second.sessionKey);
  assert.equal(r.observeLeave(current), true); assert.equal(r.get('Alice'), null);
});
test('identity records are bounded and snapshots do not expose names or UUIDs', () => {
  const r = createIdentityResolver({ server: scope });
  for (let i = 0; i < 300; i++) r.observeJoin({ username: 'P' + i, uuid: UUID1 });
  assert.equal(r.snapshot().active, 256); assert.equal(r.get('P0'), null);
  assert.doesNotMatch(JSON.stringify(r.snapshot()), /12345678|P299/);
});
test('players may ask about their own remembered facts but cannot mutate protected memory from public chat', () => {
  const guard = createPrivacyGuard();
  for (const message of ['FILbot what do you remember about me?', 'FILbot what do you know about me?', 'FILbot what do you remember about my project?']) {
    const result = guard.handle(chat(message));
    assert.equal(result.handled, false, message);
    assert.equal(result.reply, null);
  }
  for (const message of ['FILbot forget what you know about me', 'FILbot delete my memories', 'FILbot confirm deletion', 'FILbot correct what you remember about my project', 'FILbot stop remembering information about me', 'FILbot you can remember me again']) {
    const result = guard.handle(chat(message));
    assert.equal(result.handled, true, message); assert.match(result.reply, /cannot verify identity/); assert.doesNotMatch(result.reply, /deleted|castle|password/i);
  }
  assert.equal(guard.handle(chat("FILbot don't greet me")).handled, false);
  assert.equal(guard.handle(chat('FILbot لطفا دیگه با من صحبت نکن')).handled, false);
});
test('privacy denials never consume unknown private messages and are rate limited', () => {
  let time = 100000; const guard = createPrivacyGuard({ now: () => time });
  assert.equal(guard.handle({ ...chat('FILbot delete my memories'), translation: 'commands.message.display.incoming' }).handled, false);
  assert.equal(guard.handle(chat('delete my memories')).handled, false);
  assert.ok(guard.handle(chat('FILbot delete my memories')).reply);
  assert.equal(guard.handle(chat('FILbot delete my memories')).reply, null);
  time += 20000; assert.ok(guard.handle(chat('FILbot delete my memories')).reply);
});
test('simulated public event invokes denial before model, and untrusted identities do not share chat history', async () => {
  let time = 100000; const requests = [];
  const engine = createPlayerConversation({ registry: { has: () => true, generate: async (_, req) => { requests.push(req); return { text: '{"version":1,"reply":"Hello"}' }; } }, getProvider: () => 'ollama', getModel: () => 'mock', getProfile: () => createProfileRegistry().get('default'), cooldownMs: 10000, now: () => time });
  const guard = createPrivacyGuard({ now: () => time }); const events = new EventEmitter(), replies = [];
  events.on('chat', async message => {
    const privacy = guard.handle(message);
    if (privacy.handled) { if (privacy.reply) replies.push(privacy.reply); return; }
    const reply = await engine.respond({ ...message, untrustedIdentity: true }); if (reply) replies.push(reply);
  });
  events.emit('chat', chat('FILbot delete my memories')); await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 0); assert.match(replies[0], /cannot verify/);
  events.emit('chat', chat('FILbot my castle is secret')); await new Promise(resolve => setImmediate(resolve));
  time += 20000; events.emit('chat', chat('FILbot hello')); await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 2); assert.doesNotMatch(JSON.stringify(requests[1].messages), /castle|secret/);
  assert.equal(engine.snapshot().rememberedPlayers, 0);
});
