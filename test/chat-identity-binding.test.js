'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const injectChat = require('mineflayer/lib/plugins/chat');
const { createIdentityResolver } = require('../src/social/identity');
const { createChatIdentityBinding } = require('../src/social/chat-identity-binding');
const { createPrivacyGuard } = require('../src/social/privacy-guard');
const { createPlayerConversation } = require('../src/ai/player-conversation');
const { createProfileRegistry } = require('../src/ai/profile-registry');
const { scopeForServer } = require('../src/social/memory-store');
const { parseAgentConfig } = require('../src/agents/config');
const ALICE = '12345678-1234-4234-8234-123456789abc';
const BOB = '87654321-1234-4234-8234-123456789abc';
const wait = () => new Promise(resolve => setImmediate(resolve));
function harness({ isConversationActive = () => false } = {}) {
  const bot = new EventEmitter(); bot._client = new EventEmitter(); bot._client.chat = () => {};
  bot.supportFeature = () => false; bot.registry = require('minecraft-data')('1.20.4'); bot.username = 'FILbot'; bot.players = {};
  // Real pinned Mineflayer chat plugin, with a simulated protocol client.
  injectChat(bot, {});
  const resolver = createIdentityResolver({ server: scopeForServer('example.test', 25565), getPlayers: () => bot.players });
  const binding = createChatIdentityBinding({ resolver, getPlayers: () => bot.players, getBotName: () => bot.username, isConversationActive });
  const order = [], events = [], raw = [], onBound = [];

  bot.on('message', (msg, position, uuid, verified) => { order.push('message'); raw.push({ msg, position, uuid, verified }); binding.capture(msg, position, uuid, verified); });
  bot.on('chat', (sender, message, translation, jsonMsg) => { order.push('chat'); const event = binding.consume({ sender, message, translation, jsonMsg }); events.push(event); if (event) for (const callback of onBound) callback(event); });
  bot.on('messagestr', () => order.push('messagestr'));
  function join(username, uuid) { const p = { username, uuid }; bot.players[username] = p; resolver.observeJoin(p); return p; }
  function leave(player) { if (bot.players[player.username] === player) delete bot.players[player.username]; return resolver.observeLeave(player); }
  function emitChat(username, message, uuid, verified = null) {
    bot._client.emit('playerChat', { formattedMessage: JSON.stringify({ translate: 'chat.type.text', with: [{ text: username }, { text: message }] }), sender: uuid, verified });
    return events.at(-1);
  }
  return { bot, resolver, binding, order, events, raw, onBound, join, leave, emitChat };
}

test('configuration defaults to disabled and accepts only the explicit session policy', () => {
  assert.equal(parseAgentConfig([], {}).socialIdentityPolicy, 'disabled');
  assert.equal(parseAgentConfig(['--social-identity-policy', 'session'], {}).socialIdentityPolicy, 'session');
  assert.equal(parseAgentConfig([], { FILBOT_SOCIAL_IDENTITY_POLICY: 'session' }).socialIdentityPolicy, 'session');
  assert.throws(() => parseAgentConfig(['--social-identity-policy', 'trusted-proxy'], {}));
});
test('pinned Mineflayer plugin emits message before chat using the same object and extracts only the body', () => {
  const h = harness(); h.join('Alice', ALICE); const event = h.emitChat('Alice', 'FILbot hello', ALICE, true);
  assert.deepEqual(h.order, ['message', 'chat', 'messagestr']); assert.equal(h.raw[0].position, 'chat');
  assert.equal(h.raw[0].uuid, ALICE); assert.equal(h.raw[0].verified, true); assert.equal(h.raw[0].msg.toString(), '<Alice> FILbot hello');
  assert.equal(event.message, 'FILbot hello'); assert.equal(event.sender, 'Alice');
  assert.equal(event.identityContext.assurance, 'session_bound'); assert.equal(event.identityContext.signatureStatus, 'verified');
  assert.equal(h.binding.consume({ jsonMsg: h.raw[0].msg, sender: 'Alice', message: 'FILbot hello', translation: 'chat.type.text' }), null);
  assert.equal(h.resolver.snapshot().authenticated, 0); assert.equal(h.resolver.snapshot().trustedForwarded, 0);
});
test('unsigned or unavailable signature remains separate from account assurance; false is rejected', () => {
  const h = harness(); h.join('Alice', ALICE);
  const unsigned = h.emitChat('Alice', 'FILbot hi', ALICE, null);
  assert.equal(unsigned.identityContext.signatureStatus, 'unsigned_or_unknown');
  assert.equal(h.emitChat('Alice', 'FILbot hi', ALICE, false), null);
  assert.equal(h.emitChat('Alice', 'FILbot hi', ALICE, true).identityContext.assurance, 'session_bound');
});
test('unmentioned player-chat is routed after strict UUID binding without requiring an active conversation', () => {
  const h = harness();
  h.join('Alice', ALICE);
  const result = h.binding.consumeIncoming({
    message: { toString: () => '<Alice> can you check what I am carrying?' },
    position: 'chat', senderUuid: ALICE, verified: true
  });
  assert.equal(result.event.sender, 'Alice');
  assert.equal(result.event.message, '@FILbot can you check what I am carrying?');
  assert.equal(result.event.identityContext.assurance, 'session_bound');
});

test('missing sender is one-off only; malformed, unknown, spoofed and ambiguous UUIDs are rejected', () => {
  const h = harness(); h.join('Alice', ALICE);
  assert.equal(h.emitChat('Alice', 'FILbot hi', null, null).identityContext, null);
  assert.equal(h.emitChat('Alice', 'FILbot hi', 'bad-uuid', null), null);
  assert.equal(h.emitChat('Alice', 'FILbot hi', BOB, null), null);
  assert.equal(h.emitChat('Mallory', 'FILbot hi', ALICE, null), null);
  h.join('Bob', ALICE); assert.equal(h.emitChat('Alice', 'FILbot hi', ALICE, null), null);
});
test('system and game-info messages, unknown formats and bot messages cannot enter social path', () => {
  const h = harness(); h.join('Alice', ALICE);
  const body = JSON.stringify({ translate: 'chat.type.text', with: [{ text: 'Alice' }, { text: 'FILbot hi' }] });
  h.bot._client.emit('systemChat', { formattedMessage: body, positionId: 1 }); assert.equal(h.events.at(-1), null);
  h.bot._client.emit('systemChat', { formattedMessage: body, positionId: 2 }); assert.equal(h.events.at(-1), null);
  h.emitChat('FILbot', 'FILbot hello', ALICE, null); assert.equal(h.events.at(-1), null);
  const obj = { translate: 'private.message' }; h.binding.capture(obj, 'chat', ALICE, null);
  assert.equal(h.binding.consume({ jsonMsg: obj, sender: 'Alice', message: 'FILbot hi', translation: 'private.message' }), null);
});
test('a stale leave or missing UUID cannot evict the newer player session', () => {
  const h = harness(), old = h.join('Alice', ALICE); const previous = h.resolver.get('Alice');
  const replacement = h.join('Alice', ALICE), current = h.resolver.get('Alice');
  assert.notEqual(previous.sessionKey, current.sessionKey);
  assert.equal(h.resolver.observeLeave(old), false); assert.equal(h.resolver.observeLeave({ username: 'Alice' }), false);
  assert.equal(h.emitChat('Alice', 'FILbot hi', ALICE, null).identityContext.sessionKey, current.sessionKey);
  assert.equal(h.leave(replacement), true); assert.equal(h.emitChat('Alice', 'FILbot hi', ALICE, null), null);
});
test('identity context is issued only by the live resolver, expires on leave and is server scoped', () => {
  const h = harness(), alice = h.join('Alice', ALICE); const ctx = h.emitChat('Alice', 'FILbot hi', ALICE, null).identityContext;
  assert.equal(h.resolver.isCurrent(ctx), true); assert.equal(h.resolver.isCurrent({ ...ctx }), false);
  const other = createIdentityResolver({ server: scopeForServer('other.test', 25565) }); assert.equal(other.isCurrent(ctx), false);
  h.leave(alice); assert.equal(h.resolver.isCurrent(ctx), false);
  h.join('Alice', ALICE); const next = h.emitChat('Alice', 'FILbot hi', ALICE, null).identityContext;
  assert.notEqual(next.sessionKey, ctx.sessionKey); h.resolver.clear(); assert.equal(h.resolver.isCurrent(next), false);
});
test('English and Persian privacy requests with greetings are denied before any provider call', () => {
  const examples = ['hey FILbot, what do you remember about me?', 'hello FILbot, forget everything you know about me', 'please FILbot, delete my memories',
    'FILbot, show me my memories', 'FILbot stop remembering information about me', 'FILbot do not greet me',
    'FILbot همه خاطراتت از من رو پاک کن', 'FILbot از من چی یادت مونده؟', 'FILbot هرچی درباره من میدونی فراموش کن',
    'FILbot دیگه چیزی از من ذخیره نکن', 'FILbot اطلاعاتی که درباره پروژه من داری اصلاح کن', 'سلام FILbot، همه خاطراتت از من رو پاک کن'];
  for (const message of examples) {
    const result = createPrivacyGuard().handle({ sender: 'Alice', botName: 'FILbot', message, ready: true, translation: 'chat.type.text' });
    assert.equal(result.handled, true, message); assert.match(result.reply, /cannot verify/);
  }
  assert.equal(createPrivacyGuard().handle({ sender: 'Alice', botName: 'FILbot', message: 'hey FILbot I like memories of my castle', ready: true, translation: 'chat.type.text' }).handled, false);
});
test('privacy cooldown is per-player, bounded and resists clock rollback', () => {
  let time = 100000; const guard = createPrivacyGuard({ now: () => time });
  const request = sender => guard.handle({ sender, botName: 'FILbot', message: 'hey FILbot, delete my memories', ready: true, translation: 'chat.type.text' });
  assert.ok(request('Alice').reply); assert.equal(request('Alice').reply, null); assert.ok(request('Bob').reply);
  time -= 1000; assert.equal(request('Alice').reply, null); time += 21000; assert.ok(request('Alice').reply);
});
test('pinned plugin to provider: separate session histories, isolated leave, rejoin and reconnect', async () => {
  const h = harness(), alice = h.join('Alice', ALICE), bob = h.join('Bob', BOB), calls = [], sent = [];
  let time = 100000, resolveBob;
  const engine = createPlayerConversation({ registry: { has: () => true, generate: async (_, req) => {
    calls.push(req);
    const text = JSON.parse(req.messages.at(-1).content).playerMessage;
    if (text === 'bob wait') return new Promise(resolve => { resolveBob = resolve; });
    return { text: '{"version":1,"reply":"Hello!"}' };
  } }, getProvider: () => 'ollama', getModel: () => 'mock', getProfile: () => createProfileRegistry().get('default'),
  cooldownMs: 10000, now: () => time, validateIdentity: h.resolver.isCurrent });
  h.onBound.push(event => {
    void engine.respond({ ...event, botName: 'FILbot', ready: true }).then(reply => {
      if (reply && (!event.identityContext || h.resolver.isCurrent(event.identityContext))) sent.push({ sender: event.sender, reply });
    });
  });
  h.emitChat('Alice', 'FILbot castle idea', ALICE, null); await wait();
  time += 20000; h.emitChat('Alice', 'FILbot second turn', ALICE, null); await wait();
  assert.match(JSON.stringify(calls[1].messages), /castle idea/);
  time += 20000; h.emitChat('Bob', 'FILbot bob wait', BOB, null); await wait();
  assert.doesNotMatch(JSON.stringify(calls[2].messages), /castle idea|second turn/);
  const aliceKey = h.resolver.get('Alice').sessionKey;
  assert.equal(h.leave(alice), true); engine.clearPlayer(aliceKey);
  resolveBob({ text: '{"version":1,"reply":"Still here"}' }); await wait();
  assert.ok(sent.some(r => r.sender === 'Bob' && r.reply === 'Still here'));
  h.join('Alice', ALICE); time += 20000; h.emitChat('Alice', 'FILbot I am back', ALICE, null); await wait();
  assert.doesNotMatch(JSON.stringify(calls.at(-1).messages), /castle idea|second turn/);
  h.resolver.clear(); h.binding.clear(); engine.clear();
  assert.deepEqual(engine.snapshot(), { rememberedPlayers: 0, pendingPlayers: 0 });
  assert.equal(h.leave(bob), false);
});
test('targeted cancellation cannot abort another player or allow stale finally to delete newer work', async () => {
  const h = harness(), alice = h.join('Alice', ALICE); h.join('Bob', BOB);
  const ai = h.emitChat('Alice', 'FILbot one', ALICE, null).identityContext;
  const bi = h.emitChat('Bob', 'FILbot two', BOB, null).identityContext;
  let time = 100000; const outstanding = [];
  const engine = createPlayerConversation({ registry: { has: () => true, generate: (_, req) => new Promise(resolve => outstanding.push({ resolve, signal: req.signal })) },
    getProvider: () => 'ollama', getModel: () => 'mock', getProfile: () => createProfileRegistry().get('default'), cooldownMs: 10000, now: () => time, validateIdentity: h.resolver.isCurrent });
  const old = engine.respond({ sender: 'Alice', botName: 'FILbot', message: 'FILbot one', ready: true, identityContext: ai });
  time += 10000; const bob = engine.respond({ sender: 'Bob', botName: 'FILbot', message: 'FILbot two', ready: true, identityContext: bi });
  engine.clearPlayer(ai.sessionKey); assert.equal(outstanding[0].signal.aborted, true); assert.equal(outstanding[1].signal.aborted, false);
  time += 10000; const newer = engine.respond({ sender: 'Alice', botName: 'FILbot', message: 'FILbot new', ready: true, identityContext: ai });
  assert.equal(outstanding.length, 3); outstanding[0].resolve({ text: '{"version":1,"reply":"stale"}' }); assert.equal(await old, null);
  assert.equal(engine.snapshot().pendingPlayers, 2);
  h.leave(alice); engine.clearPlayer(ai.sessionKey); outstanding[2].resolve({ text: '{"version":1,"reply":"too late"}' }); assert.equal(await newer, null);
  outstanding[1].resolve({ text: '{"version":1,"reply":"Bob reply"}' }); assert.equal(await bob, 'Bob reply');
});
test('missing identity never gets history and fake or stale contexts cannot become one-off identities', async () => {
  const h = harness(), player = h.join('Alice', ALICE), ctx = h.emitChat('Alice', 'FILbot hi', ALICE, null).identityContext;
  let time = 100000; const requests = [];
  const engine = createPlayerConversation({ registry: { has: () => true, generate: async (_, req) => { requests.push(req); return { text: '{"version":1,"reply":"ok"}' }; } }, getProvider: () => 'ollama', getModel: () => 'mock', getProfile: () => createProfileRegistry().get('default'), cooldownMs: 10000, now: () => time, validateIdentity: h.resolver.isCurrent });
  await engine.respond({ sender: 'Alice', botName: 'FILbot', message: 'FILbot secret', ready: true }); time += 20000;
  await engine.respond({ sender: 'Alice', botName: 'FILbot', message: 'FILbot again', ready: true });
  assert.doesNotMatch(JSON.stringify(requests[1].messages), /secret/); assert.equal(engine.snapshot().rememberedPlayers, 0);
  time += 20000; assert.equal(await engine.respond({ sender: 'Alice', botName: 'FILbot', message: 'FILbot hi', ready: true, identityContext: { ...ctx } }), null);
  h.leave(player); assert.equal(await engine.respond({ sender: 'Alice', botName: 'FILbot', message: 'FILbot hi', ready: true, identityContext: ctx }), null);
});
test('duplicate metadata cannot authorize two chat events from one object', () => {
  const h = harness(); h.join('Alice', ALICE); h.emitChat('Alice', 'FILbot hi', ALICE, null);
  const obj = h.raw[0].msg;
  h.binding.capture(obj, 'chat', ALICE, null);
  assert.equal(h.binding.consume({ jsonMsg: obj, sender: 'Alice', message: 'FILbot hi', translation: 'chat.type.text' }), null);
  const dup = { translate: 'chat.type.text' };
  h.binding.capture(dup, 'chat', ALICE, null); h.binding.capture(dup, 'chat', ALICE, null);
  assert.equal(h.binding.consume({ jsonMsg: dup, sender: 'Alice', message: 'FILbot hi', translation: 'chat.type.text' }), null);
});
test('sensitive-looking public messages and replies are excluded from retained session history', async () => {
  const h = harness(); h.join('Alice', ALICE); const ctx = h.emitChat('Alice', 'FILbot hi', ALICE, null).identityContext;
  let time = 100000; const requests = [];
  const engine = createPlayerConversation({ registry: { has: () => true, generate: async (_, req) => { requests.push(req); return { text: '{"version":1,"reply":"ok"}' }; } }, getProvider: () => 'ollama', getModel: () => 'mock', getProfile: () => createProfileRegistry().get('default'), cooldownMs: 10000, now: () => time, validateIdentity: h.resolver.isCurrent });
  await engine.respond({ sender: 'Alice', botName: 'FILbot', message: 'FILbot castle', ready: true, identityContext: ctx }); time += 20000;
  await engine.respond({ sender: 'Alice', botName: 'FILbot', message: 'FILbot my password is secret', ready: true, identityContext: ctx });
  assert.equal(engine.snapshot().rememberedPlayers, 0); time += 20000;
  await engine.respond({ sender: 'Alice', botName: 'FILbot', message: 'FILbot now build', ready: true, identityContext: ctx });
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /password|castle/);
});
test('policy config observes CLI over environment over JSON precedence', () => {
  const read = () => JSON.stringify({ socialIdentityPolicy: 'session' });
  assert.equal(parseAgentConfig(['--agent-config', 'settings.json'], {}, read).socialIdentityPolicy, 'session');
  assert.equal(parseAgentConfig(['--agent-config', 'settings.json'], { FILBOT_SOCIAL_IDENTITY_POLICY: 'disabled' }, read).socialIdentityPolicy, 'disabled');
  assert.equal(parseAgentConfig(['--agent-config', 'settings.json', '--social-identity-policy', 'session'], { FILBOT_SOCIAL_IDENTITY_POLICY: 'disabled' }, read).socialIdentityPolicy, 'session');
  assert.throws(() => parseAgentConfig(['--agent-config', 'settings.json'], {}, () => '{"socialIdentityPolicy":"proxy"}'));
});
test('actual pinned Mineflayer entity plugin orders player-list changes before join/update/leave events', () => {
  const bot = new EventEmitter(); bot._client = new EventEmitter(); bot.version = '1.20.4'; bot.registry = require('minecraft-data')('1.20.4'); bot.supportFeature = feature => bot.registry.supportFeature(feature);
  require('mineflayer/lib/plugins/entities')(bot); bot.entity = {};
  const resolver = createIdentityResolver({ server: scopeForServer('example.test', 25565), getPlayers: () => bot.players });
  const binding = createChatIdentityBinding({ resolver, getPlayers: () => bot.players, getBotName: () => 'FILbot' });
  const seen = [];
  bot.on('playerJoined', p => { assert.equal(bot.players[p.username], p); seen.push(['join', p]); resolver.observeJoin(p); });
  bot.on('playerUpdated', p => { assert.equal(bot.players[p.username], p); seen.push(['update', p]); resolver.observeJoin(p); });
  bot.on('playerLeft', p => { assert.equal(bot.players[p.username], undefined); seen.push(['leave', p]); assert.equal(resolver.observeLeave(p), true); });
  bot._client.emit('player_info', { action: { add_player: true }, data: [{ uuid: ALICE, player: { name: 'Alice', properties: [] } }] });
  const original = seen[0][1];
  const obj = { translate: 'chat.type.text' }; binding.capture(obj, 'chat', ALICE, null);
  const ctx = binding.consume({ jsonMsg: obj, sender: 'Alice', message: 'FILbot hi', translation: 'chat.type.text' }).identityContext;
  bot._client.emit('player_info', { action: { update_latency: true }, data: [{ uuid: ALICE, latency: 10 }] });
  assert.equal(seen[1][1], original); assert.equal(resolver.isCurrent(ctx), true);
  bot._client.emit('player_remove', { players: [ALICE] }); assert.equal(resolver.isCurrent(ctx), false);
  bot._client.emit('player_info', { action: { add_player: true }, data: [{ uuid: ALICE, player: { name: 'Alice', properties: [] } }] });
  assert.notEqual(seen[3][1], original); assert.notEqual(resolver.get('Alice').sessionKey, ctx.sessionKey);
  assert.deepEqual(seen.map(item => item[0]), ['join', 'update', 'leave', 'join']);
});
test('a leave for the actual player object clears a stale missing or malformed UUID without wildcard matching', () => {
  for (const bad of [undefined, 'not-a-uuid']) {
    const h = harness(), player = h.join('Alice', ALICE), key = h.resolver.get('Alice').sessionKey;
    player.uuid = bad;
    assert.equal(h.resolver.observeLeave({ username: 'Alice', uuid: bad }), false);
    assert.equal(h.resolver.observeLeave(player), false); // still listed; possible stale notification
    assert.equal(h.leave(player), true);
    assert.equal(h.resolver.get('Alice'), null);
    const replacement = h.join('Alice', ALICE); assert.notEqual(h.resolver.get('Alice').sessionKey, key);
    assert.equal(h.resolver.observeLeave(player), false); assert.equal(h.bot.players.Alice, replacement);
  }
});
test('name and UUID mutations invalidate previously issued identities', () => {
  const h = harness(), player = h.join('Alice', ALICE); const first = h.emitChat('Alice', 'FILbot hi', ALICE, null).identityContext;
  player.uuid = BOB; assert.equal(h.resolver.isCurrent(first), false);
  h.resolver.observeJoin(player); const second = h.emitChat('Alice', 'FILbot hi', BOB, null).identityContext;
  assert.notEqual(first.sessionKey, second.sessionKey);
  delete h.bot.players.Alice; player.username = 'Alicia'; h.bot.players.Alicia = player;
  h.resolver.observeJoin(player); assert.equal(h.resolver.get('Alice'), null); assert.equal(h.resolver.isCurrent(second), false);
  assert.notEqual(h.resolver.get('Alicia').sessionKey, second.sessionKey);
  player.username = '!bad'; h.resolver.observeJoin(player); assert.equal(h.resolver.get('Alicia'), null);
});
test('recognized privacy request is intercepted between actual chat plugin and mock provider', async () => {
  const h = harness(); h.join('Alice', ALICE); let calls = 0; const replies = [], guard = createPrivacyGuard();
  const engine = createPlayerConversation({ registry: { has: () => true, generate: async () => { calls++; return { text: '{"version":1,"reply":"ok"}' }; } }, getProvider: () => 'ollama', getModel: () => 'mock', getProfile: () => createProfileRegistry().get('default'), validateIdentity: h.resolver.isCurrent });
  h.onBound.push(event => {
    const privacy = guard.handle({ ...event, botName: 'FILbot', ready: true });
    if (privacy.handled) { replies.push(privacy.reply); return; }
    void engine.respond({ ...event, botName: 'FILbot', ready: true });
  });
  h.emitChat('Alice', 'سلام FILbot، همه خاطراتت از من رو پاک کن', ALICE, null); await wait();
  assert.equal(calls, 0); assert.match(replies[0], /cannot verify/);
});


test('resolves any live player-chat sender without requiring a bot mention', () => {
  const h = harness();
  h.join('Alice', ALICE);
  assert.equal(h.binding.resolveIncomingSender({
    message: { toString: () => '<Alice> hello everyone' },
    position: 'chat',
    senderUuid: ALICE,
    verified: true
  }).username, 'Alice');
  assert.equal(h.binding.resolveIncomingSender({
    message: { toString: () => '<Alice> hello everyone' },
    position: 'chat',
    senderUuid: BOB,
    verified: true
  }), null);
  assert.equal(h.binding.resolveIncomingSender({
    message: { toString: () => '<Alice> hello everyone' },
    position: 'chat',
    senderUuid: ALICE,
    verified: false
  }), null);
});

test('resolves vanilla translated system-chat relays for unmentioned public profile observation', () => {
  const h = harness();
  h.join('Alice', ALICE);
  const message = {
    json: {
      translate: 'chat.type.text',
      with: [{ text: 'Alice' }, { text: 'hello everyone without mentioning FILbot' }]
    },
    toString: () => '<Alice> hello everyone without mentioning FILbot'
  };
  const identity = h.binding.resolveIncomingSender({ message, position: 'system' });
  assert.equal(identity.username, 'Alice');
  assert.equal(identity.uuid, ALICE);
  const routed = h.binding.consumeIncoming({ message, position: 'system' });
  assert.equal(routed.event.sender, 'Alice');
  assert.equal(routed.event.message, '@FILbot hello everyone without mentioning FILbot');
});

test('resolves typed NBT-wrapped system chat so public profile observation can identify the sender', () => {
  const h = harness();
  h.join('Alice', ALICE);
  const component = {
    type: 'compound',
    value: {
      text: { type: 'string', value: '' },
      extra: {
        type: 'list',
        value: {
          type: 'compound',
          value: [
            { text: { type: 'string', value: '[VIP] Alice: ' }, color: { type: 'string', value: 'gold' } },
            { text: { type: 'string', value: 'hello everyone' } }
          ]
        }
      }
    }
  };
  const message = {
    json: component,
    toString: () => '[VIP] Alice: hello everyone'
  };

  const identity = h.binding.resolveIncomingSender({ message, position: 'system' });
  assert.equal(identity.username, 'Alice');
  assert.equal(identity.uuid, ALICE);
  const routed = h.binding.consumeIncoming({ message, position: 'system' });
  assert.equal(routed.event.sender, 'Alice');
  assert.equal(routed.event.message, '@FILbot hello everyone');
});

test('resolves a decorated system-chat sender only through a unique current roster match', () => {
  const h = harness();
  h.join('Alice', ALICE);
  const wrapped = value => ({ json: { text: value } });
  assert.equal(h.binding.resolveIncomingSender({
    message: wrapped('[Member] Alice? hello without mentioning the bot'),
    position: 'system'
  }).uuid, ALICE);
  assert.equal(h.binding.resolveIncomingSender({
    message: wrapped('[Member] Unknown? hello'),
    position: 'system'
  }), null);
  h.join('Bob', ALICE);
  assert.equal(h.binding.resolveIncomingSender({
    message: wrapped('[Member] Alice? hello'),
    position: 'system'
  }), null, 'ambiguous player UUIDs cannot identify a sender');
});
