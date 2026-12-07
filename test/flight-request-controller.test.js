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

test('a rejected or missing ability acknowledgement retries only after the timeout', () => {
  const bot = makeBot(false);
  const sent = [];
  const controller = createFlightRequestController(bot, {
    request: desired => { sent.push(desired); return { ok: true }; },
    ackTimeoutMs: 100
  });

  const now = Date.now();
  assert.equal(controller.request(true, now).sent, true);
  bot.abilities.flying = false;
  bot.emit('abilities', bot.abilities);
  assert.equal(controller.pending, null);
  assert.equal(controller.lastResponse.accepted, false);
  assert.equal(controller.retryAt, controller.lastResponse.receivedAt + 100);
  assert.equal(controller.request(true, controller.retryAt - 1).sent, false);
  assert.equal(controller.request(true, controller.retryAt).sent, true);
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
