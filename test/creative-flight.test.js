'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SERVERBOUND_FLYING_FLAG,
  isCreativeFlightAllowed,
  getBotFlyingState,
  requestCreativeFlight
} = require('../src/behavior/creative-flight');

test('only Creative bots with server-granted mayFly can request flight', () => {
  assert.equal(SERVERBOUND_FLYING_FLAG, 0x02);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 1 }, _filbotAbilitiesKnown: true, abilities: { mayFly: true } }), true);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 'creative' }, _filbotAbilitiesKnown: true, abilities: { mayFly: true } }), true);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 1 }, _filbotAbilitiesKnown: true, abilities: { mayFly: false } }), false);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 0 }, _filbotAbilitiesKnown: true, abilities: { mayFly: true } }), false);
  assert.equal(isCreativeFlightAllowed({ game: { gameMode: 'survival' }, abilities: { mayFly: true } }), false);
});

test('flight activation sends the vanilla double-jump abilities packet', () => {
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
  assert.equal(bot.entity.flying, true, 'Mineflayer physics must switch to flight immediately');
  assert.equal(bot.abilities.flying, false, 'the server-reported ability state must not be fabricated');

  bot.abilities.flying = true;
  assert.equal(getBotFlyingState(bot), true);
  assert.deepEqual(requestCreativeFlight(bot, true), {
    ok: true, changed: false, flying: true
  });
  assert.equal(packets.length, 1);
});

test('flight release sends flags zero and can cancel a pending double-jump request', () => {
  const packets = [];
  const bot = {
    game: { gameMode: 1 },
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

test('effective flying state follows the physics entity while permission remains server-owned', () => {
  const bot = {
    game: { gameMode: 'creative' },
    _filbotAbilitiesKnown: true,
    abilities: { mayFly: true, flying: true },
    entity: { flying: false }
  };
  assert.equal(getBotFlyingState(bot), false);
  bot.entity.flying = true;
  assert.equal(getBotFlyingState(bot), true);
  bot.abilities.mayFly = false;
  assert.equal(requestCreativeFlight(bot, false).reason, 'creative_flight_not_allowed');
});
