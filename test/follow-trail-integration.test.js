'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { createTrailWaypointProgress } = require('../src/behavior/follow-trail');

// Exercise the actual recovery loop with a fake pathfinder that cannot route to
// the first breadcrumb, including its normal noPath retries and logger events.
test('recovery loop changes the pathfinder goal after an unreachable breadcrumb stalls', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/scripts/connect.js'), 'utf8');
  const start = source.indexOf('function updateFollowTrailRecovery(now) {');
  const end = source.indexOf('\nfunction getCurrentBotPositionSnapshot()', start);
  assert.ok(start >= 0 && end > start);
  const calls = [];
  const records = [];
  class GoalNear { constructor(x, y, z, range) { Object.assign(this, { x, y, z, range }); } }
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 }, onGround: true },
    _client: { state: 'play' },
    pathfinder: { goal: null, setMovements() {}, setGoal(goal) { this.goal = goal; calls.push(goal); } }
  };
  const context = {
    bot, GoalNear, followMovements: {}, followUsername: 'target',
    followTargetLifecycle: { lostSince: 1 },
    followTrailTracker: { getRecoveryPosition: () => ({ x: 20, y: 64, z: 0, source: 'test', ageMs: 0, projectedDistance: 0 }) },
    followTrailProgress: createTrailWaypointProgress(),
    followTrailWaypoints: [{ x: 5, y: 64, z: 0 }, { x: 10, y: 64, z: 0 }],
    followTrailWaypointIndex: 0, followTrailGoalActive: false, followTrailLastGoal: null,
    followTrailLastGoalAt: 0, followLastPathStatus: null, followLastSprintState: null,
    DEFAULT_FOLLOW_TRAIL_MAX_AGE_MS: 60000, FOLLOW_TRAIL_WAYPOINT_REACHED_DISTANCE: 1.4,
    FOLLOW_TRAIL_WAYPOINT_GOAL_RADIUS: 1.25, FOLLOW_HOLD_DISTANCE: 3.25,
    followCorrectionTracker: { isActive: () => false },
    shouldAllowFollowSprint: () => false, configureSafeFollowMovements() {},
    movementLogger: { active: true, record: (name, detail) => records.push({ name, detail }) },
    sessionLogger: null, log() {}, releaseFollowMovementControls() {}, stopGroundFollowPath() {}, movement: null
  };
  vm.createContext(context);
  vm.runInContext(source.slice(start, end), context);
  context.updateFollowTrailRecovery(100);
  assert.equal(calls.at(-1).x, 5);
  // Retry noPath several times; the retry must not restart the progress clock.
  for (let now = 1000; now <= 9000; now += 1000) {
    context.followLastPathStatus = 'noPath';
    context.updateFollowTrailRecovery(now);
  }
  assert.equal(calls.at(-1).x, 10);
  assert.equal(context.followTrailWaypointIndex, 1);
  assert.equal(records.filter(record => record.name === 'follow_trail_waypoint_skipped').length, 1);
});
