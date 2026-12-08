'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseMovementLog, formatFollowLog, findLatestMovementLog } = require('../tools/follow-log');

function physics(sequence, elapsedMs, overrides = {}) {
  return {
    sequence,
    timestamp: `2026-12-06T14:50:${String(Math.floor(elapsedMs / 1000)).padStart(2, '0')}.000Z`,
    elapsedMs,
    type: 'physics_tick',
    detail: {
      bot: {
        position: { x: 10, y: 51, z: 20 },
        horizontalSpeed: 0.08,
        bodyYaw: { degrees: 31 },
        onGround: true,
        controls: { forward: true, back: false, left: false, right: false, jump: false, sprint: false }
      },
      target: {
        position: { x: 14, y: 51, z: 25 },
        distance: 5.2,
        onGround: true
      },
      pathfinder: {
        status: 'success',
        goal: { x: 14, y: 51, z: 25, rangeSq: 6.25 }
      },
      ...overrides
    }
  };
}

test('follow log parser ignores blank lines and counts malformed JSON', () => {
  const parsed = parseMovementLog('{"type":"movement_session_start"}\n\nnot-json\n{"type":"physics_tick"}\n');
  assert.equal(parsed.records.length, 2);
  assert.equal(parsed.malformed, 1);
});

test('follow log output throttles physics spam but preserves control and path transitions', () => {
  const records = [
    physics(1, 0),
    physics(2, 50),
    physics(3, 100),
    physics(4, 150, {
      bot: {
        position: { x: 10, y: 51, z: 20 },
        horizontalSpeed: 0,
        bodyYaw: { degrees: 31 },
        onGround: true,
        controls: { forward: false, back: false, left: false, right: false, jump: false, sprint: false }
      }
    })
  ];
  const output = formatFollowLog(records, { intervalMs: 250 });
  assert.match(output, /\+0ms.*PHYS/);
  assert.match(output, /targetGround=1/);
  assert.doesNotMatch(output, /\+50ms.*PHYS/);
  assert.doesNotMatch(output, /\+100ms.*PHYS/);
  assert.match(output, /\+150ms.*ctl=F0/);
  assert.match(output, /SUMMARY physics=4/);
});

test('follow log includes only heading-gate state transitions', () => {
  const records = [
    { sequence: 1, timestamp: 't0', elapsedMs: 100, type: 'heading_gate', detail: { gated: true, errorDegrees: 24, maxErrorDegrees: 55, releaseErrorDegrees: 35 } },
    { sequence: 2, timestamp: 't1', elapsedMs: 150, type: 'heading_gate', detail: { gated: false, errorDegrees: 10, maxErrorDegrees: 55, releaseErrorDegrees: 35 } }
  ];
  const output = formatFollowLog(records);
  assert.match(output, /HEADING_GATE .*"gated":true/);
  assert.match(output, /HEADING_GATE .*"gated":false/);
});

test('follow log correlates server position syncs with teleport acknowledgements', () => {
  const records = [
    { sequence: 1, timestamp: 't0', elapsedMs: 100, type: 'server_position_correction', detail: { packet: { x: 1, y: 2, z: 3, flags: 24, teleportId: -17, velocityX: 0, velocityY: 0, velocityZ: 0 } } },
    { sequence: 2, timestamp: 't1', elapsedMs: 150, type: 'teleport_confirm', detail: { packet: { teleportId: -17 } } },
    { sequence: 3, timestamp: 't2', elapsedMs: 200, type: 'server_position_correction', detail: { packet: { x: 1.1, y: 2, z: 3.1, flags: 24, teleportId: -18 } } },
    { sequence: 4, timestamp: 't3', elapsedMs: 220, type: 'server_forced_move', detail: {} },
    { sequence: 5, timestamp: 't4', elapsedMs: 300, type: 'follow_proximity', detail: { paused: true, distance: 3.1, stopDistance: 3.25, resumeDistance: 4 } }
  ];
  const output = formatFollowLog(records);
  assert.match(output, /SERVER_SYNC count=2 acked=1 unacked=1 untracked=0 flags=24 relative=x0,y0,z0,yaw1,pitch1 ids=\[-17,-18\].*first=\(1\.00,2\.00,3\.00\) last=\(1\.10,2\.00,3\.10\)/);
  assert.match(output, /FOLLOW_PROXIMITY paused=yes distance=3\.10/);
  assert.match(output, /SUMMARY .*corrections=2 teleportAcks=1 unackedTeleports=1/);
});

test('follow log summarizes observed server forced-move sample deltas', () => {
  const output = formatFollowLog([
    { sequence: 1, timestamp: 't0', elapsedMs: 100, type: 'server_forced_move',
      detail: { correctionDistance: 0.1 } },
    { sequence: 2, timestamp: 't1', elapsedMs: 200, type: 'server_forced_move',
      detail: { correctionDistance: 0.9 } },
    { sequence: 3, timestamp: 't2', elapsedMs: 250, type: 'server_forced_move',
      detail: { correctionDistance: null } }
  ]);
  assert.match(output, /FORCED_MOVE_DELTA count=3 measured=2 min=0\.10 p95=0\.90 max=0\.90 over0\.25=1 over0\.75=1/);
  assert.match(output, /not packet-only displacement/);
  assert.match(output, /forcedMoves=3/);
});

test('follow log distinguishes predicted local flight from last server-reported state', () => {
  const record = physics(1, 0, {
    bot: {
      gameMode: 'creative',
      flying: true,
      abilities: { known: true, mayFly: true, flying: false }
    }
  });
  const output = formatFollowLog([record]);
  assert.match(output, /flying=1 lastServerFlying=0/);
});

test('flight decision output exposes whether mirroring is enabled', () => {
  const output = formatFollowLog([{
    sequence: 1, timestamp: 't0', elapsedMs: 100,
    type: 'follow_flight_decision',
    detail: {
      action: 'ground_follow',
      reason: 'target_not_sustained_flight',
      botGameMode: 1,
      abilitiesKnown: true,
      mayFly: true,
      flying: false,
      serverReportedFlying: false,
      flightMirroringEnabled: true,
      targetGameMode: 1,
      targetAirborne: false,
      targetOnGround: true,
      targetFlying: false,
      verticalDelta: 0
    }
  }]);
  assert.match(output, /FLIGHT_DECISION .*mirrorEnabled=1/);
  assert.match(output, /targetGround=1/);
  const gateOutput = formatFollowLog([{
    sequence: 2, timestamp: 't1', elapsedMs: 200,
    type: 'heading_gate',
    detail: { gated: true, errorDegrees: 50, maxErrorDegrees: 55, releaseErrorDegrees: 35 }
  }]);
  assert.match(gateOutput, /\"releaseErrorDegrees\":35/);
});

test('follow log prints client flight-toggle requests separately from server updates', () => {
  const output = formatFollowLog([{
    sequence: 1, timestamp: 't0', elapsedMs: 100,
    type: 'client_abilities_request',
    detail: { packet: { flags: 2 }, localFlying: true, serverFlying: false, mayFly: true }
  }]);
  assert.ok(output.includes('FLIGHT_REQUEST packet={"flags":2} localFlying=1 lastServerFlying=0 mayFly=1'));
});

test('follow log exposes target loss, TPA requests and kick reasons', () => {
  const output = formatFollowLog([
    { sequence: 1, timestamp: 't0', elapsedMs: 100, type: 'follow_target_lost',
      detail: { target: 'WahramV', reason: 'target_entity_unavailable', tpaDelayMs: 5000 } },
    { sequence: 2, timestamp: 't1', elapsedMs: 5100, type: 'follow_tpa_request',
      detail: { target: 'WahramV', command: '/tpa WahramV' } },
    { sequence: 3, timestamp: 't2', elapsedMs: 8000, type: 'connection_kicked',
      detail: { reason: 'multiplayer.disconnect.flying' } },
    { sequence: 4, timestamp: 't3', elapsedMs: 8100, type: 'movement_session_end',
      detail: { reason: 'kicked' } }
  ]);
  assert.match(output, /TARGET_LOST target=WahramV/);
  assert.match(output, /TPA_REQUEST target=WahramV command=\/tpa WahramV/);
  assert.match(output, /KICKED reason=multiplayer\.disconnect\.flying/);
  assert.match(output, /SESSION_END reason=kicked/);
  assert.match(output, /targetLosses=1 .*tpaRequests=1 kicks=1/);
});

test('latest movement log discovery includes the configured structured gameplay directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-movement-log-'));
  try {
    const folder = path.join(root, 'structured', 'gameplay', 'movement');
    fs.mkdirSync(folder, { recursive: true });
    const first = path.join(folder, 'movement-old.jsonl');
    const latest = path.join(folder, 'movement-new.jsonl');
    fs.writeFileSync(first, '{"type":"movement_session_start"}\n');
    fs.writeFileSync(latest, '{"type":"movement_session_start"}\n');
    const oldTime = new Date(Date.now() - 5000);
    fs.utimesSync(first, oldTime, oldTime);
    assert.equal(findLatestMovementLog(root), latest);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
