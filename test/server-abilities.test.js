'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  FLAG_INVULNERABLE,
  FLAG_FLYING,
  FLAG_MAY_FLY,
  FLAG_INSTANT_BUILD,
  decodeServerAbilities,
  installServerAbilities
} = require('../src/behavior/server-abilities');
const { requestCreativeFlight } = require('../src/behavior/creative-flight');

function makeBot() {
  const bot = new EventEmitter();
  bot._client = new EventEmitter();
  bot.game = { gameMode: 'creative' };
  bot.entity = { flying: false, flyingSpeed: 0.05 };
  return bot;
}

test('decodes all server ability flags and movement speeds', () => {
  const abilities = decodeServerAbilities({
    flags: FLAG_INVULNERABLE | FLAG_FLYING | FLAG_MAY_FLY | FLAG_INSTANT_BUILD,
    flyingSpeed: 0.08,
    walkingSpeed: 0.12
  });
  assert.deepEqual(abilities, {
    invulnerable: true,
    flying: true,
    mayFly: true,
    instantBuild: true,
    flyingSpeed: 0.08,
    walkingSpeed: 0.12
  });
  assert.equal(decodeServerAbilities({ flags: '4' }), null);
  assert.equal(decodeServerAbilities(null), null);
});

test('server abilities packet populates permissions and syncs the physics entity', () => {
  const bot = makeBot();
  const emitted = [];
  bot.on('abilities', value => emitted.push(value));
  const plugin = installServerAbilities(bot);
  assert.equal(plugin.installed, true);
  assert.equal(bot._filbotAbilitiesKnown, false);

  bot._client.emit('packet', {
    flags: FLAG_MAY_FLY | FLAG_FLYING,
    flyingSpeed: 0.06,
    walkingSpeed: 0.1
  }, { name: 'abilities', state: 'play' });

  assert.equal(bot._filbotAbilitiesKnown, true);
  assert.equal(bot._filbotLastAbilitiesAt > 0, true);
  assert.equal(bot._filbotFlightRequest, null);
  assert.equal(bot.abilities.mayFly, true);
  assert.equal(bot.abilities.flying, true);
  assert.equal(bot.entity.flying, true);
  assert.equal(bot.entity.flyingSpeed, 0.06);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0], bot.abilities);
  plugin.cleanup();
});

test('a later server abilities packet overrides the local flight toggle', () => {
  const bot = makeBot();
  const plugin = installServerAbilities(bot);
  bot._client.emit('packet', {
    flags: FLAG_MAY_FLY,
    flyingSpeed: 0.05,
    walkingSpeed: 0.1
  }, { name: 'abilities', state: 'play' });

  const packets = [];
  bot._client.write = (name, packet) => packets.push({ name, packet });
  const request = requestCreativeFlight(bot, true);
  assert.equal(request.ok, true);
  assert.equal(request.appliedLocally, true);
  assert.equal(bot.entity.flying, true);
  assert.equal(bot.abilities.flying, false);

  bot._client.emit('packet', {
    flags: FLAG_MAY_FLY,
    flyingSpeed: 0.05,
    walkingSpeed: 0.1
  }, { name: 'abilities', state: 'play' });
  assert.equal(bot.abilities.flying, false);
  assert.equal(bot.entity.flying, false, 'the server packet overrides the optimistic client toggle');
  assert.equal(bot._filbotFlightRequest, null);
  assert.deepEqual(packets, [{ name: 'abilities', packet: { flags: FLAG_FLYING } }]);
  plugin.cleanup();
});

test('abilities received before spawn are applied when the entity is created', () => {
  const bot = makeBot();
  bot.entity = null;
  const plugin = installServerAbilities(bot);
  bot._client.emit('packet', {
    flags: FLAG_MAY_FLY,
    flyingSpeed: 0.05,
    walkingSpeed: 0.1
  }, { name: 'abilities', state: 'play' });
  assert.equal(bot.abilities.mayFly, true);
  bot.entity = { flying: false };
  bot.emit('spawn');
  assert.equal(bot.entity.flying, false);
  assert.equal(bot.entity.flyingSpeed, 0.05);
  plugin.cleanup();
});

test('unrelated packets do not mark server permissions as known', () => {
  const bot = makeBot();
  const plugin = installServerAbilities(bot);
  bot._client.emit('packet', { flags: 0x04 }, { name: 'position', state: 'play' });
  assert.equal(bot._filbotAbilitiesKnown, false);
  plugin.cleanup();
});

test('plugin installation is idempotent and cleanup detaches listeners', () => {
  const bot = makeBot();
  const first = installServerAbilities(bot);
  const second = installServerAbilities(bot);
  assert.equal(first.installed, true);
  assert.equal(second.alreadyInstalled, true);
  first.cleanup();
  assert.equal(bot._client.listenerCount('packet'), 0);
  assert.equal(bot.listenerCount('spawn'), 0);
});
