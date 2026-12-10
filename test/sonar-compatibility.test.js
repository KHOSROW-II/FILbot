'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  BOAT_GRAVITY,
  isSonarHighAltitudeTeleport,
  attachSonarCompatibility
} = require('../src/behavior/sonar-compatibility');

function makeBot() {
  const bot = new EventEmitter();
  const client = new EventEmitter();
  client.state = 'play';
  client.write = (name, packet) => {
    writes.push({ name, packet });
  };
  const writes = [];
  bot._client = client;
  bot.version = '1.20.4';
  bot.entity = {
    id: 42,
    yaw: 0,
    pitch: 0,
    onGround: false,
    position: {
      x: 8,
      y: 120,
      z: 8,
      set(x, y, z) {
        this.x = x;
        this.y = y;
        this.z = z;
      }
    }
  };
  bot.registry = { entities: {} };
  bot.setQuickBarSlot = slot => {
    if (!Number.isInteger(slot) || slot < 0 || slot > 8) {
      throw new RangeError('invalid hotbar slot');
    }
    bot.lastQuickBarSlot = slot;
  };
  bot.vehicle = null;
  return { bot, client, writes };
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

test('recognizes Sonar absolute high-altitude teleports without confusing relative teleports', () => {
  assert.equal(isSonarHighAltitudeTeleport({ x: 8, y: 3200, z: 8, flags: 0 }), true);
  assert.equal(isSonarHighAltitudeTeleport({ x: 8, y: -2800, z: 8, flags: 2 }), false);
  assert.equal(isSonarHighAltitudeTeleport({ x: 8, y: 80, z: 8, flags: 0 }), false);
  assert.equal(isSonarHighAltitudeTeleport({ x: 8, y: 3000, z: 8, flags: 0 }), true);
  assert.equal(isSonarHighAltitudeTeleport({ x: 8, y: 3499.99, z: 8, flags: 0 }), true);
  assert.equal(isSonarHighAltitudeTeleport({ x: 8, y: 3500, z: 8, flags: 0 }), false);
  assert.equal(isSonarHighAltitudeTeleport({
    x: 8, y: 3200, z: 8, flags: { x: false, y: true, z: false }
  }), false);
});

test('ignores Sonar invalid held-slot sentinel and echoes own-player animation only during verification', async () => {
  const { bot, client, writes } = makeBot();
  const events = [];
  const compatibility = attachSonarCompatibility(bot, {
    version: '1.20.4',
    onEvent: event => events.push(event.type)
  });
  try {
    client.emit('position', { x: 8, y: 3200, z: 8, flags: 0 });
    bot.emit('inject_allowed');
    await delay(5);

    assert.equal(compatibility.isActive(), true);
    assert.doesNotThrow(() => bot.setQuickBarSlot(-1));
    bot.setQuickBarSlot(4);
    assert.equal(bot.lastQuickBarSlot, 4);
    assert.ok(events.includes('invalid_hotbar_probe_ignored'));

    client.emit('animation', { entityId: 7, animation: 0 });
    client.emit('animation', { entityId: 42, animation: 1 });
    assert.equal(writes.length, 0);

    client.emit('animation', { entityId: 42, animation: 0 });
    assert.deepEqual(writes, [{ name: 'arm_animation', packet: { hand: 0 } }]);
  } finally {
    compatibility.destroy();
  }
});

test('answers the public 1.20.4 boat and minecart protocol stages in order', async () => {
  const { bot, client, writes } = makeBot();
  const events = [];
  const compatibility = attachSonarCompatibility(bot, {
    version: '1.20.4',
    minimumPackets: 2,
    tickIntervalMs: 4,
    onEvent: event => events.push(event.type)
  });

  try {
    client.emit('position', { x: 8, y: 3200, z: 8, flags: 0 });

    const boat = {
      id: 101,
      name: 'boat',
      position: { x: 8, y: 3200, z: 8 },
      yaw: 0,
      pitch: 0
    };
    bot.vehicle = boat;
    bot.emit('mount');
    client.emit('packet', { keepAliveId: 1001 }, { name: 'keep_alive', state: 'play' });
    await delay(30);

    const boatWrites = writes.splice(0);
    const boatSequence = boatWrites.map(item => item.name);
    assert.deepEqual(boatSequence, [
      'look', 'steer_boat', 'vehicle_move', 'steer_vehicle',
      'look', 'steer_boat', 'vehicle_move', 'steer_vehicle',
      'look', 'steer_boat', 'vehicle_move', 'steer_vehicle'
    ]);
    const vehicleMoves = boatWrites.filter(item => item.name === 'vehicle_move');
    assert.equal(vehicleMoves.length, 3);
    assert.ok(Math.abs((vehicleMoves[0].packet.y - 3200) - (-BOAT_GRAVITY)) < 1e-10);
    const secondDelta = vehicleMoves[1].packet.y - vehicleMoves[0].packet.y;
    assert.ok(Math.abs(secondDelta - (-2 * BOAT_GRAVITY)) < 1e-9);
    assert.ok(events.includes('vehicle_cycles_submitted'));

    bot.emit('entityGone', boat);
    bot.vehicle = null;
    await delay(10);
    const boatExit = writes.splice(0);
    assert.deepEqual(boatExit.map(item => item.name), ['position']);
    assert.equal(boatExit[0].packet.onGround, false);
    assert.equal(boatExit[0].packet.y, vehicleMoves[2].packet.y);

    const minecart = {
      id: 102,
      name: 'minecart',
      position: { x: 8, y: 3184, z: 8 },
      yaw: 0,
      pitch: 0
    };
    bot.vehicle = minecart;
    bot.emit('mount');
    client.emit('packet', { keepAliveId: 1002 }, { name: 'keep_alive', state: 'play' });
    await delay(30);

    const cartWrites = writes.splice(0);
    assert.deepEqual(cartWrites.map(item => item.name), [
      'look', 'steer_vehicle',
      'look', 'steer_vehicle',
      'look', 'steer_vehicle'
    ]);

    bot.emit('entityGone', minecart);
    bot.vehicle = null;
    await delay(10);
    const cartExit = writes.splice(0);
    assert.deepEqual(cartExit.map(item => item.name), ['position']);
    assert.equal(cartExit[0].packet.y, 3184);
    assert.equal(cartExit[0].packet.onGround, false);
    assert.equal(compatibility.wasVerificationPassed(), true);
    assert.equal(compatibility.getState().phase, 'protocol_checks_passed');
    assert.ok(events.includes('protocol_checks_passed'));
  } finally {
    compatibility.destroy();
  }
});

test('does not simulate unsupported versions, unknown vehicles, or map CAPTCHAs', async () => {
  const { bot, client, writes } = makeBot();
  const compatibility = attachSonarCompatibility(bot, {
    version: '1.21.4',
    tickIntervalMs: 2
  });
  try {
    client.emit('position', { x: 8, y: 3200, z: 8, flags: 0 });
    bot.vehicle = { id: 12, name: 'boat', position: { x: 8, y: 3200, z: 8 } };
    bot.emit('mount');
    client.emit('packet', {}, { name: 'keep_alive', state: 'play' });
    await delay(10);
    assert.equal(writes.length, 0);

    const state = compatibility.getState();
    assert.equal(state.active, true);
    assert.equal(state.supported, false);
    assert.equal(compatibility.wasVerificationPassed(), false);
  } finally {
    compatibility.destroy();
  }

  const second = makeBot();
  const captcha = attachSonarCompatibility(second.bot, {
    version: '1.20.4',
    tickIntervalMs: 2
  });
  try {
    second.client.emit('position', { x: 8, y: 3200, z: 8, flags: 0 });
    second.client.emit('packet', {}, { name: 'map_chunk', state: 'play' });
    assert.equal(captcha.getState().captchaPending, false, 'ordinary empty limbo chunks are not map CAPTCHAs');
    second.client.emit('packet', {}, { name: 'map', state: 'play' });
    assert.equal(captcha.getState().captchaPending, true);
    assert.equal(captcha.wasVerificationPassed(), false);
    assert.equal(second.writes.length, 0);
  } finally {
    captcha.destroy();
  }
});
