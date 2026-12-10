'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAmbientMotion } = require('../src/behavior/ambient-motion');

function fakeBot() {
  const controls = new Map();
  return {
    _client: { state: 'play' },
    entity: { position: { x: 0, y: 64, z: 0 }, yaw: 0, pitch: 0 },
    isAlive: true,
    vehicle: null,
    setControlState(name, value) { controls.set(name, value); },
    look(yaw, pitch) { this.lastLook = { yaw, pitch }; },
    controls
  };
}

test('ambient motion is disabled until explicitly enabled and closes cleanly', () => {
  const bot = fakeBot();
  const states = [];
  const motion = createAmbientMotion(bot, { enabled: false, onState: state => states.push(state) });
  assert.equal(motion.status().enabled, false);
  assert.equal(motion.status().intervalMs, 20000);
  assert.equal(motion.status().distance, 5);
  assert.equal(motion.setEnabled(true), true);
  assert.equal(motion.status().enabled, true);
  motion.stop('test_stop');
  assert.equal(bot.controls.get('forward'), false);
  assert.equal(bot.controls.get('back'), false);
  assert.equal(motion.close(), true);
  assert.equal(motion.close(), false);
  assert.equal(motion.status().enabled, false);
  assert.ok(states.some(state => state.state === 'idle'));
});

test('ambient motion rejects invalid bot adapters and clamps options', () => {
  assert.throws(() => createAmbientMotion({}), /Mineflayer bot/);
  const motion = createAmbientMotion(fakeBot(), {
    enabled: false, intervalMs: 1, distance: 100, spinDurationMs: 1
  });
  assert.equal(motion.status().intervalMs, 5000);
  assert.equal(motion.status().distance, 16);
  assert.equal(motion.status().spinDurationMs, 2000);
  motion.close();
});
