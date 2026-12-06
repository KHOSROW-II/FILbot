'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isCreativeGameMode,
  getSharedFlags,
  isEntitySprinting,
  isCreativeFlightTarget,
  shouldUseCreativeFlightForElevation,
  CREATIVE_FLIGHT_ELEVATION_ENTER,
  CREATIVE_FLIGHT_ELEVATION_EXIT,
  CREATIVE_FLIGHT_MIN_HOLD_MS,
  CREATIVE_FLIGHT_MAX_LOOK_PITCH_DEGREES,
  getCreativeFlightLookAngles,
  CREATIVE_FLIGHT_CONFIRM_MS,
  hasSustainedCreativeFlight,
  shouldMirrorCreativeFlight
} = require('../src/behavior/follow-movement');
const {
  isCreativeFlightAllowed,
  getBotFlyingState,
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
  assert.equal(isCreativeFlightTarget(botOverAir, { gamemode: 1 }, { ...entity, onGround: true }), false);
  assert.equal(isCreativeFlightTarget(botOverStone, { gamemode: 1 }, entity), false);
  assert.equal(isCreativeFlightTarget(botOverWater, { gamemode: 1 }, entity), false);
  assert.equal(isCreativeFlightTarget(botOverAir, { gamemode: 0 }, entity), false);
  assert.equal(isCreativeFlightTarget({ blockAt: () => null }, { gamemode: 1 }, entity), false);
});

test('Creative bots use normal flight for significant target elevation with hysteresis', () => {
  const bot = {
    game: { gameMode: 1 },
    _filbotAbilitiesKnown: true,
    abilities: { mayFly: true },
    entity: { position: { x: 0, y: 64, z: 0 } }
  };
  const target = { position: { x: 2, y: 66.25, z: 1 } };

  assert.equal(CREATIVE_FLIGHT_ELEVATION_ENTER, 2.25);
  assert.equal(CREATIVE_FLIGHT_ELEVATION_EXIT, 0.75);
  assert.equal(CREATIVE_FLIGHT_MIN_HOLD_MS, 1200);
  assert.equal(shouldUseCreativeFlightForElevation(bot, target), true);
  assert.equal(shouldUseCreativeFlightForElevation(bot, {
    position: { x: 2, y: 66.2, z: 1 }
  }), false);
  assert.equal(shouldUseCreativeFlightForElevation(bot, {
    position: { x: 2, y: 65.2, z: 1 }
  }, true), true);
  assert.equal(shouldUseCreativeFlightForElevation(bot, {
    position: { x: 2, y: 65.25, z: 1 }
  }, true), true);
  assert.equal(shouldUseCreativeFlightForElevation(bot, {
    position: { x: 2, y: 64.5, z: 1 }
  }, true, 1500, 1000), true);
  assert.equal(shouldUseCreativeFlightForElevation(bot, {
    position: { x: 2, y: 64.5, z: 1 }
  }, true, 2300, 1000), false);

  bot.abilities.mayFly = false;
  assert.equal(shouldUseCreativeFlightForElevation(bot, target), false);
  bot.abilities.mayFly = true;
  bot.game.gameMode = 0;
  assert.equal(shouldUseCreativeFlightForElevation(bot, target), false);
  bot.game.gameMode = 1;
  assert.equal(shouldUseCreativeFlightForElevation(bot, {
    position: { x: 2, y: Infinity, z: 1 }
  }), false);
});

test('a short Creative jump is not mistaken for sustained Creative flight', () => {
  assert.equal(CREATIVE_FLIGHT_CONFIRM_MS, 1200);
  assert.equal(hasSustainedCreativeFlight(1000, 2199), false);
  assert.equal(hasSustainedCreativeFlight(1000, 2200), true);
  assert.equal(hasSustainedCreativeFlight(0, 5000), false);
  assert.equal(hasSustainedCreativeFlight(1000, 900), false);
});

test('Creative flight mirroring is enabled by default only after target flight is confirmed', () => {
  assert.equal(shouldMirrorCreativeFlight(true), true);
  assert.equal(shouldMirrorCreativeFlight(false), false);
  assert.equal(shouldMirrorCreativeFlight(true, false), false);
  assert.equal(shouldMirrorCreativeFlight(false, true), false);
  assert.equal(shouldMirrorCreativeFlight(true, true), true);
});

test('Creative flight requires both Creative game mode and the server-granted mayFly ability', () => {
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 1 }, _filbotAbilitiesKnown: true, abilities: { mayFly: true } }), true);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 'creative' }, _filbotAbilitiesKnown: true, abilities: { mayFly: true } }), true);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 1 }, _filbotAbilitiesKnown: true, abilities: { mayFly: false } }), false);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 0 }, _filbotAbilitiesKnown: true, abilities: { mayFly: true } }), false);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 'survival' }, abilities: { mayFly: true } }), false);
});

test('serverbound Creative double-tap flight request sends only the flying flag', () => {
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
    ok: true, changed: true, flying: true
  });
  assert.deepEqual(packets, [{ name: 'abilities', packet: { flags: 0x02 } }]);

  bot.abilities.flying = true;
  bot.entity.flying = true;
  assert.equal(getBotFlyingState(bot), true);
  assert.deepEqual(requestCreativeFlight(bot, true), {
    ok: true, changed: false, flying: true
  });
  assert.equal(packets.length, 1);

  assert.deepEqual(requestCreativeFlight(bot, false), {
    ok: true, changed: true, flying: false
  });
  assert.deepEqual(packets[1], { name: 'abilities', packet: { flags: 0 } });
});

test('Creative flight request refuses to bypass missing server permission', () => {
  const packets = [];
  const survivalBot = {
    game: { gameMode: 'survival' },
    _filbotAbilitiesKnown: true,
    abilities: { mayFly: true, flying: false },
    _client: { write(name, packet) { packets.push({ name, packet }); } }
  };
  const creativeWithoutPermission = {
    game: { gameMode: 'creative' },
    _filbotAbilitiesKnown: true,
    abilities: { mayFly: false, flying: false },
    _client: { write(name, packet) { packets.push({ name, packet }); } }
  };

  assert.equal(requestCreativeFlight(survivalBot, true).reason, 'creative_flight_not_allowed');
  assert.equal(requestCreativeFlight(creativeWithoutPermission, true).reason, 'creative_flight_not_allowed');
  assert.equal(requestCreativeFlight({ game: { gameMode: 'creative' }, _filbotAbilitiesKnown: true, abilities: { mayFly: true } }, true).reason, 'protocol_client_unavailable');
  assert.equal(packets.length, 0);
});

test('forced flight release sends the vanilla off flag even while awaiting an earlier acknowledgement', () => {
  const packets = [];
  const bot = {
    game: { gameMode: 'creative' },
    _filbotAbilitiesKnown: true,
    abilities: { mayFly: true, flying: false },
    _client: { write(name, packet) { packets.push({ name, packet }); } }
  };

  assert.deepEqual(requestCreativeFlight(bot, false), {
    ok: true, changed: false, flying: false
  });
  assert.deepEqual(requestCreativeFlight(bot, false, { force: true }), {
    ok: true, changed: true, flying: false
  });
  assert.deepEqual(packets, [{ name: 'abilities', packet: { flags: 0 } }]);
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
