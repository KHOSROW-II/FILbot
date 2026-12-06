'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  pathfinder: pathfinderPlugin,
  Movements: PathfinderMovements,
  goals: { GoalFollow }
} = require('mineflayer-pathfinder');
const {
  createDynamicFollowGoal,
  shouldAllowFollowSprint,
  configureSafeFollowMovements,
  DEFAULT_DYNAMIC_REPLAN_DISTANCE,
  PATHFINDER_TICK_TIMEOUT_MS
} = require('../src/behavior/pathfinding-follow');
const { buildMineflayerOptions } = require('../src/terminal/mineflayer-options');

test('installed Mineflayer pathfinder exposes dynamic entity-follow APIs', () => {
  assert.equal(typeof pathfinderPlugin, 'function');
  assert.equal(typeof PathfinderMovements, 'function');
  assert.equal(typeof GoalFollow, 'function');

  const entity = { position: { x: 3.8, y: 64.2, z: -7.1 } };
  const goal = createDynamicFollowGoal(GoalFollow, entity, 2.5);
  assert.equal(goal.entity, entity);
  assert.equal(goal.x, 3);
  assert.equal(goal.y, 64);
  assert.equal(goal.z, -8);
  assert.equal(goal.rangeSq, 6.25);
  assert.equal(DEFAULT_DYNAMIC_REPLAN_DISTANCE, 4.5);
});

test('dynamic follow tracks the entity without restarting A* for every small step', () => {
  class FakeGoalFollow {
    constructor(entity, range) {
      this.entity = entity;
      this.x = Math.floor(entity.position.x);
      this.y = Math.floor(entity.position.y);
      this.z = Math.floor(entity.position.z);
      this.rangeSq = range * range;
    }
  }

  const entity = { position: { x: 10.2, y: 64, z: 10.2 } };
  const goal = createDynamicFollowGoal(FakeGoalFollow, entity, 2.5, 4.5);

  entity.position = { x: 13.2, y: 64, z: 10.2 };
  assert.equal(goal.hasChanged(), false);
  assert.deepEqual({ x: goal.x, y: goal.y, z: goal.z }, { x: 10, y: 64, z: 10 });

  entity.position = { x: 15.1, y: 64, z: 10.2 };
  assert.equal(goal.hasChanged(), true);
  assert.deepEqual({ x: goal.x, y: goal.y, z: goal.z }, { x: 15, y: 64, z: 10 });

  entity.position = { x: 16.4, y: 64, z: 10.2 };
  assert.equal(goal.hasChanged(), false);
  entity.position = { x: 16.4, y: 64, z: 15.2 };
  assert.equal(goal.hasChanged(), true);
  assert.deepEqual({ x: goal.x, y: goal.y, z: goal.z }, { x: 16, y: 64, z: 15 });
});

test('dynamic follow goal rejects invalid entities, coordinates, and ranges', () => {
  class FakeGoalFollow {}
  assert.throws(() => createDynamicFollowGoal(FakeGoalFollow, null), /entity/);
  assert.throws(() => createDynamicFollowGoal(FakeGoalFollow, { position: { x: 0, y: 0, z: Infinity } }), /finite/);
  assert.throws(() => createDynamicFollowGoal(null, { position: { x: 0, y: 0, z: 0 } }), /constructor/);
  assert.throws(() => createDynamicFollowGoal(FakeGoalFollow, { position: { x: 0, y: 0, z: 0 } }, -1), /range/);
  assert.throws(() => createDynamicFollowGoal(FakeGoalFollow, { position: { x: 0, y: 0, z: 0 } }, 2.5, 2), /replan distance/);
});

test('ground sprint is distance-driven with hysteresis, not copied from the target', () => {
  assert.equal(shouldAllowFollowSprint(8), true);
  assert.equal(shouldAllowFollowSprint(6), false);
  assert.equal(shouldAllowFollowSprint(5.5, true), false);
  assert.equal(shouldAllowFollowSprint(7, true), true);
  assert.equal(shouldAllowFollowSprint(7, false), false);
  assert.equal(shouldAllowFollowSprint(Infinity, true), false);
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

test('movement configuration rejects malformed input', () => {
  assert.throws(() => configureSafeFollowMovements(null), /Movements/);
});
