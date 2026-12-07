'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const injectChat = require('mineflayer/lib/plugins/chat');
const { createIdentityResolver } = require('../src/social/identity');
const { createChatIdentityBinding } = require('../src/social/chat-identity-binding');
const { createPrivacyGuard } = require('../src/social/privacy-guard');
const { scopeForServer } = require('../src/social/memory-store');

const ALICE = '12345678-1234-4234-8234-123456789abc';
const BOB = '87654321-1234-4234-8234-123456789abc';
const BOT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function harness() {
  const bot = new EventEmitter();
  bot._client = new EventEmitter();
  bot._client.chat = () => {};
  bot.supportFeature = () => false;
  bot.registry = require('minecraft-data')('1.20.4');
  bot.username = 'FILbot';
  bot.players = {};
  injectChat(bot, {});

  const resolver = createIdentityResolver({
    server: scopeForServer('example.test', 25565),
    getPlayers: () => bot.players
  });
  const binding = createChatIdentityBinding({
    resolver,
    getPlayers: () => bot.players,
    getBotName: () => bot.username
  });
  const incoming = [];
  let legacyChatEvents = 0;
  bot.on('message', (message, position, senderUuid, verified) => {
    incoming.push(binding.consumeMessage({ message, position, senderUuid, verified }));
  });
  bot.on('chat', () => { legacyChatEvents += 1; });

  function join(username, uuid) {
    const player = { username, uuid };
    bot.players[username] = player;
    resolver.observeJoin(player);
    return player;
  }

  function emitPlayerChat(formattedMessage, senderUuid, verified = null) {
    const previousCount = incoming.length;
    bot._client.emit('playerChat', {
      formattedMessage: JSON.stringify(formattedMessage),
      sender: senderUuid,
      verified
    });
    return incoming.length > previousCount ? incoming.at(-1) : null;
  }

  return { bot, resolver, binding, incoming, join, emitPlayerChat, get legacyChatEvents() { return legacyChatEvents; } };
}

test('routes decorated custom server chat without requiring Mineflayer legacy chat patterns', () => {
  const h = harness();
  h.join('WahramV', ALICE);

  const event = h.emitPlayerChat({ text: '[Member] WahramV ? @FILbot hi' }, ALICE);

  assert.ok(event);
  assert.equal(event.sender, 'WahramV');
  assert.equal(event.message, '@FILbot hi');
  assert.equal(event.translation, 'player_chat');
  assert.equal(event.identityContext.username, 'WahramV');
  assert.equal(h.legacyChatEvents, 0);
});

test('extracts the message when the bot mention appears after the player text', () => {
  const h = harness();
  h.join('WahramV', ALICE);

  const event = h.emitPlayerChat({ text: '<WahramV> hello @FILbot' }, ALICE);

  assert.ok(event);
  assert.equal(event.message, '@FILbot hello');
});

test('supports structured component text and formats that omit the visible sender name', () => {
  const h = harness();
  h.join('WahramV', ALICE);

  const event = h.emitPlayerChat({
    text: '',
    extra: [
      { text: '[VIP] ' },
      { text: 'WahramV', bold: true },
      { text: ' » ' },
      { text: '@FILbot can you help?' }
    ]
  }, ALICE);

  assert.ok(event);
  assert.equal(event.message, '@FILbot can you help?');

  const compact = h.emitPlayerChat({ text: '@FILbot where are you?' }, ALICE);
  assert.ok(compact);
  assert.equal(compact.message, '@FILbot where are you?');
});

test('does not trust formatted names, system chat, unknown UUIDs, invalid signatures, or the bot itself', () => {
  const h = harness();
  h.join('WahramV', ALICE);
  h.join('FILbot', BOT);

  assert.equal(h.emitPlayerChat({ text: '[Admin] WahramV @FILbot hello' }, BOB), null);
  assert.equal(h.emitPlayerChat({ text: '[Member] WahramV @FILbot hello' }, ALICE, false), null);
  assert.equal(h.emitPlayerChat({ text: '[Member] WahramV ordinary message' }, ALICE), null);
  assert.equal(h.emitPlayerChat({ text: '[Server] @FILbot hello' }, BOT), null);

  h.bot._client.emit('systemChat', {
    formattedMessage: JSON.stringify({ text: '[Member] WahramV @FILbot hello' }),
    positionId: 1
  });
  assert.equal(h.incoming.at(-1), null);
});

test('privacy guard also sees the UUID-bound custom player-chat path', () => {
  const guard = createPrivacyGuard();
  const result = guard.handle({
    sender: 'WahramV',
    botName: 'FILbot',
    message: '@FILbot forget my memories',
    translation: 'player_chat',
    ready: true
  });
  assert.equal(result.handled, true);
  assert.match(result.reply, /cannot verify identity/i);
});
