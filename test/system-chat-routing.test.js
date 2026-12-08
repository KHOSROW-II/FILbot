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
const { routeAiChat } = require('../src/social/ai-chat-router');
const { scopeForServer } = require('../src/social/memory-store');
const ALICE = '12345678-1234-4234-8234-123456789abc';
const BOB = '87654321-1234-4234-8234-123456789abc';

function fixture({ invoke = async () => ({ text: '{"version":1,"reply":"Hello there!"}' }), policy = 'session', modern = false } = {}) {
  const bot = new EventEmitter(); bot._client = new EventEmitter(); const sent = [];
  bot._client.chat = text => sent.push(text); bot.supportFeature = feature => modern && feature === 'clientsideChatFormatting';
  bot.registry = require('minecraft-data')('1.20.4');
  if (modern) bot.registry.chatFormattingById = { 0: { formatString: 'chat.type.text', parameters: ['sender', 'content'] } }; bot.username = 'blyatBot'; bot.players = {};
  injectChat(bot, {});
  const resolver = createIdentityResolver({ server: scopeForServer('example.test', 25565), getPlayers: () => bot.players });
  const binding = createChatIdentityBinding({ resolver, getPlayers: () => bot.players, getBotName: () => bot.username });
  const requests = [], errors = [], events = [], tasks = [], resolutions = [], logs = [];
  const registry = { has: () => true, generate: () => { throw Error('must use shared manager'); } };
  const manager = { generate: async (provider, request, options) => { requests.push({ provider, request, options }); return invoke(provider, request, options); } };
  const conversation = createPlayerConversation({ registry, requestManager: manager, getProvider: () => 'ollama', getModel: () => 'model',
    getProfile: () => createProfileRegistry().get('default'), cooldownMs: 10000, validateIdentity: resolver.isCurrent, onError: () => errors.push('provider_failed') });
  const privacyGuard = createPrivacyGuard();
  let ready = true, enabled = true;
  bot.on('message', (message, position, uuid, verified) => {
    const resolved = binding.consumeIncoming({ message, position, senderUuid: uuid, verified });
    resolutions.push(resolved); if (!resolved.event) return;
    events.push(resolved.event);
    tasks.push(routeAiChat({ event: resolved.event, binding, conversation, privacyGuard, botName: bot.username,
      identityPolicy: policy, isReady: () => ready, isEnabled: () => enabled, getContext: () => ({}),
      send: reply => { bot.chat(reply); return true; }, log: (level, text) => logs.push({ level, text }) }));
  });
  function join(username, uuid) { const player = { username, uuid }; bot.players[username] = player; resolver.observeJoin(player); return player; }
  function leave(player) { if (bot.players[player.username] === player) delete bot.players[player.username]; resolver.observeLeave(player); }
  function system(component, positionId = 1) { bot._client.emit('systemChat', { formattedMessage: JSON.stringify(component), positionId }); return resolutions.at(-1); }
  function player(component, uuid, verified = null) { bot._client.emit('playerChat', { formattedMessage: JSON.stringify(component), sender: uuid, verified }); return resolutions.at(-1); }
  return { bot, resolver, binding, conversation, requests, errors, sent, events, resolutions, tasks, logs, join, leave, system, player,
    setReady: value => { ready = value; }, setEnabled: value => { enabled = value; } };
}

test('GameUP systemChat resolves roster UUID and reaches the real conversation and bot.chat pipeline', async () => {
  const h = fixture(); const player = h.join('WahramV', ALICE);
  const { event } = h.system({ text: '[Member] WahramV ? @blyatBot hello' });
  assert.equal(event.sender, player.username); assert.equal(event.senderUuid, player.uuid);
  assert.equal(event.message, '@blyatBot hello'); assert.equal(event.body, 'hello');
  assert.equal(event.source, 'system_chat_roster_resolved'); assert.equal(event.identityResolution, 'online_player_registry');
  assert.equal(event.identityContext, null); assert.equal((await h.tasks[0]).status, 'queued');
  assert.equal(h.requests.length, 1); assert.equal(h.requests[0].options.category, 'interactive_chat');
  assert.equal(JSON.parse(h.requests[0].request.messages.at(-1).content).playerMessage, 'hello');
  assert.deepEqual(h.sent, ['WahramV: Hello there!']);
  assert.ok(h.logs.some(x => x.text.includes('server delivery is not yet confirmed'))); assert.equal(h.conversation.snapshot().rememberedPlayers, 0);
  assert.ok(h.logs.some(x => x.text.includes(ALICE))); assert.doesNotMatch(JSON.stringify(h.logs), /hello/i);
});

test('normal playerChat uses packet UUID and current roster identity', async () => {
  const h = fixture(); h.join('WahramV', ALICE);
  const { event } = h.player({ translate: 'chat.type.text', with: [{ text: 'WahramV' }, { text: '@blyatBot hello' }] }, ALICE, true);
  assert.equal(event.sender, 'WahramV'); assert.equal(event.senderUuid, ALICE); assert.equal(event.source, 'player_chat_packet');
  assert.equal(event.identityContext.signatureStatus, 'verified'); assert.equal((await h.tasks[0]).status, 'queued');
  assert.equal(h.requests.length, 1); assert.equal(h.sent.length, 1);
});

test('server-independent headers, structured components and mentions on either side', async () => {
  const cases = [
    { text: '[VIP] WahramV: @blyatBot hello' }, { text: '<WahramV> @blyatBot hello' },
    { text: 'WahramV » hello @blyatBot' }, { text: 'WahramV: hello @blyatBot' },
    { text: '@blyatBot [VIP] WahramV: hello' },
    { text: '§a[VIP] ', extra: [{ text: 'WahramV', bold: true }, { text: ' » ', extra: [{ text: '@blyatBot hello' }] }] }
  ];
  for (const value of cases) {
    const h = fixture(); h.join('WahramV', ALICE); const { event } = h.system(value);
    assert.ok(event, JSON.stringify(value)); assert.equal(event.body, 'hello'); assert.equal(event.senderUuid, ALICE);
    assert.equal((await h.tasks[0]).status, 'queued');
  }
});

test('only a unique current header player with a valid UUID can resolve', () => {
  let h = fixture(); h.join('WahramV', ALICE); h.join('WahramV2', BOB);
  assert.equal(h.system({ text: 'WahramV2: hi @blyatBot' }).event.senderUuid, BOB);
  h = fixture(); h.join('WahramV', ALICE);
  assert.equal(h.system({ text: '[Member] Offline: hello WahramV @blyatBot' }).reason, 'sender_not_found');
  assert.equal(h.system({ text: '[Server] hello WahramV @blyatBot' }).reason, 'sender_header_unavailable');
  assert.equal(h.system({ text: '[Member] Offline: @blyatBot hello' }).reason, 'sender_not_found');
  assert.equal(h.system({ text: 'WahramV: ordinary chat' }).reason, 'mention_missing');
  assert.equal(h.system({ text: 'WahramV: @blyatBot hi' }, 2).reason, 'unsupported_position');
  h = fixture(); h.join('WahramV', null); assert.equal(h.system({ text: 'WahramV: @blyatBot hi' }).reason, 'uuid_missing');
  h = fixture(); h.join('WahramV', 'invalid'); assert.equal(h.system({ text: 'WahramV: @blyatBot hi' }).reason, 'invalid_uuid');
  h = fixture(); h.join('WahramV', ALICE); h.join('wahramv', BOB);
  assert.equal(h.system({ text: 'WahramV: @blyatBot hi' }).reason, 'ambiguous_sender');
  h = fixture(); h.join('WahramV', ALICE); h.join('Other', ALICE);
  assert.equal(h.system({ text: 'WahramV: @blyatBot hi' }).reason, 'ambiguous_sender');
  h = fixture(); h.join('blyatBot', ALICE); assert.equal(h.system({ text: 'blyatBot: @blyatBot hi' }).reason, 'self_message');
});

test('duplicate events and stale players cannot deliver late responses after leave, rejoin, or reconnect', async () => {
  let finish; const h = fixture({ invoke: () => new Promise(resolve => { finish = resolve; }) });
  const first = h.join('WahramV', ALICE); h.system({ text: 'WahramV: @blyatBot hello' });
  assert.equal(h.requests.length, 1);
  const component = require('prismarine-chat')(h.bot.registry).fromNotch(JSON.stringify({ text: 'WahramV: @blyatBot again' }));
  h.bot.emit('message', component, 'system', null); h.bot.emit('message', component, 'system', null);
  assert.equal(h.resolutions.at(-1).reason, 'duplicate_event');
  h.leave(first); h.join('WahramV', ALICE); finish({ text: '{"version":1,"reply":"stale"}' });
  assert.equal((await h.tasks[0]).status, 'stale_identity'); assert.deepEqual(h.sent, []);
  h.binding.clear(); h.resolver.clear(); assert.equal(h.binding.isCurrentMessage(h.events[0]), false);
});

test('privacy requests from roster-resolved system chat are denied without provider generation', async () => {
  const h = fixture(); h.join('WahramV', ALICE); h.system({ text: 'WahramV: @blyatBot forget my memories' });
  assert.equal((await h.tasks[0]).status, 'privacy_guard'); assert.equal(h.requests.length, 0);
  assert.match(h.sent[0], /cannot verify identity/i); assert.equal(h.conversation.snapshot().rememberedPlayers, 0);
});

test('playerChat rejects missing, invalid, stale, duplicate and explicitly invalid packet identities', () => {
  const chat = { translate: 'chat.type.text', with: [{ text: 'WahramV' }, { text: '@blyatBot hi' }] };
  let h = fixture(); h.join('WahramV', ALICE);
  assert.equal(h.player(chat, null).reason, 'invalid_packet_uuid');
  assert.equal(h.player(chat, 'broken').reason, 'invalid_packet_uuid');
  assert.equal(h.player(chat, BOB).reason, 'sender_not_found');
  assert.equal(h.player(chat, ALICE, false).reason, 'invalid_signature');
  assert.equal(h.player({ translate: 'commands.message.display.incoming', with: [{ text: 'WahramV' }, { text: '@blyatBot hi' }] }, ALICE).reason, 'unsupported_chat_type');
  h.join('Other', ALICE); assert.equal(h.player(chat, ALICE).reason, 'sender_not_found');
  assert.equal(h.requests.length, 0);
});

test('bounded structured parsing supports only vanilla public-chat translation and rejects unsafe components', async () => {
  const { boundedChatText, inspectChatText } = require('../src/social/bounded-chat-text');
  const h = fixture(); h.join('WahramV', ALICE);
  const translated = h.system({ translate: 'chat.type.text', with: [{ text: 'WahramV' }, { text: '@blyatBot hi' }] });
  assert.equal(translated.event.sender, 'WahramV');
  assert.equal(translated.event.message, '@blyatBot hi');
  assert.equal(translated.event.body, 'hi');
  assert.equal((await h.tasks[0]).status, 'queued');
  assert.equal(inspectChatText({ translate: 'chat.type.text', with: [{ text: 'Alice' }, { text: 'hello' }] }).text, '<Alice> hello');
  assert.equal(inspectChatText({ translate: 'commands.message.display.incoming', with: [{ text: 'Alice' }, { text: 'hello' }] }).reason, 'unsupported_component');
  assert.equal(inspectChatText({ text: 123 }).text, '123');
  assert.equal(inspectChatText({ '': 'legacy literal' }).text, 'legacy literal');
  assert.equal(inspectChatText({ text: null, extra: [{ text: '[Member] WahramV ? @blyatBot hi' }] }).text, '[Member] WahramV ? @blyatBot hi');
  assert.equal(inspectChatText({ text: null, extra: [] }).text, '');
  assert.equal(boundedChatText({ text: 'x'.repeat(2049) }), null);
  assert.equal(inspectChatText({ text: 'x'.repeat(2049) }).reason, 'formatted_text_too_long');
  let nested = { text: 'WahramV: @blyatBot hi' };
  for (let n = 0; n < 20; n++) nested = { text: '', extra: [nested] };
  assert.equal(boundedChatText(nested), null);
  const cyclic = { text: '' }; cyclic.extra = [cyclic]; assert.equal(boundedChatText(cyclic), null);
  assert.equal(boundedChatText({ text: 'x', extra: Array.from({ length: 300 }, () => ({ text: 'x' })) }), null);
});

test('the real conversation explains cooldown and invalid provider replies without logging content', async () => {
  let h = fixture(); h.join('WahramV', ALICE); h.system({ text: 'WahramV: @blyatBot hello' });
  assert.equal((await h.tasks[0]).status, 'queued'); h.system({ text: 'WahramV: @blyatBot private words' });
  assert.equal((await h.tasks[1]).status, 'cooldown'); assert.doesNotMatch(JSON.stringify(h.logs), /private words/);
  h = fixture({ invoke: async () => ({ text: 'not json' }) }); h.join('WahramV', ALICE);
  h.system({ text: 'WahramV: @blyatBot hello' });
  assert.equal((await h.tasks[0]).status, 'invalid_provider_response'); assert.deepEqual(h.sent, []);
});

test('Mineflayer legacy canned chat event still receives normal player messages', () => {
  const h = fixture(); const legacy = [];
  h.bot.on('chat', (sender, message, translation) => legacy.push({ sender, message, translation }));
  h.player({ translate: 'chat.type.text', with: [{ text: 'Alice' }, { text: 'hello' }] }, ALICE);
  assert.deepEqual(legacy, [{ sender: 'Alice', message: 'hello', translation: 'chat.type.text' }]);
});


test('modern 1.20.4 client-side formatted playerChat goes through the real handler', async () => {
  const h = fixture({ modern: true }); h.join('WahramV', ALICE);
  h.bot._client.emit('playerChat', { type: { chatType: 0 }, senderName: JSON.stringify({ text: 'WahramV' }),
    formattedMessage: JSON.stringify({ text: '@blyatBot hello' }), sender: ALICE, verified: true });
  assert.equal(h.events[0].source, 'player_chat_packet'); assert.equal(h.events[0].senderUuid, ALICE);
  assert.equal((await h.tasks[0]).status, 'queued'); assert.deepEqual(h.sent, ['WahramV: Hello there!']);
});
