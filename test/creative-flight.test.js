'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SERVERBOUND_FLYING_FLAG,
  isCreativeFlightAllowed,
  getBotFlyingState,
  getEffectiveFlyingState,
  getServerReportedFlyingState,
  requestCreativeFlight
} = require('../src/behavior/creative-flight');

test('only Creative bots with server-granted mayFly can request flight on', () => {
  assert.equal(SERVERBOUND_FLYING_FLAG, 0x02);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 1 }, _filbotAbilitiesKnown: true, abilities: { mayFly: true } }), true);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 'creative' }, _filbotAbilitiesKnown: true, abilities: { mayFly: true } }), true);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 1 }, _filbotAbilitiesKnown: true, abilities: { mayFly: false } }), false);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 0 }, _filbotAbilitiesKnown: true, abilities: { mayFly: true } }), false);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 'survival' }, abilities: { mayFly: true } }), false);
});

test('authorized flight applies the vanilla client toggle without falsifying server-reported abilities', () => {
  const packets = [];
  const bot = {
    game: { gameMode: 'creative' },
    _filbotAbilitiesKnown: true,
    abilities: { mayFly: true, flying: false },
    entity: { flying: false },
    _client: { write(name, packet) { packets.push({ name, packet }); } }
  };

  assert.equal(getBotFlyingState(bot), false);
  assert.equal(getServerReportedFlyingState(bot), false);
  assert.deepEqual(requestCreativeFlight(bot, true), {
    ok: true,
    changed: true,
    flying: false,
    requestedFlying: true,
    appliedLocally: true
  });
  assert.deepEqual(packets, [{ name: 'abilities', packet: { flags: SERVERBOUND_FLYING_FLAG } }]);
  assert.equal(bot.entity.flying, true, 'authorized local physics follows the client flight toggle');
  assert.equal(bot.abilities.flying, false, 'last server-reported abilities are never fabricated');
  assert.equal(getBotFlyingState(bot), false, 'server-reported flight stays off without an update');
  assert.equal(getEffectiveFlyingState(bot), true, 'the client physics state follows its authorized toggle');
  assert.equal(getServerReportedFlyingState(bot), false);
  assert.equal(bot._filbotFlightRequest.flying, true);

  assert.deepEqual(requestCreativeFlight(bot, true), {
    ok: true,
    changed: false,
    flying: true,
    requestedFlying: true,
    appliedLocally: true
  });
  assert.equal(packets.length, 1, 'an already-active local toggle is not resent');
});

test('flight release sends flags zero and applies the local off toggle even if permission was revoked', () => {
  const packets = [];
  const bot = {
    game: { gameMode: 'survival' },
    _filbotAbilitiesKnown: true,
    abilities: { mayFly: false, flying: true },
    entity: { flying: true },
    _client: { write(name, packet) { packets.push({ name, packet }); } }
  };

  assert.deepEqual(requestCreativeFlight(bot, false), {
    ok: true,
    changed: true,
    flying: true,
    requestedFlying: false,
    appliedLocally: true
  });
  assert.deepEqual(packets, [{ name: 'abilities', packet: { flags: 0 } }]);
  assert.equal(bot.entity.flying, false);
  assert.equal(bot.abilities.flying, true, 'the server snapshot remains unchanged until it updates');
});

test('server permission is never fabricated for survival or non-flying Creative bots', () => {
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
  assert.equal(survivalBot.entity.flying, false);
  assert.equal(creativeWithoutPermission.entity.flying, false);
  assert.equal(packets.length, 0);
});

test('server-reported and effective flight stay off until permissions are known', () => {
  const bot = {
    game: { gameMode: 'creative' },
    _filbotAbilitiesKnown: false,
    abilities: { mayFly: true, flying: true },
    entity: { flying: true }
  };
  assert.equal(getBotFlyingState(bot), false);
  assert.equal(getEffectiveFlyingState(bot), false);
  assert.equal(getServerReportedFlyingState(bot), null);

  bot._filbotAbilitiesKnown = true;
  assert.equal(getServerReportedFlyingState(bot), true);
  assert.equal(getBotFlyingState(bot), true);
  assert.equal(getEffectiveFlyingState(bot), true);
  bot.abilities.flying = false;
  bot.entity.flying = false;
  assert.equal(getServerReportedFlyingState(bot), false);
  assert.equal(getBotFlyingState(bot), false);
  assert.equal(getEffectiveFlyingState(bot), false, 'the server packet has overwritten the local entity state');
});
