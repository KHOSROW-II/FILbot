'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  FollowTrailTracker,
  createTrailWaypointProgress,
  DEFAULT_FOLLOW_TRAIL_MAX_DISTANCE,
  DEFAULT_FOLLOW_TRAIL_MAX_AGE_MS,
  DEFAULT_FOLLOW_TRAIL_MAX_PROJECTION_MS,
  DEFAULT_FOLLOW_TRAIL_MAX_SAMPLES
} = require('../src/behavior/follow-trail');

test('trail records finite target positions at a bounded sampling interval', () => {
  const trail = new FollowTrailTracker({ sampleIntervalMs: 100 });
  assert.equal(trail.record({ x: 0, y: 64, z: 0 }, 1000), true);
  assert.equal(trail.record({ x: 1, y: 64, z: 0 }, 1050), false);
  assert.equal(trail.record({ x: 2, y: 64, z: 0 }, 1100), true);
  assert.equal(trail.record({ x: Infinity, y: 64, z: 0 }, 1200), false);
});

test('lost-target recovery projects along the last horizontal direction', () => {
  const trail = new FollowTrailTracker({
    sampleIntervalMs: 100,
    lookaheadMs: 500,
    maxProjectionMs: 2000
  });
  trail.record({ x: 0, y: 64, z: 0 }, 1000);
  trail.record({ x: 1, y: 70, z: 0 }, 1100);
  const projected = trail.getRecoveryPosition(1100);
  assert.equal(projected.source, 'smoothed_recent_heading');
  assert.equal(projected.y, 70);
  assert.ok(projected.x > 1);
  assert.equal(projected.z, 0);
});

test('trail projection is capped by distance, speed and retention age', () => {
  const trail = new FollowTrailTracker({
    sampleIntervalMs: 100,
    maxSpeed: 12,
    maxDistance: 24,
    maxProjectionMs: 10000,
    lookaheadMs: 1000,
    maxAgeMs: 2000
  });
  trail.record({ x: 0, y: 50, z: 0 }, 1000);
  trail.record({ x: 100, y: 50, z: 0 }, 1100);
  const projected = trail.getRecoveryPosition(2100);
  assert.ok(projected.projectedDistance <= DEFAULT_FOLLOW_TRAIL_MAX_DISTANCE);
  assert.ok(projected.projectedDistance <= 24);
  assert.equal(trail.getRecoveryPosition(3101), null);
});

test('a single sample falls back to the last known position', () => {
  const trail = new FollowTrailTracker();
  trail.record({ x: 4, y: 65, z: -7 }, 1000);
  assert.deepEqual(trail.getRecoveryPosition(1200), {
    x: 4, y: 65, z: -7,
    ageMs: 200,
    projectedMs: 900,
    projectedDistance: 0,
    velocity: { x: 0, z: 0 },
    validVelocitySegments: 0,
    source: 'last_known_position'
  });
});

test('reset and malformed times are handled safely', () => {
  const trail = new FollowTrailTracker();
  trail.record({ x: 1, y: 2, z: 3 }, 1000);
  assert.equal(trail.getRecoveryPosition(NaN), null);
  trail.reset();
  assert.equal(trail.getRecoveryPosition(1100), null);
  assert.throws(() => new FollowTrailTracker({ maxSpeed: 0 }), /settings/);
});


test('default trail retention and projection cover the full one-minute recovery window', () => {
  const trail = new FollowTrailTracker();
  assert.equal(DEFAULT_FOLLOW_TRAIL_MAX_AGE_MS, 60000);
  assert.equal(DEFAULT_FOLLOW_TRAIL_MAX_PROJECTION_MS, 60000);
  assert.equal(DEFAULT_FOLLOW_TRAIL_MAX_DISTANCE, 480);
  assert.equal(DEFAULT_FOLLOW_TRAIL_MAX_SAMPLES, 601);

  for (let index = 0; index <= 10; index += 1) {
    trail.record({ x: index * 0.5, y: 64, z: 0 }, 1000 + index * 100);
  }
  const projected = trail.getRecoveryPosition(61000);
  assert.ok(projected);
  assert.ok(projected.ageMs < 60000);
  assert.ok(projected.projectedMs > 59000);
  assert.ok(projected.projectedDistance > 100);
  assert.equal(trail.getRecoveryPosition(62001), null);
});

test('recent velocity estimation ignores large position discontinuities', () => {
  const trail = new FollowTrailTracker({
    sampleIntervalMs: 100,
    lookaheadMs: 0,
    maxProjectionMs: 60000,
    maxSpeed: 8,
    estimationWindowMs: 1200
  });
  trail.record({ x: 0, y: 64, z: 0 }, 1000);
  trail.record({ x: 1, y: 64, z: 0 }, 1100);
  trail.record({ x: 2, y: 64, z: 0 }, 1200);
  trail.record({ x: 1000, y: 64, z: 0 }, 1300);
  trail.record({ x: 1001, y: 64, z: 0 }, 1400);

  const projected = trail.getRecoveryPosition(1500);
  assert.equal(projected.validVelocitySegments, 3);
  assert.ok(projected.velocity.x > 0);
  assert.equal(projected.velocity.z, 0);
  assert.ok(projected.projectedDistance <= 8);
});

test('trail keeps enough samples for a full minute at the normal sampling cadence', () => {
  const trail = new FollowTrailTracker();
  for (let index = 0; index <= 650; index += 1) {
    trail.record({ x: index / 10, y: 64, z: 0 }, 1000 + index * 100);
  }
  assert.equal(trail.samples.length, 601);
  assert.equal(trail.samples[0].at, 6000);
  assert.equal(trail.samples.at(-1).at, 66000);
});

test('recovery waypoints preserve the recorded route and its corners', () => {
  const trail = new FollowTrailTracker({ sampleIntervalMs: 100 });
  const route = [
    { x: 0, y: 64, z: 0 },
    { x: 1, y: 64, z: 0 },
    { x: 2, y: 64, z: 0 },
    { x: 2, y: 64, z: 1 },
    { x: 2, y: 64, z: 2 },
    { x: 2, y: 64, z: 3 }
  ];
  route.forEach((position, index) => trail.record(position, 1000 + index * 100));

  const waypoints = trail.getRecoveryWaypoints({ x: 0, y: 64, z: 0 }, { tolerance: 0.1 });
  assert.ok(waypoints.length >= 3);
  assert.deepEqual(
    waypoints.map(({ x, z }) => ({ x, z })),
    [{ x: 1, z: 0 }, { x: 2, z: 0 }, { x: 2, z: 3 }]
  );
});

test('recovery route starts at the nearest trail segment and never replays earlier samples', () => {
  const trail = new FollowTrailTracker({ sampleIntervalMs: 100 });
  [
    { x: 0, y: 64, z: 0 },
    { x: 1, y: 64, z: 0 },
    { x: 2, y: 64, z: 0 },
    { x: 3, y: 64, z: 0 },
    { x: 4, y: 64, z: 0 }
  ].forEach((position, index) => trail.record(position, 1000 + index * 100));

  const waypoints = trail.getRecoveryWaypoints({ x: 2.4, y: 64, z: 0 });
  assert.deepEqual(waypoints.map(point => point.x), [3, 4]);
});

test('recovery route handles one sample, empty history and invalid simplification tolerance', () => {
  const trail = new FollowTrailTracker();
  assert.deepEqual(trail.getRecoveryWaypoints(), []);
  trail.record({ x: 4, y: 65, z: -7 }, 1000);
  assert.deepEqual(trail.getRecoveryWaypoints({ x: 4, y: 65, z: -7 }), [
    { x: 4, y: 65, z: -7, at: 1000 }
  ]);
  assert.throws(() => trail.getRecoveryWaypoints(null, { tolerance: -1 }), /tolerance/);
});

test('recovery route prefers the most recent segment when a trail crosses itself', () => {
  const trail = new FollowTrailTracker({ sampleIntervalMs: 100 });
  [
    { x: 0, y: 64, z: 0 },
    { x: 1, y: 64, z: 0 },
    { x: 1, y: 64, z: 1 },
    { x: 0, y: 64, z: 0 },
    { x: -1, y: 64, z: 0 }
  ].forEach((position, index) => trail.record(position, 1000 + index * 100));

  const waypoints = trail.getRecoveryWaypoints({ x: 0, y: 64, z: 0 });
  assert.deepEqual(waypoints.map(point => point.x), [-1]);
});

test('stalled trail recovery tries a later recorded waypoint without modifying blocks', () => {
  const progress = createTrailWaypointProgress();
  const sample = { position: { x: 0, y: 64, z: 0 }, waypointIndex: 0,
    waypointCount: 3, status: 'partial', onGround: true };
  assert.equal(progress.shouldSkip({ ...sample, now: 1000 }), false);
  assert.equal(progress.shouldSkip({ ...sample, status: 'noPath', now: 8999 }), false);
  assert.equal(progress.shouldSkip({ ...sample, status: 'pending', now: 9000 }), true);
  assert.equal(progress.shouldSkip({ ...sample, waypointIndex: 1, now: 9001 }), false);
  assert.equal(progress.shouldSkip({ ...sample, waypointIndex: 2, now: 20000 }), false);
});

test('trail stall clock resets on real movement, airborne state, lifecycle changes and invalid input', () => {
  const progress = createTrailWaypointProgress({ stallMs: 1000 });
  const sample = { position: { x: 0, y: 64, z: 0 }, waypointIndex: 0,
    waypointCount: 2, status: 'success', onGround: true };
  assert.equal(progress.shouldSkip({ ...sample, now: 0 }), false);
  assert.equal(progress.shouldSkip({ ...sample, now: 900, position: { x: 1, y: 64, z: 0 } }), false);
  assert.equal(progress.shouldSkip({ ...sample, now: 1000, onGround: false }), false);
  assert.equal(progress.shouldSkip({ ...sample, now: 1900 }), false);
  progress.reset();
  assert.equal(progress.shouldSkip({ ...sample, now: 2900 }), false);
  assert.equal(progress.shouldSkip({ ...sample, now: 3000, position: null }), false);
  assert.equal(progress.shouldSkip({ ...sample, now: 4000 }), false);
  assert.equal(progress.shouldSkip({ ...sample, now: 5000 }), true);
  assert.throws(() => createTrailWaypointProgress({ stallMs: 0 }), /positive/);
});
