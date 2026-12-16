'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createReconnectController } = require('../src/behavior/reconnect-controller');

function createFakeClock() {
  const tasks = [];
  return {
    setTimeout(fn, delay) {
      const task = { fn, delay, cancelled: false };
      tasks.push(task);
      return task;
    },
    clearTimeout(task) {
      if (task) task.cancelled = true;
    },
    runAll() {
      let guard = 0;
      while (tasks.length) {
        if (++guard > 100) throw new Error('Fake timer loop did not settle');
        const task = tasks.shift();
        if (!task.cancelled) task.fn();
      }
    },
    get delays() {
      return tasks.filter(task => !task.cancelled).map(task => task.delay);
    }
  };
}

class FakeBot extends EventEmitter {
  constructor({ ended = false, emitEndOnQuit = true, emitEndOnSocketClose = true } = {}) {
    super();
    this._client = {
      ended,
      end: () => {
        this._client.ended = true;
        if (emitEndOnSocketClose) this.emit('end', 'socketClosed');
      }
    };
    this.emitEndOnQuit = emitEndOnQuit;
  }

  quit(reason) {
    this._client.ended = true;
    if (this.emitEndOnQuit) this.emit('end', reason);
  }
}

function createHarness(bot) {
  const clock = createFakeClock();
  const events = [];
  let currentBot = bot;
  const controller = createReconnectController({
    getBot: () => currentBot,
    cleanup: reason => {
      events.push(['cleanup', reason]);
      currentBot = null;
    },
    connect: () => events.push(['connect']),
    log: (message, level) => events.push(['log', level, message]),
    setTimeoutFn: clock.setTimeout.bind(clock),
    clearTimeoutFn: clock.clearTimeout.bind(clock),
    delayMs: 25,
    disconnectTimeoutMs: 50,
    retryGraceMs: 5
  });
  return { clock, events, controller };
}

test('reconnect waits for the old bot to end, then starts a new connection', () => {
  const bot = new FakeBot();
  const { clock, events, controller } = createHarness(bot);

  assert.equal(controller.request(), true);
  assert.equal(bot._client.ended, true);
  assert.deepEqual(events.filter(event => event[0] === 'cleanup').length, 1);
  assert.equal(controller.pending, true);

  clock.runAll();
  assert.deepEqual(events.filter(event => event[0] === 'connect').length, 1);
  assert.equal(controller.pending, false);
});

test('a reconnect request uses its exact per-request delay override', () => {
  const bot = new FakeBot();
  const { clock, events, controller } = createHarness(bot);

  assert.equal(controller.request({ delayMs: 2000 }), true);
  assert.deepEqual(clock.delays, [2000]);
  clock.runAll();
  assert.equal(events.filter(event => event[0] === 'connect').length, 1);
  assert.equal(controller.pending, false);
});

test('reconnect delay overrides reject unsafe timer values', () => {
  const bot = new FakeBot();
  const { controller } = createHarness(bot);
  assert.throws(() => controller.request({ delayMs: -1 }), /between 0 and/);
  assert.throws(() => controller.request({ delayMs: 2147483648 }), /between 0 and/);
});

test('temporary cleanup failures are retried before a new connection starts', () => {
  const clock = createFakeClock();
  const events = [];
  let cleanupCalls = 0;
  const controller = createReconnectController({
    getBot: () => new FakeBot({ ended: true }),
    cleanup: () => {
      cleanupCalls += 1;
      if (cleanupCalls === 1) throw new Error('temporary cleanup failure');
    },
    connect: () => events.push('connect'),
    log: message => events.push(message),
    setTimeoutFn: clock.setTimeout.bind(clock),
    clearTimeoutFn: clock.clearTimeout.bind(clock),
    delayMs: 2000,
    retryGraceMs: 5
  });

  assert.equal(controller.request({ delayMs: 2000 }), true);
  assert.equal(cleanupCalls, 1);
  assert.equal(controller.pending, true);
  clock.runAll();
  assert.equal(cleanupCalls, 2);
  assert.equal(events.filter(event => event === 'connect').length, 1);
  assert.ok(events.some(event => typeof event === 'string' && event.includes('Cleanup will be retried')));
  assert.equal(controller.pending, false);
});

test('reconnect from an already disconnected state starts without waiting for another end event', () => {
  const bot = new FakeBot({ ended: true });
  const { clock, events, controller } = createHarness(bot);

  assert.equal(controller.request(), true);
  assert.equal(events.filter(event => event[0] === 'cleanup').length, 1);
  clock.runAll();
  assert.equal(events.filter(event => event[0] === 'connect').length, 1);
});

test('duplicate reconnect requests are rejected while a reconnect is pending', () => {
  const bot = new FakeBot({ emitEndOnQuit: false, emitEndOnSocketClose: false });
  const { clock, events, controller } = createHarness(bot);

  assert.equal(controller.request(), true);
  assert.equal(controller.request(), false);
  assert.equal(controller.pending, true);
  assert.equal(events.filter(event => event[0] === 'cleanup').length, 0);

  controller.cancel();
  clock.runAll();
  assert.equal(events.filter(event => event[0] === 'connect').length, 0);
  assert.equal(controller.pending, false);
});

test('reconnect forces a stalled socket closed after the disconnect timeout', () => {
  const bot = new FakeBot({ emitEndOnQuit: false, emitEndOnSocketClose: false });
  const { clock, events, controller } = createHarness(bot);

  assert.equal(controller.request(), true);
  clock.runAll();

  assert.equal(bot._client.ended, true);
  assert.equal(events.filter(event => event[0] === 'cleanup').length, 1);
  assert.equal(events.filter(event => event[0] === 'connect').length, 1);
});

test('forced socket-close fallback preserves the requested reconnect delay', () => {
  const bot = new FakeBot({ emitEndOnQuit: false, emitEndOnSocketClose: false });
  const { clock, events, controller } = createHarness(bot);

  assert.equal(controller.request({ delayMs: 9000 }), true);
  assert.deepEqual(clock.delays, [50]);
  clock.runAll();
  assert.ok(events.some(event => event[0] === 'log' && event[2].includes('9000 ms')));
  assert.equal(events.filter(event => event[0] === 'connect').length, 1);
});

test('cancel invalidates a scheduled reconnect before it starts', () => {
  const bot = new FakeBot();
  const { clock, events, controller } = createHarness(bot);

  assert.equal(controller.request(), true);
  controller.cancel();
  clock.runAll();

  assert.equal(events.filter(event => event[0] === 'connect').length, 0);
  assert.equal(controller.pending, false);
});

test('reconnect exposes safe lifecycle diagnostics without raw connection reasons', () => {
  const clock = createFakeClock(), events = [], bot = new FakeBot();
  const controller = createReconnectController({
    getBot: () => bot, cleanup: () => {}, connect: () => {},
    onDiagnostic: (event, context) => events.push({ event, context }),
    setTimeoutFn: clock.setTimeout.bind(clock), clearTimeoutFn: clock.clearTimeout.bind(clock), delayMs: 25
  });
  assert.equal(controller.request(), true); clock.runAll();
  assert.deepEqual(events.map(e => e.event), ['RECONNECT_REQUESTED', 'RECONNECT_SCHEDULED', 'RECONNECT_DISPATCHED']);
  assert.deepEqual(events[1].context, { delayMs: 25 });
  assert.doesNotMatch(JSON.stringify(events), /socketClosed|Manual reconnect/);
});
