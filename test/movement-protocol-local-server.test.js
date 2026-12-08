'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const minecraftProtocol = require('minecraft-protocol');
const mineflayer = require('mineflayer');
const { installServerAbilities } = require('../src/behavior/server-abilities');
const { createMovementLifecycle } = require('../src/behavior/movement-lifecycle');
const { createFlightRequestController } = require('../src/behavior/flight-request-controller');
const { installMovementTickEnd } = require('../src/behavior/movement-tick-end');

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitFor(predicate, label, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(20);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test('authorized Creative flight works with a local 1.20.4 peer that does not echo ability toggles', {
  timeout: 10000
}, async () => {
  const version = '1.20.4';
  const server = minecraftProtocol.createServer({
    host: '127.0.0.1',
    port: 0,
    version,
    'online-mode': false,
    motd: 'FILbot movement integration test'
  });
  let serverError = null;
  let botError = null;
  let protocolClient = null;
  let teleportConfirm = null;
  const flightRequests = [];
  server.on('error', error => { serverError = error; });
  if (!server.socketServer.listening) {
    await new Promise((resolve, reject) => {
      server.socketServer.once('listening', resolve);
      server.socketServer.once('error', reject);
    });
  }

  const port = server.socketServer.address().port;
  const mcData = require('minecraft-data')(version);
  server.on('playerJoin', client => {
    protocolClient = client;
    client.on('error', error => { serverError = error; });
    client.on('teleport_confirm', packet => { teleportConfirm = packet.teleportId; });
    client.on('abilities', packet => {
      // The serverbound flight toggle does not require an abilities echo. Model
      // a peer that leaves the last server snapshot untouched until it has a
      // separate reason to send another clientbound abilities packet.
      flightRequests.push(packet.flags);
    });

    client.write('login', {
      ...mcData.loginPacket,
      enforceSecureChat: false,
      entityId: client.id,
      isHardcore: false,
      gameMode: 1,
      previousGameMode: 1,
      hashedSeed: [0, 0],
      maxPlayers: 4,
      viewDistance: 2,
      reducedDebugInfo: false,
      enableRespawnScreen: true,
      isDebug: false,
      isFlat: true
    });
    client.write('position', {
      x: 0.5, y: 64, z: 0.5, yaw: 0, pitch: 0, flags: 0
    });
    client.write('abilities', {
      flags: 0x04,
      flyingSpeed: 0.05,
      walkingSpeed: 0.1
    });
  });

  let bot = null;
  let abilityTracking = null;
  let flightController = null;
  let movementLifecycle = null;
  let tickEndCompatibility = null;
  try {
    bot = mineflayer.createBot({
      host: '127.0.0.1',
      port,
      username: 'filbot_test',
      version,
      auth: 'offline',
      hideErrors: true,
      physicsEnabled: false
    });
    abilityTracking = installServerAbilities(bot);
    flightController = createFlightRequestController(bot);
    movementLifecycle = createMovementLifecycle(bot);
    bot.on('error', error => { botError = error; });
    tickEndCompatibility = installMovementTickEnd(bot);

    await waitFor(() => movementLifecycle.isReady() && bot._filbotAbilitiesKnown, 'Play position and abilities');
    await waitFor(() => teleportConfirm !== null, 'teleport confirmation');

    assert.equal(bot.version, version);
    assert.equal(bot._client.state, 'play');
    assert.equal(bot.supportFeature('sendsClientTickEndPacket'), false);
    assert.equal(tickEndCompatibility.installed, false);
    assert.equal(tickEndCompatibility.reason, 'packet_not_supported_by_protocol');
    assert.equal(bot.abilities.mayFly, true);
    assert.equal(bot.abilities.flying, false);
    assert.equal(bot.entity.flying, false);
    assert.equal(bot._filbotAbilitiesKnown, true);

    const enable = flightController.request(true);
    assert.equal(enable.ok, true);
    assert.equal(enable.ready, true, 'a server-granted client toggle immediately enables local flight physics');
    assert.equal(enable.pending, true, 'the optional server ability update can still confirm or override the request');
    assert.equal(bot.entity.flying, true);
    assert.equal(bot.abilities.flying, false, 'the last server-reported state is not fabricated');
    await waitFor(() => flightRequests.length === 1, 'flight enable packet');
    assert.equal(flightRequests[0], 0x02);

    const repeatedEnable = flightController.request(true, Date.now() + 50);
    assert.equal(repeatedEnable.ready, true);
    assert.equal(repeatedEnable.sent, false);
    assert.equal(flightRequests.length, 1, 'no ability echo is required and the toggle is not spammed');

    const disable = flightController.request(false);
    assert.equal(disable.ok, true);
    assert.equal(disable.ready, true);
    assert.equal(bot.entity.flying, false);
    assert.equal(bot.abilities.flying, false);
    await waitFor(() => flightRequests.length === 2, 'flight disable packet');
    assert.equal(flightRequests[1], 0x00);

    assert.equal(serverError, null);
    assert.equal(botError, null);
  } finally {
    if (tickEndCompatibility && tickEndCompatibility.cleanup) tickEndCompatibility.cleanup();
    if (flightController) flightController.cleanup();
    if (movementLifecycle) movementLifecycle.cleanup();
    if (abilityTracking && abilityTracking.cleanup) abilityTracking.cleanup();
    if (bot && bot._client && !bot._client.ended) {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 500);
        bot.once('end', () => { clearTimeout(timer); resolve(); });
        try { bot.quit('local movement integration complete'); } catch (_) { resolve(); }
      });
    }
    for (const client of Object.values(server.clients || {})) {
      try { client.end('local movement integration complete'); } catch (_) {}
    }
    if (server.socketServer.listening) {
      await new Promise(resolve => server.socketServer.close(resolve));
    }
  }
});
