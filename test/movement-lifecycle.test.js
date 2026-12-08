'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  isMovementLifecycleReady,
  createMovementLifecycle
} = require('../src/behavior/movement-lifecycle');

function createFakeBot() {
  const bot = new EventEmitter();
  bot._client = new EventEmitter();
  bot._client.state = 'play';
  bot.entity = { position: { x: 10, y: 64, z: 10 }, vehicle: null };
  bot.isAlive = true;
  bot.vehicle = null;
  return bot;
}

test('movement remains gated until Mineflayer applies a position update in Play', () => {
  const bot = createFakeBot();
  const lifecycle = createMovementLifecycle(bot);

  assert.equal(isMovementLifecycleReady(bot), true);
  assert.equal(lifecycle.isReady(), false, 'the lifecycle has not observed a physics-resuming forcedMove');
  bot.emit('forcedMove');
  assert.equal(lifecycle.isReady(), true);

  lifecycle.cleanup();
});

test('mount suspension persists through dismount until a server position update resumes physics', () => {
  const bot = createFakeBot();
  const suspended = [];
  const lifecycle = createMovementLifecycle(bot, reason => suspended.push(reason));
  bot.emit('forcedMove');
  assert.equal(lifecycle.isReady(), true);

  bot.vehicle = { id: 11 };
  bot.entity.vehicle = bot.vehicle;
  bot.emit('mount');
  assert.equal(lifecycle.isReady(), false);
  assert.equal(suspended.at(-1), 'mount');

  bot.vehicle = null;
  bot.entity.vehicle = null;
  bot.emit('dismount');
  assert.equal(lifecycle.isReady(), false, 'dismount alone does not prove physics was re-enabled');
  bot.emit('forcedMove');
  assert.equal(lifecycle.isReady(), true);

  lifecycle.cleanup();
});

test('death and respawn keep movement suspended until the post-respawn position update', () => {
  const bot = createFakeBot();
  const lifecycle = createMovementLifecycle(bot);
  bot.emit('forcedMove');
  assert.equal(lifecycle.isReady(), true);

  bot.isAlive = false;
  bot.emit('death');
  assert.equal(lifecycle.isReady(), false);
  bot.emit('forcedMove');
  assert.equal(lifecycle.isReady(), false, 'dead entities cannot resume movement');

  bot.isAlive = true;
  bot.emit('respawn');
  assert.equal(lifecycle.isReady(), false);
  bot.emit('forcedMove');
  assert.equal(lifecycle.isReady(), true);

  lifecycle.cleanup();
});

test('configuration transitions suspend movement and require a Play-state position update', () => {
  const bot = createFakeBot();
  const resumed = [];
  const lifecycle = createMovementLifecycle(bot, () => {}, reason => resumed.push(reason));
  bot.emit('forcedMove');
  assert.equal(lifecycle.isReady(), true);

  bot._client.state = 'configuration';
  bot._client.emit('start_configuration');
  assert.equal(lifecycle.isReady(), false);
  bot._client.state = 'play';
  assert.equal(lifecycle.isReady(), false);
  bot.emit('forcedMove');
  assert.equal(lifecycle.isReady(), true);
  assert.deepEqual(resumed, ['configuration_transition']);

  lifecycle.cleanup();
});

test('invalid position, dead state, or vehicle state cannot pass the live movement gate', () => {
  const bot = createFakeBot();
  assert.equal(isMovementLifecycleReady(bot), true);
  bot.entity.position.x = NaN;
  assert.equal(isMovementLifecycleReady(bot), false);
  bot.entity.position.x = 10;
  bot.isAlive = false;
  assert.equal(isMovementLifecycleReady(bot), false);
  bot.isAlive = true;
  bot.entity.vehicle = { id: 12 };
  assert.equal(isMovementLifecycleReady(bot), false);
});

test('cleanup detaches lifecycle listeners and permanently disables movement', () => {
  const bot = createFakeBot();
  const lifecycle = createMovementLifecycle(bot);
  bot.emit('forcedMove');
  assert.equal(lifecycle.isReady(), true);
  assert.equal(lifecycle.cleanup(), true);
  assert.equal(lifecycle.cleanup(), false);
  assert.equal(lifecycle.isReady(), false);
  assert.equal(bot.listenerCount('forcedMove'), 0);
  assert.equal(bot._client.listenerCount('start_configuration'), 0);
});
