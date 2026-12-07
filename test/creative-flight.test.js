'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SERVERBOUND_FLYING_FLAG,
  isCreativeFlightAllowed,
  getBotFlyingState,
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

test('flight activation sends the vanilla abilities request but leaves physics server-authoritative', () => {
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
    ok: true, changed: true, flying: false, requestedFlying: true
  });
  assert.deepEqual(packets, [{ name: 'abilities', packet: { flags: SERVERBOUND_FLYING_FLAG } }]);
  assert.equal(bot.entity.flying, false, 'local physics must not predict an unconfirmed flight state');
  assert.equal(bot.abilities.flying, false, 'the server-reported state remains unchanged');
  assert.deepEqual(bot._filbotFlightRequest.flying, true);

  bot.abilities.flying = true;
  bot.entity.flying = true;
  assert.equal(getBotFlyingState(bot), true);
  assert.deepEqual(requestCreativeFlight(bot, true), {
    ok: true, changed: false, flying: true, requestedFlying: true
  });
  assert.equal(packets.length, 1);
});

test('flight release sends flags zero even if permission was revoked', () => {
  const packets = [];
  const bot = {
    game: { gameMode: 'survival' },
    _filbotAbilitiesKnown: true,
    abilities: { mayFly: false, flying: true },
    entity: { flying: true },
    _client: { write(name, packet) { packets.push({ name, packet }); } }
  };

  assert.deepEqual(requestCreativeFlight(bot, false), {
    ok: true, changed: true, flying: true, requestedFlying: false
  });
  assert.deepEqual(packets, [{ name: 'abilities', packet: { flags: 0 } }]);
  assert.equal(bot.entity.flying, true, 'the physics state waits for the next server abilities packet');
});

test('server permission is never fabricated for survival or non-flying Creative bots', () => {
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
  assert.equal(requestCreativeFlight({
    game: { gameMode: 'creative' },
    _filbotAbilitiesKnown: true,
    abilities: { mayFly: true }
  }, true).reason, 'protocol_client_unavailable');
  assert.equal(packets.length, 0);
});

test('flying state is unknown/off until a server abilities packet has been observed', () => {
  const bot = {
    game: { gameMode: 'creative' },
    _filbotAbilitiesKnown: false,
    abilities: { mayFly: true, flying: true },
    entity: { flying: true }
  };
  assert.equal(getBotFlyingState(bot), false);
  bot._filbotAbilitiesKnown = true;
  assert.equal(getBotFlyingState(bot), true);
  bot.abilities.flying = false;
  bot.entity.flying = true;
  assert.equal(getBotFlyingState(bot), false, 'server-reported abilities, not local entity state, are authoritative');
});
