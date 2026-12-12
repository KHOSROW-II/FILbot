'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createChatSendQueue } = require('../src/behavior/chat-send-queue');
function fixture({ send = message => sent.push(message), maxQueued = 8, playerCooldownMs = 0 } = {}) {
  let time = 1000, nextId = 0;
  const timers = [], sent = [], failures = [], dropped = [], events = [];
  function setTimeoutImpl(fn, delay) {
    const timer = { id: ++nextId, fn, at: time + delay, cleared: false, unref() {} };
    timers.push(timer); return timer;
  }
  function clearTimeoutImpl(timer) { if (timer) timer.cleared = true; }
  function advance(ms) {
    time += ms;
    for (;;) {
      const due = timers.filter(timer => !timer.cleared && timer.at <= time).sort((a,b) => a.at-b.at || a.id-b.id)[0];
      if (!due) break;
      due.cleared = true; due.fn();
    }
  }
  const queue = createChatSendQueue({
    send, intervalMs: 3500, playerCooldownMs, maxQueued, now: () => time, setTimeoutImpl, clearTimeoutImpl,
    onEvent: (event, context) => events.push({ event, context }),
    onFailure: (item, error) => failures.push({ item, error }),
    onDrop: (item, reason) => dropped.push({ item, reason })
  });
  return { queue, sent, failures, dropped, events, advance, timers, get time() { return time; } };
}
test('sends the first chat immediately and preserves FIFO with at least 3.5 seconds between sends', () => {
  const h = fixture();
  assert.equal(h.queue.enqueue('first'), true); assert.equal(h.queue.enqueue('second'), true); assert.equal(h.queue.enqueue('third'), true);
  assert.deepEqual(h.sent, []);
  h.advance(0); assert.deepEqual(h.sent, ['first']); assert.equal(h.queue.status().queued, 2);
  h.advance(3499); assert.deepEqual(h.sent, ['first']);
  h.advance(1); assert.deepEqual(h.sent, ['first', 'second']);
  h.advance(3499); assert.deepEqual(h.sent, ['first', 'second']);
  h.advance(1); assert.deepEqual(h.sent, ['first', 'second', 'third']); assert.equal(h.queue.status().queued, 0);
});
test('a failed send does not bypass the 3.5-second interval or block later messages', () => {
  let calls = 0;
  const h = fixture({ send(message) {
    calls++; if (message === 'bad') throw Object.assign(new Error('send failed'), { code: 'CHAT_SEND_TEST_FAILED' });
    h.sent.push(message);
  } });
  h.queue.enqueue('bad'); h.queue.enqueue('good'); h.advance(0);
  assert.equal(h.failures.length, 1); assert.deepEqual(h.sent, []);
  h.advance(3499); assert.deepEqual(h.sent, []);
  h.advance(1); assert.deepEqual(h.sent, ['good']); assert.equal(calls, 2); assert.equal(h.queue.status().failed, 1);
});
test('queue capacity is bounded and close discards pending messages', () => {
  const h = fixture({ maxQueued: 2 });
  assert.equal(h.queue.enqueue('one'), true); assert.equal(h.queue.enqueue('two'), true);
  assert.equal(h.queue.enqueue('three'), false); assert.equal(h.queue.status().queued, 2);
  assert.equal(h.queue.close('reconnect'), 2); assert.equal(h.queue.status().closed, true); assert.equal(h.queue.status().queued, 0);
  assert.deepEqual(h.dropped.map(x => x.reason), ['reconnect', 'reconnect']);
  assert.equal(h.queue.enqueue('after-close'), false); h.advance(10000); assert.deepEqual(h.sent, []);
});
test('onSubmitted fires after the sender succeeds even when no server echo callback fires', () => {
  const submitted = [], confirmed = [];
  const h = fixture();
  h.queue.enqueue('reply', {
    onSubmitted: details => submitted.push(details),
    onConfirmed: details => confirmed.push(details)
  });
  assert.deepEqual(submitted, []);
  h.advance(0);
  assert.deepEqual(submitted, [{ id: 1, message: 'reply' }]);
  assert.deepEqual(confirmed, []);
});

test('onSubmitted does not fire when the sender throws', () => {
  const submitted = [];
  const h = fixture({ send() { throw new Error('protocol write failed'); } });
  h.queue.enqueue('reply', { onSubmitted: () => submitted.push(true) });
  h.advance(0);
  assert.deepEqual(submitted, []);
  assert.equal(h.failures.length, 1);
});

test('queued metadata is retained through the dispatch lifecycle', () => {
  const h = fixture(); const callback = () => {};
  assert.equal(h.queue.enqueue('reply', { onConfirmed: callback }), true);
  h.advance(0); assert.equal(h.events.at(-1).event, 'submitted'); assert.equal(h.queue.status().sent, 1);
});


test('per-player cooldown is checked at dispatch and blocked replies are dropped, not delayed', () => {
  const h = fixture({ playerCooldownMs: 10000 });
  h.queue.enqueue('alice-first', { cooldownKey: 'Alice' });
  h.queue.enqueue('alice-too-soon', { cooldownKey: 'alice' });
  h.queue.enqueue('bob-reply', { cooldownKey: 'Bob' });

  h.advance(0);
  assert.deepEqual(h.sent, ['alice-first']);

  // The Alice reply is dropped at its send slot. It does not consume a global
  // send slot, so Bob can still be dispatched immediately afterwards.
  h.advance(3500);
  assert.deepEqual(h.sent, ['alice-first', 'bob-reply']);
  assert.deepEqual(h.dropped.map(item => item.reason), ['player_cooldown']);
  assert.equal(h.queue.status().dropped, 1);

  h.advance(6500);
  h.queue.enqueue('alice-after-cooldown', { cooldownKey: 'ALICE' });
  h.advance(0);
  assert.deepEqual(h.sent, ['alice-first', 'bob-reply', 'alice-after-cooldown']);
});


test('a player already in cooldown is rejected at enqueue and never enters the FIFO', () => {
  const h = fixture({ playerCooldownMs: 10000 });
  h.queue.enqueue('first', { cooldownKey: 'Alice' });
  h.advance(0);
  assert.deepEqual(h.sent, ['first']);

  assert.equal(h.queue.enqueue('blocked', { cooldownKey: 'alice' }), false);
  assert.equal(h.queue.status().queued, 0);
  assert.equal(h.queue.status().dropped, 1);
  assert.deepEqual(h.dropped.map(item => item.reason), ['player_cooldown']);
});
