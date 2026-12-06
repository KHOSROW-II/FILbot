'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  pathfinder: pathfinderPlugin,
  Movements: PathfinderMovements,
  goals: { GoalNear }
} = require('mineflayer-pathfinder');
const {
  createFollowGoal,
  shouldRefreshFollowGoal,
  configureSafeFollowMovements,
  PATHFINDER_TICK_TIMEOUT_MS
} = require('../src/behavior/pathfinding-follow');
const { buildMineflayerOptions } = require('../src/terminal/mineflayer-options');

test('installed Mineflayer pathfinder exposes the APIs used by FILbot', () => {
  assert.equal(typeof pathfinderPlugin, 'function');
  assert.equal(typeof PathfinderMovements, 'function');
  assert.equal(typeof GoalNear, 'function');

  const goal = createFollowGoal(GoalNear, { x: 3.8, y: 64.2, z: -7.1 }, 2.5);
  assert.equal(goal.x, 3);
  assert.equal(goal.y, 64);
  assert.equal(goal.z, -8);
  assert.equal(goal.rangeSq, 6.25);
});

test('follow goals use floored target block coordinates and preserve the stop radius', () => {
  class FakeGoalNear {
    constructor(x, y, z, range) { Object.assign(this, { x, y, z, range }); }
  }

  const goal = createFollowGoal(FakeGoalNear, { x: -2.2, y: 64.9, z: 5.01 }, 2.5);
  assert.deepEqual(
    { x: goal.x, y: goal.y, z: goal.z, range: goal.range },
    { x: -3, y: 64, z: 5, range: 2.5 }
  );
});

test('follow goal refresh waits for target movement and the minimum interval', () => {
  const previous = { x: 10, y: 64, z: 10 };
  assert.equal(shouldRefreshFollowGoal(null, previous, 0, 1000), true);
  assert.equal(shouldRefreshFollowGoal(previous, { x: 11, y: 64, z: 10 }, 1000, 1200), false);
  assert.equal(shouldRefreshFollowGoal(previous, { x: 11, y: 64, z: 10 }, 1000, 1500), false);
  assert.equal(shouldRefreshFollowGoal(previous, { x: 12, y: 64, z: 10 }, 1000, 1500), true);
  assert.equal(shouldRefreshFollowGoal(previous, { x: 10, y: 66, z: 10 }, 1000, 1500), true);
});

test('safe movement configuration uses ordinary jumps but disables parkour, mining and building', () => {
  const movements = {
    canDig: true,
    canOpenDoors: true,
    allow1by1towers: true,
    allowParkour: false,
    allowFreeMotion: true,
    allowSprinting: false,
    scafoldingBlocks: [1, 2]
  };

  assert.equal(configureSafeFollowMovements(movements, true), movements);
  assert.equal(movements.canDig, false);
  assert.equal(movements.canOpenDoors, false);
  assert.equal(movements.allow1by1towers, false);
  assert.equal(movements.allowParkour, false);
  assert.equal(movements.allowFreeMotion, false);
  assert.equal(movements.allowSprinting, true);
  assert.deepEqual(movements.scafoldingBlocks, []);

  configureSafeFollowMovements(movements, false);
  assert.equal(movements.allowSprinting, false);
});

test('movement timing prevents multi-tick catch-up bursts and bounds A* work', () => {
  const options = buildMineflayerOptions({
    host: 'localhost',
    port: 25565,
    username: 'test',
    version: '1.20.4'
  });

  assert.equal(options.physicsEnabled, true);
  assert.equal(options.maxCatchupTicks, 1);
  assert.equal(PATHFINDER_TICK_TIMEOUT_MS, 10);
});

test('path helper rejects malformed coordinates and movement objects', () => {
  class FakeGoalNear {}
  assert.throws(() => createFollowGoal(FakeGoalNear, null), /finite/);
  assert.throws(() => createFollowGoal(FakeGoalNear, { x: 0, y: 0, z: Infinity }), /finite/);
  assert.throws(() => createFollowGoal(null, { x: 0, y: 0, z: 0 }), /constructor/);
  assert.throws(() => configureSafeFollowMovements(null), /Movements/);
});
