'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const minecraftProtocol = require('minecraft-protocol');
const mineflayer = require('mineflayer');
const { installServerAbilities } = require('../src/behavior/server-abilities');
const { createMovementLifecycle } = require('../src/behavior/movement-lifecycle');
const { requestCreativeFlight } = require('../src/behavior/creative-flight');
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

test('Mineflayer 4.39.0 completes movement/ability protocol exchange with a local 1.20.4 peer', {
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
      flightRequests.push(packet.flags);
      const flying = (packet.flags & 0x02) !== 0;
      setTimeout(() => {
        if (!client.ended) {
          client.write('abilities', {
            flags: 0x04 | (flying ? 0x02 : 0),
            flyingSpeed: 0.05,
            walkingSpeed: 0.1
          });
        }
      }, 100);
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

    const enable = requestCreativeFlight(bot, true);
    assert.equal(enable.ok, true);
    assert.equal(enable.requestedFlying, true);
    assert.equal(bot.entity.flying, false, 'the local physics state stays unchanged until the server ability response');
    await waitFor(() => bot.entity.flying === true, 'server-confirmed flight enable');
    assert.equal(flightRequests[0], 0x02);

    const disable = requestCreativeFlight(bot, false);
    assert.equal(disable.ok, true);
    assert.equal(disable.requestedFlying, false);
    assert.equal(bot.entity.flying, true, 'the local physics state stays flying until the server response');
    await waitFor(() => bot.entity.flying === false, 'server-confirmed flight disable');
    assert.equal(flightRequests[1], 0x00);

    assert.equal(serverError, null);
    assert.equal(botError, null);
  } finally {
    if (tickEndCompatibility && tickEndCompatibility.cleanup) tickEndCompatibility.cleanup();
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
