'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFollowDiagnosticsSnapshot } = require('../src/behavior/follow-diagnostics');

function fakeBot() {
  const controls = new Set(['forward', 'sprint']);
  const target = {
    id: 91,
    position: { x: 10, y: 65, z: 12 },
    velocity: { x: 0.1, y: 0, z: -0.2 },
    yaw: Math.PI / 2,
    onGround: true
  };
  return {
    entity: {
      id: 42,
      position: { x: 7, y: 64, z: 8 },
      velocity: { x: 0.2, y: 0, z: 0.1 },
      yaw: Math.PI,
      pitch: 0.1,
      onGround: true
    },
    players: { target: { username: 'target', gamemode: 0, entity: target } },
    pathfinder: { goal: { x: 10, y: 65, z: 12, rangeSq: 6.25 } },
    getControlState(name) { return controls.has(name); }
  };
}

test('follow snapshot captures target, bot, controls and path state without mutating objects', () => {
  const bot = fakeBot();
  const snapshot = createFollowDiagnosticsSnapshot({
    bot,
    followUsername: 'target',
    followFlightMode: false,
    followFlightPending: null,
    movement: 'following target [route]',
    pathStatus: 'partial',
    lastGoalPosition: { x: 10, y: 65, z: 12 },
    lastGoalAt: 900,
    now: 1500,
    isTargetSprinting: () => false
  });

  assert.equal(snapshot.active, true);
  assert.equal(snapshot.target.entityId, 91);
  assert.equal(snapshot.target.distance, Math.sqrt(26));
  assert.equal(snapshot.target.onGround, null);
  assert.equal(snapshot.target.onGroundField, true);
  assert.equal(snapshot.target.groundStateReliable, false);
  assert.equal(snapshot.target.yaw.degrees, 90);
  assert.equal(snapshot.target.sprinting, false);
  assert.equal(snapshot.bot.entityId, 42);
  assert.equal(snapshot.bot.controls.forward, true);
  assert.equal(snapshot.bot.controls.sprint, true);
  assert.equal(snapshot.bot.controls.back, false);
  assert.deepEqual(snapshot.pathfinder.goal, { x: 10, y: 65, z: 12, rangeSq: 6.25 });
  assert.equal(snapshot.pathfinder.status, 'partial');
  assert.equal(snapshot.pathfinder.lastGoalAgeMs, 600);
  assert.equal(snapshot.pathfinder.mode, 'ground_pathfinding');
  assert.equal(bot.entity.yaw, Math.PI);
});

test('follow snapshot distinguishes Creative flight from a pending flight transition', () => {
  const bot = fakeBot();
  const flight = createFollowDiagnosticsSnapshot({
    bot, followUsername: 'target', followFlightMode: true, followFlightPending: null
  });
  const pending = createFollowDiagnosticsSnapshot({
    bot, followUsername: 'target', followFlightMode: false, followFlightPending: true
  });

  assert.equal(flight.pathfinder.mode, 'creative_flight');
  assert.equal(pending.pathfinder.mode, 'flight_transition_pending');
});

test('inactive or incomplete follow state returns null', () => {
  assert.equal(createFollowDiagnosticsSnapshot({ bot: null, followUsername: 'target' }), null);
  assert.equal(createFollowDiagnosticsSnapshot({ bot: fakeBot(), followUsername: null }), null);
});
