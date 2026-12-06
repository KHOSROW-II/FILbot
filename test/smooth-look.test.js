'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PHYSICS_TICK_SECONDS,
  shortestAngleDelta,
  limitLookRotation,
  installFollowLookSmoothing
} = require('../src/behavior/smooth-look');

test('look rotation is clamped to Mineflayer physics yaw and pitch limits', () => {
  const step = limitLookRotation(0, 0.5, Math.PI, -0.5, 0.2, 0.1);
  assert.ok(Math.abs(step.yaw - 0.2) < 1e-12);
  assert.ok(Math.abs(step.pitch - 0.4) < 1e-12);
});

test('look rotation follows the shortest direction across the yaw wrap boundary', () => {
  const current = Math.PI - 0.04;
  const target = -Math.PI + 0.04;
  assert.ok(Math.abs(shortestAngleDelta(current, target) - 0.08) < 1e-12);

  const step = limitLookRotation(current, 0, target, 0, 0.05, 0.1);
  assert.ok(Math.abs(step.yaw - (current + 0.05)) < 1e-12);
});

test('look rotation does not exceed the allowed step even for a near-180 degree turn', () => {
  const step = limitLookRotation(-1.2, 0, 1.8, 0, 0.15, 0.1);
  assert.ok(Math.abs(shortestAngleDelta(-1.2, step.yaw)) <= 0.15 + 1e-12);
  assert.ok(Math.abs(step.pitch) <= 1e-12);
});

test('follow look wrapper uses physics tick limits and disables forced rotation while following', async () => {
  const calls = [];
  let active = true;
  const bot = {
    entity: { yaw: 0, pitch: 0 },
    physics: { yawSpeed: 4, pitchSpeed: 2 },
    look(yaw, pitch, force) {
      calls.push({ yaw, pitch, force });
      this.entity.yaw = yaw;
      this.entity.pitch = pitch;
      return Promise.resolve();
    }
  };

  const originalLook = bot.look;
  const lookEvents = [];
  const installed = installFollowLookSmoothing(bot, {
    isEnabled: () => active, onLook: details => lookEvents.push(details)
  });
  assert.equal(installed.enabled, true);

  await bot.look(Math.PI, -1, true);
  assert.ok(Math.abs(calls[0].yaw - (4 * PHYSICS_TICK_SECONDS)) < 1e-12);
  assert.ok(Math.abs(calls[0].pitch - (-2 * PHYSICS_TICK_SECONDS)) < 1e-12);
  assert.equal(calls[0].force, false);
  assert.equal(lookEvents[0].limited, true);
  assert.equal(lookEvents[0].forceRequested, true);
  assert.equal(lookEvents[0].forceApplied, false);
  assert.ok(Math.abs(lookEvents[0].actual.yaw - calls[0].yaw) < 1e-12);

  active = false;
  await bot.look(-1, 0.5, true);
  assert.deepEqual(calls[1], { yaw: -1, pitch: 0.5, force: true });

  assert.equal(installed.cleanup(), true);
  assert.equal(installed.cleanup(), false);
  assert.equal(bot.look, originalLook);
});

test('wrapper falls back to original look if physics limits are unavailable', async () => {
  const calls = [];
  const bot = {
    entity: { yaw: 0, pitch: 0 },
    physics: {},
    look(yaw, pitch, force) {
      calls.push({ yaw, pitch, force });
      return Promise.resolve();
    }
  };
  installFollowLookSmoothing(bot);
  await bot.look(2, 1, true);
  assert.deepEqual(calls, [{ yaw: 2, pitch: 1, force: true }]);
});
