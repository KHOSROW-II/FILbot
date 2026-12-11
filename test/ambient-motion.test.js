'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULTS,
  horizontalDistance,
  yawToward,
  createAmbientMotion
} = require('../src/behavior/ambient-motion');

function fakeBot() {
  const controls = new Map();
  const looks = [];
  const bot = {
    _client: { state: 'play' },
    entity: { position: { x: 0, y: 64, z: 0 }, yaw: 0, pitch: 0, onGround: true },
    isAlive: true,
    vehicle: null,
    setControlState(name, value) { controls.set(name, value); },
    look(yaw, pitch, force) {
      looks.push({ yaw, pitch, force });
      bot.entity.yaw = yaw;
      bot.entity.pitch = pitch;
      return Promise.resolve();
    },
    controls,
    looks
  };
  return bot;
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
  assert.equal(motion.status().maxRadiusBlocks, 5);
  assert.equal(motion.status().nextIntervalMs, null);

  assert.equal(motion.setEnabled(true), true);
  assert.equal(motion.status().enabled, true);
  assert.equal(motion.status().anchorPosition.x, 0);
  assert.equal(motion.status().nextIntervalMs, 30000);

  motion.stop('test_stop');
  assert.equal(bot.controls.get('forward'), false);
  assert.equal(bot.controls.get('back'), false);
  assert.equal(bot.controls.get('left'), false);
  assert.equal(bot.controls.get('right'), false);
  assert.equal(bot.controls.get('sprint'), false);

  assert.equal(motion.close(), true);
  assert.equal(motion.close(), false);
  assert.equal(motion.status().enabled, false);
  assert.equal(motion.status().nextIntervalMs, null);
  assert.ok(states.some(state => state.state === 'idle'));
});

test('ambient motion clamps timing, radius, and look options', () => {
  assert.throws(() => createAmbientMotion({}), /Mineflayer bot/);

  const motion = createAmbientMotion(fakeBot(), {
    enabled: false,
    minIntervalMs: 1,
    maxIntervalMs: 1,
    minStepMs: 1,
    maxStepMs: 1,
    maxRadiusBlocks: 99,
    maxLookYaw: 9,
    maxLookPitch: 9
  });

  const status = motion.status();
  assert.equal(status.minIntervalMs, 5000);
  assert.equal(status.maxIntervalMs, 5000);
  assert.equal(status.minStepMs, 100);
  assert.equal(status.maxStepMs, 100);
  assert.equal(status.maxRadiusBlocks, 16);
  motion.close();
});

test('ambient yaw targets use east as zero and turn counter-clockwise', () => {
  assert.equal(yawToward({ x: 0, z: 0 }, { x: 1, z: 0 }), 0);
  assert.equal(yawToward({ x: 0, z: 0 }, { x: 0, z: -1 }), Math.PI / 2);
  assert.equal(yawToward({ x: 0, z: 0 }, { x: 0, z: 1 }), -Math.PI / 2);
  assert.equal(yawToward({ x: 1, z: 1 }, { x: 1, z: 1 }), null);
  assert.equal(horizontalDistance({ x: 0, z: 0 }, { x: 3, z: 4 }), 5);
});

test('each ambient cycle turns the head visibly and walks without leaving the five-block roam radius', async () => {
  const bot = fakeBot();
  let fakeNow = 0;
  let maxDistance = 0;
  const anchor = { x: 0, z: 0 };
  const motion = createAmbientMotion(bot, {
    enabled: false,
    random: () => 0.99,
    minStepMs: 1600,
    maxStepMs: 1600,
    maxRadiusBlocks: 5,
    lookDurationMs: 900,
    tickMs: 50,
    now: () => fakeNow,
    sleep: async ms => {
      fakeNow += ms;
      if (bot.controls.get('forward')) {
        const speed = 4.3;
        const yaw = bot.entity.yaw;
        bot.entity.position.x += Math.cos(yaw) * speed * ms / 1000;
        bot.entity.position.z -= Math.sin(yaw) * speed * ms / 1000;
        maxDistance = Math.max(maxDistance, horizontalDistance(bot.entity.position, anchor));
      }
    }
  });

  motion.setEnabled(true);
  await motion.runOnce();

  assert.ok(bot.looks.length >= 30, 'the head should be turned through multiple visible increments');
  assert.ok(bot.looks.every(look => look.force === true), 'look updates should be sent immediately');
  assert.ok(Math.max(...bot.looks.map(look => Math.abs(look.yaw))) > 0.9,
    'yaw change should be large enough to see');
  assert.ok(Math.max(...bot.looks.map(look => Math.abs(look.pitch))) > 0.2,
    'pitch change should be large enough to see');
  assert.ok(maxDistance > 1, 'the bot should actually walk rather than only animate its head');
  assert.ok(maxDistance <= 5, 'the simulated walk must remain inside the configured radius');
  assert.ok(motion.status().distanceFromAnchor <= 5);
  assert.equal(bot.controls.get('forward'), false);
  assert.equal(bot.controls.get('sprint'), false);

  motion.close();
});

test('re-enabling ambient motion establishes a new local roam center', () => {
  const bot = fakeBot();
  const motion = createAmbientMotion(bot, { enabled: false });

  bot.entity.position.x = 14;
  bot.entity.position.z = -9;
  motion.setEnabled(true);

  assert.deepEqual(motion.status().anchorPosition, { x: 14, y: 64, z: -9 });
  motion.close();
});

test('an external teleport rebases the roam center instead of stranding ambient movement', async () => {
  const bot = fakeBot();
  let fakeNow = 0;
  const motion = createAmbientMotion(bot, {
    enabled: false,
    random: () => 0.5,
    minStepMs: 100,
    maxStepMs: 100,
    now: () => fakeNow,
    sleep: async ms => { fakeNow += ms; }
  });
  motion.setEnabled(true);
  bot.entity.position.x = 20;
  await motion.runOnce();
  assert.equal(motion.status().anchorPosition.x, 20);
  assert.ok(motion.status().distanceFromAnchor <= 5);
  motion.close();
});

test('ambient motion reports the configured roam radius and distance in state updates', () => {
  const bot = fakeBot();
  const states = [];
  const motion = createAmbientMotion(bot, {
    enabled: false,
    maxRadiusBlocks: 4,
    onState: state => states.push(state)
  });
  motion.setEnabled(true);
  const latest = states[states.length - 1];
  assert.equal(latest.maxRadiusBlocks, 4);
  assert.equal(latest.distanceFromAnchor, 0);
  assert.deepEqual(latest.anchorPosition, { x: 0, y: 64, z: 0 });
  motion.close();
});

test('ambient motion never schedules a fixed 360-degree spin', () => {
  const bot = fakeBot();
  const motion = createAmbientMotion(bot, { enabled: false });
  assert.equal('spinDurationMs' in motion.status(), false);
  assert.deepEqual(bot.looks, []);
  motion.close();
});


test('ambient motion does not release directional controls after another controller takes over', async () => {
  const bot = fakeBot();
  let fakeNow = 0;
  let busy = false;
  const motion = createAmbientMotion(bot, {
    enabled: false,
    random: () => 0.5,
    minStepMs: 1600,
    maxStepMs: 1600,
    now: () => fakeNow,
    isBusy: () => busy,
    isInterrupted: () => busy,
    shouldYieldControls: () => busy,
    sleep: async ms => {
      fakeNow += ms;
      if (bot.controls.get('forward')) busy = true;
    }
  });

  motion.setEnabled(true);
  await motion.runOnce();

  assert.equal(busy, true);
  assert.equal(bot.controls.get('forward'), true,
    'the ambient task must not clear a control after ownership has transferred');
  motion.close();
  assert.equal(bot.controls.get('forward'), false);
});
