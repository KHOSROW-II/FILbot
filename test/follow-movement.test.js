'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isCreativeGameMode,
  getSharedFlags,
  isEntitySprinting,
  isCreativeFlightTarget,
  canBotUseCreativeFlight,
  getFollowStep,
  canOccupyFollowStep
} = require('../src/behavior/follow-movement');

test('Creative game mode accepts protocol number and readable name', () => {
  assert.equal(isCreativeGameMode(1), true);
  assert.equal(isCreativeGameMode('creative'), true);
  assert.equal(isCreativeGameMode(0), false);
  assert.equal(isCreativeGameMode('survival'), false);
});

test('sprinting is read from the shared entity flags bit', () => {
  assert.equal(getSharedFlags({ metadata: [0x08] }), 0x08);
  assert.equal(isEntitySprinting({ metadata: [0x08] }), true);
  assert.equal(isEntitySprinting({ metadata: [0x88] }), true);
  assert.equal(isEntitySprinting({ metadata: [0x80] }), false);
  assert.equal(isEntitySprinting({ metadata: [0] }), false);
  assert.equal(isEntitySprinting({ metadata: [{ value: 0x08 }] }), true);
  assert.equal(isEntitySprinting({ sprinting: true, metadata: [0] }), true);
  assert.equal(isEntitySprinting({ sprinting: false, metadata: [0x08] }), false);
});

test('Creative flight detection requires Creative mode and no solid support block', () => {
  class TestVec3 {
    constructor(x, y, z) { this.x = x; this.y = y; this.z = z; }
    offset(dx, dy, dz) { return new TestVec3(this.x + dx, this.y + dy, this.z + dz); }
  }
  const entity = { position: new TestVec3(4, 65, 7) };
  const botOverAir = {
    blockAt: position => {
      assert.ok(position instanceof TestVec3);
      return { name: 'air', boundingBox: 'empty' };
    }
  };
  const botOverStone = { blockAt: () => ({ name: 'stone', boundingBox: 'block' }) };
  const botOverWater = { blockAt: () => ({ name: 'water', boundingBox: 'empty' }) };

  assert.equal(isCreativeFlightTarget(botOverAir, { gamemode: 1 }, entity), true);
  assert.equal(isCreativeFlightTarget(botOverAir, { gamemode: 'creative' }, entity), true);
  assert.equal(isCreativeFlightTarget(botOverStone, { gamemode: 1 }, entity), false);
  assert.equal(isCreativeFlightTarget(botOverWater, { gamemode: 1 }, entity), false);
  assert.equal(isCreativeFlightTarget(botOverAir, { gamemode: 0 }, entity), false);
  assert.equal(isCreativeFlightTarget({ blockAt: () => null }, { gamemode: 1 }, entity), false);
});

test('bot flight requires Creative mode or the explicit mayFly ability', () => {
  assert.equal(canBotUseCreativeFlight({ game: { gameMode: 1 } }), true);
  assert.equal(canBotUseCreativeFlight({ game: { gameMode: 'creative' } }), true);
  assert.equal(canBotUseCreativeFlight({ abilities: { mayFly: true } }), true);
  assert.equal(canBotUseCreativeFlight({ game: { gameMode: 0 }, abilities: { mayFly: false } }), false);
});

test('3D follow steps stop at the follow distance and respect the speed cap', () => {
  const current = { x: 0, y: 64, z: 0 };
  const distantTarget = { x: 10, y: 70, z: 0 };

  const step = getFollowStep(current, distantTarget, 0.5, 2.5);
  assert.ok(step);
  const moved = Math.hypot(step.x - current.x, step.y - current.y, step.z - current.z);
  assert.ok(moved <= 0.5 + 1e-9);
  assert.ok(Math.hypot(distantTarget.x - step.x, distantTarget.y - step.y, distantTarget.z - step.z) > 2.5);

  const nearbyTarget = { x: 2.8, y: 64, z: 0 };
  const finalStep = getFollowStep(current, nearbyTarget, 0.5, 2.5);
  assert.ok(finalStep);
  assert.ok(Math.abs(Math.hypot(nearbyTarget.x - finalStep.x, nearbyTarget.y - finalStep.y, nearbyTarget.z - finalStep.z) - 2.5) < 1e-9);

  assert.equal(getFollowStep(current, { x: 2, y: 64, z: 0 }, 0.5, 2.5), null);
  assert.equal(getFollowStep(current, distantTarget, 0, 2.5), null);
});

test('flight follow steps refuse unloaded and solid collision cells', () => {
  class TestVec3 {
    constructor(x, y, z) { this.x = x; this.y = y; this.z = z; }
    offset(dx, dy, dz) { return new TestVec3(this.x + dx, this.y + dy, this.z + dz); }
  }
  const position = { x: 2, y: 70, z: 3 };
  const makeBot = blockAt => ({
    entity: { position: new TestVec3(1, 69, 3) },
    blockAt(point) {
      assert.ok(point instanceof TestVec3);
      return blockAt(point);
    }
  });
  assert.equal(canOccupyFollowStep(makeBot(() => ({ boundingBox: 'empty' })), position), true);
  assert.equal(canOccupyFollowStep(makeBot(() => ({ boundingBox: 'block' })), position), false);
  assert.equal(canOccupyFollowStep(makeBot(() => null), position), false);
});
