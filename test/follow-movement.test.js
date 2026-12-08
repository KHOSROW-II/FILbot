'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isCreativeGameMode,
  getSharedFlags,
  isEntitySprinting,
  isCreativeFlightTarget,
  CREATIVE_FLIGHT_MAX_LOOK_PITCH_DEGREES,
  getCreativeFlightLookAngles,
  CREATIVE_FLIGHT_CONFIRM_MS,
  hasSustainedCreativeFlight,
  shouldMirrorCreativeFlight
} = require('../src/behavior/follow-movement');
const {
  isCreativeFlightAllowed,
  getBotFlyingState,
  getEffectiveFlyingState,
  requestCreativeFlight
} = require('../src/behavior/creative-flight');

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

test('Creative target airborne inference uses support blocks, not Mineflayer remote onGround', () => {
  class TestVec3 {
    constructor(x, y, z) { this.x = x; this.y = y; this.z = z; }
    offset(dx, dy, dz) { return new TestVec3(this.x + dx, this.y + dy, this.z + dz); }
  }
  const entity = { position: new TestVec3(4, 65, 7), onGround: true };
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
  assert.equal(isCreativeFlightTarget(botOverAir, { gamemode: 1 }, { ...entity, onGround: false }), true);
  assert.equal(isCreativeFlightTarget(botOverStone, { gamemode: 1 }, entity), false);
  assert.equal(isCreativeFlightTarget(botOverWater, { gamemode: 1 }, entity), false);
  assert.equal(isCreativeFlightTarget(botOverAir, { gamemode: 0 }, entity), false);
  assert.equal(isCreativeFlightTarget({ blockAt: () => null }, { gamemode: 1 }, entity), false);
  assert.equal(isCreativeFlightTarget(botOverAir, { gamemode: 1 }, null), false);
});

test('short Creative jumps do not pass the sustained-airborne confirmation window', () => {
  assert.equal(CREATIVE_FLIGHT_CONFIRM_MS, 1200);
  assert.equal(hasSustainedCreativeFlight(1000, 2199), false);
  assert.equal(hasSustainedCreativeFlight(1000, 2200), true);
  assert.equal(hasSustainedCreativeFlight(0, 5000), false);
  assert.equal(hasSustainedCreativeFlight(1000, 900), false);
});

test('Creative flight mirroring is disabled by default and requires explicit opt-in', () => {
  assert.equal(shouldMirrorCreativeFlight(true), false);
  assert.equal(shouldMirrorCreativeFlight(true, false), false);
  assert.equal(shouldMirrorCreativeFlight(false, true), false);
  assert.equal(shouldMirrorCreativeFlight(undefined, true), false);
  assert.equal(shouldMirrorCreativeFlight(true, true), true);
});

test('Creative flight requests require the local bot to be Creative with server-granted mayFly', () => {
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 1 }, _filbotAbilitiesKnown: true, abilities: { mayFly: true } }), true);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 'creative' }, _filbotAbilitiesKnown: true, abilities: { mayFly: true } }), true);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 1 }, _filbotAbilitiesKnown: true, abilities: { mayFly: false } }), false);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 0 }, _filbotAbilitiesKnown: true, abilities: { mayFly: true } }), false);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 'survival' }, abilities: { mayFly: true } }), false);
});

test('Creative flight applies the authorized local toggle and preserves server-reported state', () => {
  const packets = [];
  const bot = {
    game: { gameMode: 'creative' },
    _filbotAbilitiesKnown: true,
    abilities: { mayFly: true, flying: false },
    entity: { flying: false },
    _client: { write(name, packet) { packets.push({ name, packet }); } }
  };

  assert.equal(getBotFlyingState(bot), false);
  assert.deepEqual(requestCreativeFlight(bot, true), {
    ok: true, changed: true, flying: false, requestedFlying: true, appliedLocally: true
  });
  assert.deepEqual(packets, [{ name: 'abilities', packet: { flags: 0x02 } }]);
  assert.equal(bot.entity.flying, true);
  assert.equal(bot.abilities.flying, false, 'the server-reported state is not modified locally');
  assert.equal(getBotFlyingState(bot), false);
  assert.equal(getEffectiveFlyingState(bot), true);

  bot.abilities.flying = true;
  bot.entity.flying = true;
  assert.equal(getBotFlyingState(bot), true);
  assert.equal(getEffectiveFlyingState(bot), true);
  assert.deepEqual(requestCreativeFlight(bot, true), {
    ok: true, changed: false, flying: true, requestedFlying: true, appliedLocally: true
  });
  assert.equal(packets.length, 1);

  assert.deepEqual(requestCreativeFlight(bot, false), {
    ok: true, changed: true, flying: true, requestedFlying: false, appliedLocally: true
  });
  assert.equal(bot.entity.flying, false);
  assert.equal(bot.abilities.flying, true, 'the server-reported state remains until it changes');
  assert.equal(getBotFlyingState(bot), true);
  assert.equal(getEffectiveFlyingState(bot), false);
  assert.deepEqual(packets[1], { name: 'abilities', packet: { flags: 0 } });
});

test('failed flight requests do not bypass permission checks or fabricate movement state', () => {
  const packets = [];
  const survivalBot = {
    game: { gameMode: 'survival' },
    _filbotAbilitiesKnown: true,
    abilities: { mayFly: true, flying: false },
    entity: { flying: false },
    _client: { write(name, packet) { packets.push({ name, packet }); } }
  };
  const creativeWithoutPermission = {
    game: { gameMode: 'creative' },
    _filbotAbilitiesKnown: true,
    abilities: { mayFly: false, flying: false },
    entity: { flying: false },
    _client: { write(name, packet) { packets.push({ name, packet }); } }
  };

  assert.equal(requestCreativeFlight(survivalBot, true).reason, 'creative_flight_not_allowed');
  assert.equal(requestCreativeFlight(creativeWithoutPermission, true).reason, 'creative_flight_not_allowed');
  assert.equal(requestCreativeFlight({
    game: { gameMode: 'creative' },
    _filbotAbilitiesKnown: true,
    abilities: { mayFly: true }
  }, true).reason, 'protocol_client_unavailable');
  assert.equal(packets.length, 0);
});

test('flight state remains unknown until server abilities have been received', () => {
  const bot = {
    _filbotAbilitiesKnown: false,
    abilities: { mayFly: true, flying: true },
    entity: { flying: true }
  };
  assert.equal(getBotFlyingState(bot), false);
  assert.equal(getEffectiveFlyingState(bot), false);
  bot._filbotAbilitiesKnown = true;
  assert.equal(getBotFlyingState(bot), true);
  assert.equal(getEffectiveFlyingState(bot), true);
  bot.abilities.flying = false;
  bot.entity.flying = false;
  assert.equal(getBotFlyingState(bot), false);
  assert.equal(getEffectiveFlyingState(bot), false);
});

test('Creative flight aiming keeps yaw stable for near-vertical targets and clamps pitch', () => {
  const vertical = getCreativeFlightLookAngles(
    { x: 10, y: 100, z: 10 },
    { x: 10.1, y: 20, z: 10.1 },
    1.234
  );
  assert.equal(vertical.yaw, 1.234);
  assert.equal(vertical.pitchClamped, true);
  assert.ok(Math.abs(vertical.pitch) <= CREATIVE_FLIGHT_MAX_LOOK_PITCH_DEGREES * Math.PI / 180 + 1e-12);

  const horizontal = getCreativeFlightLookAngles(
    { x: 0, y: 64, z: 0 },
    { x: 5, y: 64, z: 5 },
    0
  );
  assert.ok(Math.abs(horizontal.yaw - Math.atan2(-5, -5)) < 1e-12);
  assert.equal(horizontal.pitchClamped, false);
});
