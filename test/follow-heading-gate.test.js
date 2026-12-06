'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  DEFAULT_MAX_HEADING_ERROR_DEGREES,
  DEFAULT_RELEASE_HEADING_ERROR_DEGREES,
  shortestAngleDelta,
  isHeadingAligned,
  installFollowHeadingGate
} = require('../src/behavior/follow-heading-gate');

class FakeBot extends EventEmitter {
  constructor() {
    super();
    this.entity = { yaw: 0 };
    this.pathfinder = { goal: { x: 1, y: 64, z: 1 } };
    this.controls = { forward: true, sprint: true };
  }
  getControlState(name) { return Boolean(this.controls[name]); }
  setControlState(name, value) { this.controls[name] = Boolean(value); }
}

test('heading comparison uses the shortest direction and the widened anti-stutter tolerance', () => {
  assert.equal(DEFAULT_MAX_HEADING_ERROR_DEGREES, 55);
  assert.equal(DEFAULT_RELEASE_HEADING_ERROR_DEGREES, 35);
  assert.ok(Math.abs(shortestAngleDelta(Math.PI - 0.02, -Math.PI + 0.02) - 0.04) < 1e-10);
  assert.equal(isHeadingAligned(Math.PI - 0.02, -Math.PI + 0.02, 5), true);
  assert.equal(isHeadingAligned(0, Math.PI / 4, DEFAULT_MAX_HEADING_ERROR_DEGREES), true);
  assert.equal(isHeadingAligned(0, Math.PI / 2, DEFAULT_MAX_HEADING_ERROR_DEGREES), false);
});

test('follow heading gate stops forward and sprint until the view aligns with the path', () => {
  const bot = new FakeBot();
  const events = [];
  let enabled = true;
  let flight = false;
  const gate = installFollowHeadingGate(bot, {
    isEnabled: () => enabled,
    isFlightMode: () => flight,
    onGate: event => events.push(event)
  });

  gate.setDesiredYaw(Math.PI / 2);
  bot.emit('physicsTick');
  assert.equal(bot.getControlState('forward'), false);
  assert.equal(bot.getControlState('sprint'), false);
  assert.equal(events.at(-1).gated, true);

  // Pathfinder reasserts forward on the next tick; the gate permits it only
  // once the normal look/physics rotation is within tolerance.
  bot.setControlState('forward', true);
  bot.setControlState('sprint', true);
  bot.entity.yaw = Math.PI / 2 - 0.1;
  gate.setDesiredYaw(Math.PI / 2);
  bot.emit('physicsTick');
  assert.equal(bot.getControlState('forward'), true);
  assert.equal(events.at(-1).gated, false);

  gate.cleanup();
});

test('heading gate hysteresis prevents repeated release near the turn threshold', () => {
  const bot = new FakeBot();
  const events = [];
  const gate = installFollowHeadingGate(bot, { onGate: event => events.push(event) });

  gate.setDesiredYaw(Math.PI / 2);
  bot.emit('physicsTick');
  assert.equal(events.at(-1).gated, true);
  assert.equal(bot.getControlState('forward'), false);

  // 50 degrees is inside the old 55-degree release band, but remains gated.
  bot.entity.yaw = 40 * Math.PI / 180;
  bot.setControlState('forward', true);
  gate.setDesiredYaw(Math.PI / 2);
  bot.emit('physicsTick');
  assert.equal(bot.getControlState('forward'), false);
  assert.equal(events.at(-1).gated, true);
  assert.equal(events.at(-1).releaseErrorDegrees, 35);

  // Forward is released only after the body is within the narrower 35-degree band.
  bot.entity.yaw = 56 * Math.PI / 180;
  bot.setControlState('forward', true);
  gate.setDesiredYaw(Math.PI / 2);
  bot.emit('physicsTick');
  assert.equal(bot.getControlState('forward'), true);
  assert.equal(events.at(-1).gated, false);
  gate.cleanup();
});

test('heading gate does not interfere with flight, inactive follow, or missing path goals', () => {
  const bot = new FakeBot();
  let flight = true;
  const gate = installFollowHeadingGate(bot, { isFlightMode: () => flight });
  gate.setDesiredYaw(Math.PI / 2);
  bot.emit('physicsTick');
  assert.equal(bot.getControlState('forward'), true);

  flight = false;
  bot.pathfinder.goal = null;
  bot.emit('physicsTick');
  assert.equal(bot.getControlState('forward'), true);

  gate.cleanup();
});

test('stale look requests cannot leave movement permanently blocked', () => {
  const bot = new FakeBot();
  const gate = installFollowHeadingGate(bot, { lookFreshnessMs: 50 });
  gate.setDesiredYaw(Math.PI / 2, Date.now() - 1000);
  bot.emit('physicsTick');
  assert.equal(bot.getControlState('forward'), true);
  gate.cleanup();
});
