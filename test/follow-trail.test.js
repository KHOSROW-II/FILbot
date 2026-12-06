'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  FollowTrailTracker,
  DEFAULT_FOLLOW_TRAIL_MAX_DISTANCE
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
  assert.equal(projected.source, 'last_known_heading');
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
    projectedMs: 700,
    projectedDistance: 0,
    velocity: { x: 0, z: 0 },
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
