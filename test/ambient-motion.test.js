'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAmbientMotion } = require('../src/behavior/ambient-motion');

function fakeBot() {
  const controls = new Map();
  const looks = [];
  return {
    _client: { state: 'play' },
    entity: { position: { x: 0, y: 64, z: 0 }, yaw: 0, pitch: 0, onGround: true },
    isAlive: true,
    vehicle: null,
    setControlState(name, value) { controls.set(name, value); },
    look(yaw, pitch) { looks.push({ yaw, pitch }); },
    controls,
    looks
  };
}

test('ambient motion schedules a randomized interval and closes cleanly', () => {
  const bot = fakeBot();
  const states = [];
  const motion = createAmbientMotion(bot, {
    enabled: false,
    random: () => 0.5,
    onState: state => states.push(state)
  });

  assert.equal(motion.status().enabled, false);
  assert.equal(motion.status().minIntervalMs, 20000);
  assert.equal(motion.status().maxIntervalMs, 40000);
  assert.equal(motion.status().nextIntervalMs, null);

  assert.equal(motion.setEnabled(true), true);
  assert.equal(motion.status().enabled, true);
  assert.equal(motion.status().nextIntervalMs, 30000);

  motion.stop('test_stop');
  assert.equal(bot.controls.get('forward'), false);
  assert.equal(bot.controls.get('back'), false);
  assert.equal(bot.controls.get('left'), false);
  assert.equal(bot.controls.get('right'), false);

  assert.equal(motion.close(), true);
  assert.equal(motion.close(), false);
  assert.equal(motion.status().enabled, false);
  assert.equal(motion.status().nextIntervalMs, null);
  assert.ok(states.some(state => state.state === 'idle'));
});

test('ambient motion clamps timing and look options', () => {
  assert.throws(() => createAmbientMotion({}), /Mineflayer bot/);

  const motion = createAmbientMotion(fakeBot(), {
    enabled: false,
    minIntervalMs: 1,
    maxIntervalMs: 1,
    minStepMs: 1,
    maxStepMs: 1,
    maxLookYaw: 9,
    maxLookPitch: 9
  });

  const status = motion.status();
  assert.equal(status.minIntervalMs, 5000);
  assert.equal(status.maxIntervalMs, 5000);
  assert.equal(status.minStepMs, 100);
  assert.equal(status.maxStepMs, 100);
  motion.close();
});

test('ambient motion never schedules a fixed 360-degree spin', () => {
  const bot = fakeBot();
  const motion = createAmbientMotion(bot, { enabled: false });
  assert.equal('spinDurationMs' in motion.status(), false);
  assert.deepEqual(bot.looks, []);
  motion.close();
});
