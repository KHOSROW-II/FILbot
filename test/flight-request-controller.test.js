'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  DEFAULT_FLIGHT_ACK_TIMEOUT_MS,
  createFlightRequestController
} = require('../src/behavior/flight-request-controller');

function makeBot(initialFlying = false) {
  const bot = new EventEmitter();
  bot._filbotAbilitiesKnown = true;
  bot.abilities = { flying: initialFlying };
  return bot;
}

test('flight enable holds movement until the server ability packet confirms it', () => {
  const bot = makeBot(false);
  const sent = [];
  const updates = [];
  const controller = createFlightRequestController(bot, {
    request: (desired, options) => {
      sent.push({ desired, options });
      return { ok: true };
    },
    ackTimeoutMs: 2000,
    onUpdate: update => updates.push(update)
  });

  const first = controller.request(true, 100);
  assert.equal(first.ok, true);
  assert.equal(first.ready, false);
  assert.equal(first.pending, true);
  assert.equal(first.sent, true);
  assert.equal(controller.pending, true);
  assert.equal(controller.retryAt, 2100);

  assert.equal(controller.request(true, 500).sent, false);
  assert.equal(sent.length, 1, 'polls do not resend before the acknowledgement timeout');

  bot.abilities.flying = true;
  bot.emit('abilities', bot.abilities);
  assert.equal(controller.pending, null);
  assert.equal(controller.lastResponse.accepted, true);
  assert.equal(controller.request(true, 600).ready, true);
  assert.deepEqual(updates.map(update => update.type), ['request_sent', 'request_confirmed']);

  controller.cleanup();
  assert.equal(bot.listenerCount('abilities'), 0);
});

test('server-granted flight is locally usable without a server ability echo', () => {
  const bot = makeBot(false);
  bot.game = { gameMode: 'creative' };
  bot.abilities.mayFly = true;
  bot.entity = { flying: false };
  const packets = [];
  bot._client = { write(name, packet) { packets.push({ name, packet }); } };
  const updates = [];
  const controller = createFlightRequestController(bot, {
    onUpdate: update => updates.push(update)
  });

  const enable = controller.request(true, 100);
  assert.equal(enable.ok, true);
  assert.equal(enable.ready, true, 'the authorized local toggle can immediately drive physics');
  assert.equal(enable.pending, true, 'the server may still send an authoritative abilities update');
  assert.equal(bot.entity.flying, true);
  assert.equal(bot.abilities.flying, false, 'the server-reported state stays unchanged without an echo');
  assert.deepEqual(packets, [{ name: 'abilities', packet: { flags: 0x02 } }]);

  const repeated = controller.request(true, 200);
  assert.equal(repeated.ready, true);
  assert.equal(repeated.sent, false);
  assert.equal(packets.length, 1, 'the client does not repeatedly resend an unacknowledged but applied toggle');

  const afterTimeout = controller.request(true, 2100);
  assert.equal(afterTimeout.ready, true);
  assert.equal(afterTimeout.pending, null);
  assert.equal(afterTimeout.sent, false);
  assert.equal(packets.length, 1);
  assert.ok(updates.some(update => update.type === 'request_applied_without_server_echo'));
  controller.cleanup();
});

test('an authoritative negative abilities update overrides local flight and blocks retries until permission changes', () => {
  const bot = makeBot(false);
  bot.game = { gameMode: 'creative' };
  bot.abilities.mayFly = true;
  bot.entity = { flying: false };
  const packets = [];
  bot._client = { write(name, packet) { packets.push({ name, packet }); } };
  const controller = createFlightRequestController(bot);

  const startedAt = Date.now();
  const enable = controller.request(true, startedAt);
  assert.equal(enable.ready, true);
  assert.equal(bot.entity.flying, true);
  assert.equal(packets.length, 1);

  bot.abilities.flying = false;
  bot.entity.flying = false;
  bot.emit('abilities', bot.abilities);
  assert.equal(controller.lastResponse.accepted, false);
  assert.equal(bot.entity.flying, false, 'server-reported abilities win over the local toggle');

  const rejectedAt = controller.lastResponse.receivedAt;
  const denied = controller.request(true, rejectedAt + DEFAULT_FLIGHT_ACK_TIMEOUT_MS);
  assert.equal(denied.ready, false);
  assert.equal(denied.sent, false);
  assert.equal(denied.reason, 'server_rejected_request');
  assert.equal(packets.length, 1, 'do not resend a toggle the server has explicitly overridden');

  bot.abilities.mayFly = false;
  bot.emit('abilities', bot.abilities);
  bot.abilities.mayFly = true;
  bot.emit('abilities', bot.abilities);
  const afterPermissionChange = controller.request(true, rejectedAt + DEFAULT_FLIGHT_ACK_TIMEOUT_MS + 1);
  assert.equal(afterPermissionChange.ready, true);
  assert.equal(afterPermissionChange.sent, true);
  assert.equal(bot.entity.flying, true);
  assert.equal(packets.length, 2);
  controller.cleanup();
});

test('a request with no local state change retries only after the timeout when no response arrives', () => {
  const bot = makeBot(false);
  const sent = [];
  const controller = createFlightRequestController(bot, {
    request: desired => { sent.push(desired); return { ok: true }; },
    ackTimeoutMs: 100
  });

  const now = Date.now();
  assert.equal(controller.request(true, now).sent, true);
  assert.equal(controller.request(true, now + 99).sent, false);
  assert.equal(controller.request(true, now + 100).sent, true);
  assert.deepEqual(sent, [true, true]);

  controller.cleanup();
});

test('a request that already matches authority is immediately ready without a packet', () => {
  const bot = makeBot(true);
  const sent = [];
  const controller = createFlightRequestController(bot, {
    request: desired => { sent.push(desired); return { ok: true }; }
  });

  assert.deepEqual(controller.request(true, 50), {
    ok: true, ready: true, pending: null, flying: true, sent: false
  });
  assert.equal(sent.length, 0);
  controller.cleanup();
});

test('an opposite request supersedes pending flight without waiting on a redundant acknowledgement', () => {
  const bot = makeBot(false);
  const sent = [];
  const controller = createFlightRequestController(bot, {
    request: (desired, options) => {
      sent.push({ desired, options });
      return { ok: true };
    }
  });

  assert.equal(controller.request(true, 100).pending, true);
  const cancel = controller.request(false, 101);
  assert.equal(cancel.ready, true);
  assert.equal(cancel.sent, true);
  assert.equal(cancel.pending, null);
  assert.deepEqual(sent.map(entry => entry.desired), [true, false]);
  assert.equal(sent[1].options.force, true);

  controller.cleanup();
});

test('controller reports unavailable request failures and supports cleanup', () => {
  const bot = makeBot(false);
  const controller = createFlightRequestController(bot, {
    request: () => ({ ok: false, reason: 'creative_flight_not_allowed' })
  });
  const result = controller.request(true, 1);
  assert.equal(result.ok, false);
  assert.equal(result.ready, false);
  assert.equal(result.reason, 'creative_flight_not_allowed');
  assert.equal(controller.pending, null);
  assert.equal(controller.cleanup(), true);
  assert.equal(controller.cleanup(), false);
  assert.equal(controller.request(true, 2).reason, 'controller_closed');
});

test('controller defaults to a bounded acknowledgement timeout', () => {
  assert.equal(DEFAULT_FLIGHT_ACK_TIMEOUT_MS, 2000);
  const bot = makeBot(false);
  const controller = createFlightRequestController(bot, { request: () => ({ ok: true }) });
  assert.equal(controller.request(true, 5).retryAt, 2005);
  controller.cleanup();
});
