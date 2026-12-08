'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createChatTransportMonitor } = require('../src/diagnostics/chat-transport-monitor');
const SELF = '406cf726-fb6d-3fa0-8a76-8aa449abcddb';
const OTHER = '506cf726-fb6d-3fa0-8a76-8aa449abcddb';

function fixture({ chat = message => chats.push(message), onIncoming = () => {} } = {}) {
  const client = new EventEmitter();
  Object.assign(client, { state: 'play', ended: false, uuid: SELF, serializer: { writable: true }, socket: { writable: true, destroyed: false } });
  const writes = [], chats = [], events = [], logs = [], timers = [];
  client.write = (name, params) => writes.push({ name, params });
  client.chat = chat;
  const bot = new EventEmitter();
  Object.assign(bot, {
    _client: client,
    username: 'FILbot',
    uuid: SELF,
    players: { FILbot: { uuid: SELF } },
    chat: message => client.chat(message)
  });
  const monitor = createChatTransportMonitor(bot, {
    timeoutMs: 1000, onIncoming,
    onEvent: (level, event, context) => events.push({ level, event, context }),
    log: (...args) => logs.push(args),
    setTimeoutImpl: fn => { const timer = { fn, cleared: false, unref() {} }; timers.push(timer); return timer; },
    clearTimeoutImpl: timer => { if (timer) timer.cleared = true; }
  });
  return { bot, client, writes, chats, events, logs, timers, monitor };
}

test('outgoing replies use bot.chat unchanged; the monitor never patches or writes protocol packets', () => {
  const h = fixture();
  const originalWrite = h.client.write;
  const originalChat = h.client.chat;
  h.bot.chat('A normal AI reply');
  assert.deepEqual(h.chats, ['A normal AI reply']);
  assert.deepEqual(h.writes, []);
  assert.equal(h.client.write, originalWrite);
  assert.equal(h.client.chat, originalChat);
  h.monitor.close();
  assert.equal(h.client.write, originalWrite);
  assert.equal(h.client.chat, originalChat);
});

test('server echo is confirmed only when the matching sender UUID is the bot', () => {
  const h = fixture(), confirmations = [];
  h.monitor.expectEcho('Hello from FILbot', detail => confirmations.push(detail));
  h.bot.chat('Hello from FILbot');
  h.client.emit('playerChat', { sender: SELF, plainMessage: 'Hello from FILbot' });
  assert.equal(h.events.at(-1).event, 'CHAT_SERVER_ECHO_OBSERVED');
  assert.equal(h.events.at(-1).context.source, 'player_chat');
  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].source, 'player_chat');
  assert.equal(h.monitor.status().pendingEchoes, 0);
  assert.equal(h.timers[0].cleared, true);
  h.monitor.close();
});

test('a different player repeating the exact text cannot satisfy self-echo', () => {
  const h = fixture();
  h.monitor.expectEcho('identical public message');
  h.client.emit('playerChat', { sender: OTHER, plainMessage: 'identical public message' });
  assert.equal(h.monitor.status().pendingEchoes, 1);
  assert.notEqual(h.events.at(-1)?.event, 'CHAT_SERVER_ECHO_OBSERVED');
  h.monitor.close();
});

test('system-chat echo is recognized only when bot username labels the exact body', () => {
  const h = fixture();
  h.monitor.expectEcho('System echoed reply');
  h.client.emit('systemChat', { positionId: 1, formattedMessage: JSON.stringify({ text: '[VIP] FILbot: System echoed reply' }) });
  assert.equal(h.events.at(-1).event, 'CHAT_SERVER_ECHO_OBSERVED');
  assert.equal(h.events.at(-1).context.source, 'system_chat_self_labelled');
  h.monitor.close();
});

test('system chat without bot-name header does not prove self delivery', () => {
  const h = fixture();
  h.monitor.expectEcho('some shared text');
  h.client.emit('systemChat', { positionId: 1, formattedMessage: JSON.stringify({ text: 'some shared text' }) });
  assert.equal(h.monitor.status().pendingEchoes, 1);
  h.monitor.close();
});

test('player-chat events are exposed to the bounded social observer with normalized UUID', () => {
  const incoming = [];
  const h = fixture({ onIncoming: item => incoming.push(item) });
  const uuidBytes = Buffer.from(OTHER.replace(/-/gu, ''), 'hex');
  h.client.emit('playerChat', { sender: uuidBytes, plainMessage: 'Hello @Alice', verified: true, type: 1 });
  assert.equal(incoming.length, 1);
  assert.equal(incoming[0].senderUuid, uuidBytes.toString('hex'));
  assert.equal(incoming[0].message, 'Hello @Alice');
  h.monitor.close();
});

test('missing server echo stays explicitly unconfirmed without affecting Mineflayer send', () => {
  const h = fixture();
  h.monitor.expectEcho('Maybe the server suppresses self echoes');
  h.bot.chat('Maybe the server suppresses self echoes');
  h.timers[0].fn();
  assert.equal(h.events.at(-1).event, 'CHAT_SERVER_ECHO_NOT_OBSERVED');
  assert.equal(h.events.at(-1).level, 'warn');
  assert.match(h.logs.at(-1)[1], /delivery remains unconfirmed/u);
  assert.deepEqual(h.chats, ['Maybe the server suppresses self echoes']);
  h.monitor.close();
});

test('Mineflayer chat API errors are not swallowed by the echo observer', () => {
  const error = Object.assign(new Error('private details'), { code: 'CHAT_TEST_FAILURE' });
  const h = fixture({ chat() { throw error; } });
  const original = h.client.chat;
  assert.throws(() => h.bot.chat('outgoing'), caught => caught === error);
  assert.equal(h.client.chat, original);
  h.monitor.close();
});

test('normalized Mineflayer message event confirms a system-formatted bot echo', () => {
  const h = fixture(), confirmations = [];
  h.monitor.expectEcho('Visible player reply', detail => confirmations.push(detail));
  h.bot.emit('message', { toString: () => '[VIP] FILbot: Visible player reply' }, 'system', null);
  assert.equal(h.events.at(-1).event, 'CHAT_SERVER_ECHO_OBSERVED');
  assert.equal(h.events.at(-1).context.source, 'bot_message_system_chat');
  assert.equal(confirmations.length, 1);
  h.monitor.close();
});

test('normalized Mineflayer chat event confirms a player echo only for the bot UUID', () => {
  const h = fixture(), confirmations = [];
  h.monitor.expectEcho('Signed player reply', detail => confirmations.push(detail));
  h.bot.emit('message', { toString: () => 'FILbot: Signed player reply' }, 'chat', Buffer.from(SELF.replace(/-/gu, ''), 'hex'));
  assert.equal(h.events.at(-1).event, 'CHAT_SERVER_ECHO_OBSERVED');
  assert.equal(h.events.at(-1).context.source, 'bot_message_player_chat');
  assert.equal(confirmations.length, 1);
  h.monitor.close();
});
