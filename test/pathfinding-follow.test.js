'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  pathfinder: pathfinderPlugin,
  Movements: PathfinderMovements,
  goals: { GoalFollow, GoalNear }
} = require('mineflayer-pathfinder');
const {
  DEFAULT_FOLLOW_RANGE,
  createFollowGoal,
  setDynamicFollowGoal,
  shouldHoldFollowPosition,
  shouldAllowFollowSprint,
  shouldRepathAfterFollowStall,
  shouldRepathAfterServerCorrection,
  FOLLOW_STALL_WINDOW_MS,
  FOLLOW_STALL_MIN_DISTANCE_GAIN,
  FOLLOW_STALL_MAX_BOT_DISPLACEMENT,
  FOLLOW_STALL_REPATH_COOLDOWN_MS,
  configureSafeFollowMovements,
  FOLLOW_HOLD_DISTANCE,
  FOLLOW_RESUME_DISTANCE,
  FOLLOW_CORRECTION_REPATH_COOLDOWN_MS,
  FOLLOW_CORRECTION_REPATH_MIN_DISTANCE,
  PATHFINDER_TICK_TIMEOUT_MS
} = require('../src/behavior/pathfinding-follow');
const { buildMineflayerOptions } = require('../src/terminal/mineflayer-options');

function vector(x, y, z) {
  return {
    x, y, z,
    floored() {
      return { x: Math.floor(this.x), y: Math.floor(this.y), z: Math.floor(this.z) };
    }
  };
}

test('installed Mineflayer pathfinder exposes native entity-follow goal', () => {
  assert.equal(typeof pathfinderPlugin, 'function');
  assert.equal(typeof PathfinderMovements, 'function');
  assert.equal(typeof GoalFollow, 'function');
  assert.equal(typeof GoalNear, 'function');

  const entity = { position: { x: 3.8, y: 64.2, z: -7.1 } };
  const goal = createFollowGoal(GoalFollow, entity, 2.5);
  assert.equal(goal.entity, entity);
  assert.equal(goal.x, 3);
  assert.equal(goal.y, 64);
  assert.equal(goal.z, -8);
  assert.equal(goal.rangeSq, 6.25);
  assert.equal(typeof goal.hasChanged, 'function');
});

test('follow goals are registered as dynamic so entity movement triggers A* replanning', () => {
  const entity = { position: vector(4, 64, 8) };
  const goal = createFollowGoal(GoalFollow, entity, 2.5);
  const calls = [];
  const pathfinder = {
    setGoal(nextGoal, dynamic) {
      calls.push({ goal: nextGoal, dynamic });
    }
  };

  assert.equal(setDynamicFollowGoal(pathfinder, goal), goal);
  assert.deepEqual(calls, [{ goal, dynamic: true }]);
  assert.throws(() => setDynamicFollowGoal(null, goal), /setGoal/);
  assert.throws(() => setDynamicFollowGoal(pathfinder, {}), /GoalFollow/);
});

test('floored GoalFollow coordinates cannot report arrival outside exact follow hold distance', () => {
  assert.equal(DEFAULT_FOLLOW_RANGE, 1.5);

  // Reproduce the uploaded movement log: exact entity distance is 3.52 blocks,
  // but the floored pathfinder nodes are only sqrt(8) blocks apart. With a
  // 3.25-block GoalFollow radius, A* incorrectly considered this node reached.
  const botPosition = vector(-24633.97, 49, -4655.30);
  const target = { position: vector(-24631.17, 49, -4657.43) };
  const goal = createFollowGoal(GoalFollow, target);
  const exactDistance = Math.hypot(
    botPosition.x - target.position.x,
    botPosition.y - target.position.y,
    botPosition.z - target.position.z
  );

  assert.ok(exactDistance > FOLLOW_HOLD_DISTANCE);
  assert.equal(goal.isEnd(botPosition.floored()), false);
  assert.equal(goal.rangeSq, DEFAULT_FOLLOW_RANGE ** 2);
});

test('native GoalFollow tracks the live entity and updates its anchor when it moves', () => {
  const entity = { position: vector(10.2, 64, 10.2) };
  const goal = createFollowGoal(GoalFollow, entity, 2.5);

  entity.position = vector(11.2, 64, 10.2);
  assert.equal(goal.hasChanged(), false);
  assert.deepEqual({ x: goal.x, y: goal.y, z: goal.z }, { x: 10, y: 64, z: 10 });

  entity.position = vector(14.2, 64, 10.2);
  assert.equal(goal.hasChanged(), true);
  assert.deepEqual({ x: goal.x, y: goal.y, z: goal.z }, { x: 14, y: 64, z: 10 });
});

test('native follow goal rejects invalid entities, coordinates, and ranges', () => {
  class FakeGoalFollow {}
  assert.throws(() => createFollowGoal(FakeGoalFollow, null), /finite position/);
  assert.throws(() => createFollowGoal(FakeGoalFollow, { position: { x: 0, y: 0, z: Infinity } }), /finite position/);
  assert.throws(() => createFollowGoal(null, { position: { x: 0, y: 0, z: 0 } }), /constructor/);
  assert.throws(() => createFollowGoal(FakeGoalFollow, { position: { x: 0, y: 0, z: 0 } }, -1), /range/);
});

test('follow proximity stop uses a hysteresis band and holds inside it', () => {
  assert.equal(FOLLOW_HOLD_DISTANCE, 3.25);
  assert.equal(FOLLOW_RESUME_DISTANCE, 4.75);
  assert.equal(shouldHoldFollowPosition(3.25, false), true);
  assert.equal(shouldHoldFollowPosition(3.1, false), true);
  assert.equal(shouldHoldFollowPosition(3.5, false), false);
  assert.equal(shouldHoldFollowPosition(4.74, true), true);
  assert.equal(shouldHoldFollowPosition(4.75, true), false);
  assert.equal(shouldHoldFollowPosition(1.5, true), true);
  assert.equal(shouldHoldFollowPosition(Infinity, false), true);
});

test('ground sprint is distance-gated and never mirrors target sprint at close range', () => {
  assert.equal(shouldAllowFollowSprint(6), true);
  assert.equal(shouldAllowFollowSprint(5), false);
  assert.equal(shouldAllowFollowSprint(4.5, true), false);
  assert.equal(shouldAllowFollowSprint(5, true), true);
  assert.equal(shouldAllowFollowSprint(5, false), false);
  // A sprinting target does not override the close-range safety threshold.
  assert.equal(shouldAllowFollowSprint(3.5, false), false);
  assert.equal(shouldAllowFollowSprint(3.5, true), false);
  assert.equal(shouldAllowFollowSprint(Infinity, true), false);
});

test('follow stall recovery only repaths when target distance grows while bot barely moves', () => {
  assert.equal(FOLLOW_STALL_WINDOW_MS, 1200);
  assert.equal(FOLLOW_STALL_MIN_DISTANCE_GAIN, 1.5);
  assert.equal(FOLLOW_STALL_MAX_BOT_DISPLACEMENT, 0.75);
  assert.equal(FOLLOW_STALL_REPATH_COOLDOWN_MS, 2000);
  const base = {
    followActive: true,
    flightMode: false,
    targetVisible: true,
    proximityPaused: false,
    elapsedMs: 1300,
    distanceGain: 2.4,
    botDisplacement: 0.2,
    now: 5000,
    lastRepathAt: 2000
  };

  assert.equal(shouldRepathAfterFollowStall(base), true);
  assert.equal(shouldRepathAfterFollowStall({ ...base, distanceGain: 1.49 }), false);
  assert.equal(shouldRepathAfterFollowStall({ ...base, botDisplacement: 0.76 }), false);
  assert.equal(shouldRepathAfterFollowStall({ ...base, elapsedMs: 1199 }), false);
  assert.equal(shouldRepathAfterFollowStall({ ...base, proximityPaused: true }), false);
  assert.equal(shouldRepathAfterFollowStall({ ...base, flightMode: true }), false);
  assert.equal(shouldRepathAfterFollowStall({ ...base, now: 3999, lastRepathAt: 2000 }), false);
  assert.equal(shouldRepathAfterFollowStall({ ...base, distanceGain: NaN }), false);
});

test('safe movement configuration uses ordinary jumps but disables parkour, mining and building', () => {
  const movements = {
    canDig: true,
    canOpenDoors: true,
    allow1by1towers: true,
    allowParkour: false,
    allowFreeMotion: false,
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

test('only significant server position corrections invalidate a stale ground-follow route', () => {
  assert.equal(FOLLOW_CORRECTION_REPATH_COOLDOWN_MS, 1000);
  assert.equal(FOLLOW_CORRECTION_REPATH_MIN_DISTANCE, 0.75);
  const base = {
    followActive: true,
    flightMode: false,
    targetVisible: true,
    goalMatchesTarget: true,
    correctionDistance: 1.2,
    now: 2000,
    lastRepathAt: 1000
  };

  assert.equal(shouldRepathAfterServerCorrection(base), true);
  assert.equal(shouldRepathAfterServerCorrection({ ...base, correctionDistance: 0.74 }), false);
  assert.equal(shouldRepathAfterServerCorrection({ ...base, now: 1999, lastRepathAt: 1000 }), false);
  assert.equal(shouldRepathAfterServerCorrection({ ...base, flightMode: true }), false);
  assert.equal(shouldRepathAfterServerCorrection({ ...base, targetVisible: false }), false);
  assert.equal(shouldRepathAfterServerCorrection({ ...base, goalMatchesTarget: false }), false);
  assert.equal(shouldRepathAfterServerCorrection({ ...base, followActive: false }), false);
  assert.equal(shouldRepathAfterServerCorrection({ ...base, now: 600, lastRepathAt: 700 }), false);
  assert.equal(shouldRepathAfterServerCorrection({ ...base, correctionDistance: NaN }), false);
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
