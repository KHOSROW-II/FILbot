'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createChatTransportMonitor } = require('../src/diagnostics/chat-transport-monitor');
const SELF = '406cf726-fb6d-3fa0-8a76-8aa449abcddb';
function fixture({ chat = null } = {}) {
  const client = new EventEmitter();
  Object.assign(client, { state: 'play', ended: false, uuid: SELF, serializer: { writable: true }, socket: { writable: true, destroyed: false } });
  const writes = [], events = [], logs = [], timers = [];
  client.write = (name, params) => writes.push({ name, params });
  if (chat) client.chat = chat;
  const monitor = createChatTransportMonitor({ _client: client }, {
    timeoutMs: 1000,
    onEvent: (level, event, context) => events.push({ level, event, context }),
    log: (...args) => logs.push(args),
    setTimeoutImpl: fn => { const timer = { fn, cleared: false, unref() {} }; timers.push(timer); return timer; },
    clearTimeoutImpl: timer => { if (timer) timer.cleared = true; }
  });
  return { client, writes, events, logs, timers, monitor };
}
test('outgoing chat is observed at the protocol writer and confirmed only by a matching self echo', () => {
  const h = fixture(), originalWrite = h.client.write;
  h.monitor.expectEcho('Hello from FILbot');
  h.client.write('chat_message', { message: 'Hello from FILbot' });
  assert.equal(h.writes.length, 1);
  assert.equal(h.events.at(-1).event, 'CHAT_PACKET_SUBMITTED');
  assert.equal(h.events.at(-1).context.kind, 'message');
  h.client.emit('playerChat', { sender: SELF, plainMessage: 'Hello from FILbot' });
  assert.equal(h.events.at(-1).event, 'CHAT_SERVER_ECHO_OBSERVED');
  assert.equal(h.monitor.status().pendingEchoes, 0);
  assert.equal(h.timers[0].cleared, true);
  h.monitor.close(); assert.equal(h.client.write, originalWrite);
});
test('protocol writer refusal is distinguished from a queued Mineflayer call', () => {
  const h = fixture(); h.client.serializer.writable = false;
  h.monitor.expectEcho('This cannot be written');
  h.client.write('chat_message', { message: 'This cannot be written' });
  assert.ok(h.events.some(item => item.event === 'CHAT_PACKET_NOT_SUBMITTED'));
  assert.equal(h.writes.length, 0);
  h.timers[0].fn();
  assert.equal(h.events.at(-1).event, 'CHAT_PACKET_NOT_OBSERVED');
  h.monitor.close();
});
test('absence of a server echo stays explicitly unconfirmed, not reported as delivery failure', () => {
  const h = fixture(); h.monitor.expectEcho('Maybe the server suppresses self echoes');
  h.client.write('chat_message', { message: 'Maybe the server suppresses self echoes' });
  h.timers[0].fn();
  assert.equal(h.events.at(-1).event, 'CHAT_SERVER_ECHO_NOT_OBSERVED');
  assert.equal(h.events.at(-1).level, 'warn');
  assert.match(h.logs.at(-1)[1], /delivery remains unconfirmed/u);
  h.monitor.close();
});
test('chat preview is not counted as the final outbound chat packet', () => {
  const h = fixture(); h.monitor.expectEcho('Previewed message');
  h.client.write('chat_preview', { message: 'Previewed message' });
  assert.equal(h.events.at(-1).event, 'CHAT_PREVIEW_REQUESTED');
  h.client.write('chat_message', { message: 'Previewed message' });
  assert.equal(h.events.at(-1).event, 'CHAT_PACKET_SUBMITTED');
  h.monitor.close();
});
test('chat API exceptions are logged without poisoning Mineflayers queued send chain', () => {
  const error = Object.assign(new Error('private details'), { code: 'CHAT_TEST_FAILURE' });
  const h = fixture({ chat() { throw error; } });
  const original = h.client.chat;
  assert.doesNotThrow(() => h.client.chat('outgoing'));
  assert.equal(h.events.at(-1).event, 'CHAT_CLIENT_API_FAILED');
  assert.equal(h.events.at(-1).context.error, error);
  h.monitor.close(); assert.equal(h.client.chat, original);
});
