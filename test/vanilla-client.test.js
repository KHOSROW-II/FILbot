'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { attach } = require('../src/behavior/vanilla-client');
const { installMovementTickEnd } = require('../src/behavior/movement-tick-end');

function createFakeBot() {
  const bot = new EventEmitter();
  const client = new EventEmitter();
  client.state = 'handshaking';
  client.writes = [];
  client.write = function write(name, params) {
    this.writes.push({ name, params });
    return 'write-result';
  };

  bot._client = client;
  bot.physics = {};
  bot.physicsEnabled = true;
  bot.entity = {
    position: { x: 8, y: 70, z: 8 },
    velocity: { x: 0.1, y: -0.08, z: 0 },
    onGround: false
  };
  bot.game = { dimension: 'overworld' };
  bot.blockAt = () => ({ name: 'air' });
  return bot;
}

test('tracks protocol state, client lifecycle and both packet directions', () => {
  const bot = createFakeBot();
  const monitor = attach(bot);

  bot._client.state = 'login';
  bot._client.emit('state', 'login', 'handshaking');
  bot._client.emit('packet', {}, { name: 'success', state: 'login' });
  bot._client.state = 'configuration';
  bot._client.emit('state', 'configuration', 'login');
  bot._client.write('login_acknowledged', {});
  bot._client.state = 'play';
  bot._client.emit('state', 'play', 'configuration');
  bot._client.emit('packet', {}, { name: 'position', state: 'play' });
  bot.emit('login');
  bot.emit('spawn');

  const snapshot = monitor.getSnapshot();
  assert.equal(snapshot.lifecycleStage, 'spawned');
  assert.equal(snapshot.protocolState, 'play');
  assert.equal(snapshot.packets.inboundTotal, 2);
  assert.equal(snapshot.packets.outboundTotal, 1);
  assert.equal(snapshot.packets.inboundTop.some(item => item.name === 'position'), true);
  assert.equal(snapshot.packets.outboundTop[0].name, 'login_acknowledged');
  assert.equal(snapshot.physics.engineAvailable, true);
  assert.equal(snapshot.physics.enabled, true);
  assert.equal(snapshot.physics.lastSample.worldBlockLoaded, true);

  monitor.destroy();
});

test('counts physics ticks while sampling current position and velocity', () => {
  const bot = createFakeBot();
  let now = 1000;
  const monitor = attach(bot, { now: () => now, sampleIntervalMs: 200 });

  bot.emit('physicsTick');
  now += 50;
  bot.entity.position.y = 69.9;
  bot.emit('physicsTick');
  assert.equal(monitor.getSnapshot().physics.ticks, 2);
  assert.equal(monitor.getSnapshot().physics.lastSample.position.y, 70);

  now += 200;
  bot.entity.position.y = 69.7;
  bot.emit('physicsTick');
  const snapshot = monitor.getSnapshot();
  assert.equal(snapshot.physics.ticks, 3);
  assert.equal(snapshot.physics.lastSample.position.y, 69.7);

  monitor.destroy();
});

test('keeps a bounded event history and does not retain packet payloads', () => {
  const bot = createFakeBot();
  const monitor = attach(bot, { maxEvents: 16 });

  for (let index = 0; index < 40; index++) {
    bot._client.write('position', { x: index, password: 'must-not-be-recorded' });
  }

  const events = monitor.getRecentEvents(100);
  assert.equal(events.length, 16);
  assert.equal(JSON.stringify(events).includes('must-not-be-recorded'), false);
  assert.deepEqual(monitor.getRecentEvents(0), []);
  monitor.destroy();
});

test('preserves write return values and restores the original client method', () => {
  const bot = createFakeBot();
  const originalWrite = bot._client.write;
  const monitor = attach(bot);

  assert.equal(bot._client.write('teleport_confirm', { teleportId: 7 }), 'write-result');
  assert.equal(bot._client.writes.length, 1);
  assert.equal(monitor.getSnapshot().packets.outboundTotal, 1);

  monitor.destroy();
  assert.equal(bot._client.write, originalWrite);
  assert.equal(bot._client.write('keep_alive', { id: 8 }), 'write-result');
  assert.equal(monitor.getSnapshot().packets.outboundTotal, 1);
});

test('records kick, error and disconnect lifecycle transitions', () => {
  const bot = createFakeBot();
  const monitor = attach(bot);

  bot.emit('kicked', 'verification failed');
  assert.equal(monitor.getSnapshot().lifecycleStage, 'kicked');
  bot.emit('error', Object.assign(new Error('socket failed'), { code: 'ECONNRESET' }));
  assert.equal(monitor.getSnapshot().lastErrorCode, 'ECONNRESET');
  bot.emit('end', 'socketClosed');
  assert.equal(monitor.getSnapshot().lifecycleStage, 'disconnected');
  assert.equal(monitor.getRecentEvents(5).some(event => event.name === 'end'), true);

  monitor.destroy();
});


test('treats Mineflayer internal physics as pending until inject_allowed', () => {
  const bot = createFakeBot();
  delete bot.physics;
  delete bot.physicsEnabled;
  let readySnapshot = null;
  const monitor = attach(bot, {
    onPhysicsReady(snapshot) {
      readySnapshot = snapshot;
    }
  });

  assert.equal(monitor.getSnapshot().physics.initialization, 'pending');

  // Mineflayer emits this after protocol negotiation and internal plugin injection.
  bot.physics = {};
  bot.physicsEnabled = true;
  bot.emit('inject_allowed');

  assert.equal(monitor.getSnapshot().physics.initialization, 'ready');
  assert.equal(readySnapshot.physics.engineAvailable, true);
  assert.equal(readySnapshot.physics.enabled, true);

  monitor.destroy();
});


test('streams every packet name and physics samples to the diagnostic sink without payloads', () => {
  const bot = createFakeBot();
  const events = [];
  const monitor = attach(bot, { onEvent: event => events.push(event) });
  bot._client.emit('packet', { secret: 'private' }, { name: 'unlisted_server_packet', state: 'play' });
  bot._client.write('unlisted_client_packet', { password: 'private' });
  bot.emit('physicsTick');

  assert.equal(events.some(event => event.kind === 'inbound' && event.name === 'unlisted_server_packet'), true);
  assert.equal(events.some(event => event.kind === 'outbound' && event.name === 'unlisted_client_packet'), true);
  assert.equal(events.some(event => event.kind === 'physics' && event.name === 'sample'), true);
  assert.equal(JSON.stringify(events).includes('private'), false);
  monitor.destroy();
});


test('records packet shape and safe scalar metadata without retaining string or binary payloads', () => {
  const bot = createFakeBot();
  const events = [];
  const monitor = attach(bot, { onEvent: event => events.push(event) });
  bot._client.write('settings', {
    locale: 'en_US',
    viewDistance: 10,
    chatMode: 0,
    chatColors: true,
    password: 'never-store-this',
    customPayload: Buffer.from('private-payload')
  });
  const packet = events.find(event => event.kind === 'outbound' && event.name === 'settings');
  assert.equal(packet.detail.shape.fields.viewDistance, 10);
  assert.equal(packet.detail.shape.fields.chatColors, true);
  assert.equal(packet.detail.shape.fields.locale.length, 5);
  assert.equal(packet.detail.shape.fields.password, '[redacted]');
  assert.equal(JSON.stringify(events).includes('never-store-this'), false);
  assert.equal(JSON.stringify(events).includes('private-payload'), false);
  monitor.destroy();
});


test('summarizes the Play window when the server kicks before world initialization', () => {
  const bot = createFakeBot();
  const events = [];
  let now = 100;
  const monitor = attach(bot, { now: () => now, onEvent: event => events.push(event) });

  bot._client.state = 'play';
  now = 105;
  bot._client.emit('state', 'play', 'configuration');
  now = 106;
  bot._client.emit('packet', { id: 17 }, { name: 'keep_alive', state: 'play' });
  now = 110;
  bot._client.emit('packet', { reason: { text: 'private verification detail' } }, {
    name: 'kick_disconnect',
    state: 'play'
  });
  bot.emit('kicked', { text: 'private verification detail' });

  const summary = events.find(event => event.kind === 'diagnostic' && event.name === 'play_window_summary');
  assert.ok(summary);
  assert.equal(summary.detail.trigger, 'server_kick_packet');
  assert.equal(summary.detail.elapsedSincePlayMs, 5);
  assert.equal(summary.detail.inboundPackets, 2);
  assert.equal(summary.detail.outboundPackets, 0);
  assert.equal(summary.detail.worldInitializationObserved, false);
  // Disconnect text is now intentionally retained for diagnosis.
  assert.equal(JSON.stringify(events).includes('private verification detail'), true);

  monitor.destroy();
});

test('captures readable disconnect reasons while retaining bounded component structure', () => {
  const bot = createFakeBot();
  const events = [];
  const monitor = attach(bot, { onEvent: event => events.push(event) });
  const reason = {
    text: 'Login rejected: verification required. ',
    extra: [{ text: 'Please retry in a few seconds.' }]
  };

  bot._client.emit('packet', { reason }, { name: 'disconnect', state: 'login' });
  bot.emit('kicked', reason);

  const packet = events.find(event => event.kind === 'inbound' && event.name === 'disconnect');
  const lifecycle = events.find(event => event.kind === 'lifecycle' && event.name === 'kicked');
  assert.equal(packet.detail.disconnectReason.text,
    'Login rejected: verification required. Please retry in a few seconds.');
  assert.equal(lifecycle.detail.disconnectReason.text, packet.detail.disconnectReason.text);
  assert.equal(packet.detail.disconnectReason.textLength, packet.detail.disconnectReason.text.length);
  assert.equal(JSON.stringify(events).includes('"extra"'), true);
  monitor.destroy();
});

test('extracts readable text from JSON-encoded disconnect components', () => {
  const bot = createFakeBot();
  const events = [];
  const monitor = attach(bot, { onEvent: event => events.push(event) });
  bot._client.emit('packet', {
    reason: JSON.stringify({ text: 'Account check failed', extra: [{ text: 'Contact an administrator.' }] })
  }, { name: 'disconnect', state: 'login' });

  const packet = events.find(event => event.kind === 'inbound' && event.name === 'disconnect');
  assert.equal(packet.detail.disconnectReason.text, 'Account check failedContact an administrator.');
  monitor.destroy();
});

test('extracts disconnect text from minecraft-protocol typed NBT components', () => {
  const bot = createFakeBot();
  const events = [];
  const monitor = attach(bot, { onEvent: event => events.push(event) });
  const reason = {
    type: 'compound',
    value: {
      text: 'Connection check: ',
      extra: {
        type: 'list',
        value: {
          type: 'compound',
          value: [{ text: 'verification was not completed' }]
        }
      }
    }
  };

  bot._client.emit('packet', { reason }, { name: 'kick_disconnect', state: 'play' });
  const packet = events.find(event => event.kind === 'inbound' && event.name === 'kick_disconnect');
  assert.equal(packet.detail.disconnectReason.text,
    'Connection check: verification was not completed');
  assert.equal(packet.detail.disconnectReason.textLength,
    packet.detail.disconnectReason.text.length);
  monitor.destroy();
});

test('retains bounded player usernames for login identity diagnostics', () => {
  const bot = createFakeBot();
  const events = [];
  const monitor = attach(bot, { onEvent: event => events.push(event) });

  bot._client.write('login_start', {
    username: 'blyatBot',
    signature: 'must-remain-redacted'
  });
  bot._client.emit('packet', {
    uuid: '00000000-0000-0000-0000-000000000000',
    username: 'blyat',
    properties: []
  }, { name: 'success', state: 'login' });

  const loginStart = events.find(event => event.kind === 'outbound' && event.name === 'login_start');
  const success = events.find(event => event.kind === 'inbound' && event.name === 'success');
  assert.equal(loginStart.detail.shape.fields.username.value, 'blyatBot');
  assert.equal(success.detail.shape.fields.username.value, 'blyat');
  assert.equal(loginStart.detail.shape.fields.signature, '[redacted]');
  assert.equal(JSON.stringify(events).includes('must-remain-redacted'), false);

  monitor.destroy();
});

test('reports mismatched username returned by login success', () => {
  const bot = createFakeBot();
  const events = [];
  const monitor = attach(bot, { onEvent: event => events.push(event) });

  bot._client.write('login_start', { username: 'blyatBot' });
  bot._client.emit('packet', { username: 'blyat' }, { name: 'success', state: 'login' });

  const mismatch = events.find(event =>
    event.kind === 'diagnostic' && event.name === 'login_username_mismatch');
  assert.ok(mismatch);
  assert.deepEqual(mismatch.detail, {
    clientUsername: 'blyatBot',
    serverUsername: 'blyat'
  });

  monitor.destroy();
});

test('does not report a login username mismatch when only casing differs', () => {
  const bot = createFakeBot();
  const events = [];
  const monitor = attach(bot, { onEvent: event => events.push(event) });

  bot._client.write('login_start', { username: 'BlyatBot' });
  bot._client.emit('packet', { username: 'blyatbot' }, { name: 'success', state: 'login' });

  assert.equal(events.some(event =>
    event.kind === 'diagnostic' && event.name === 'login_username_mismatch'), false);

  monitor.destroy();
});


test('records injected tick_end packets when the compatibility wrapper is installed after monitoring', () => {
  const bot = createFakeBot();
  bot.supportFeature = feature => feature === 'sendsClientTickEndPacket';
  const events = [];
  const monitor = attach(bot, { onEvent: event => events.push(event) });
  const compatibility = installMovementTickEnd(bot);

  bot._client.write('position', { x: 1, y: 64, z: 2 });

  assert.deepEqual(bot._client.writes.map(packet => packet.name), ['position', 'tick_end']);
  assert.deepEqual(
    events.filter(event => event.kind === 'outbound').map(event => event.name),
    ['position', 'tick_end']
  );

  compatibility.cleanup();
  monitor.destroy();
});

test('correlates forced_move with the server correction and Mineflayer movement response', () => {
  const bot = createFakeBot();
  const events = [];
  const monitor = attach(bot, { onEvent: event => events.push(event) });
  bot._client.state = 'play';

  bot._client.emit('packet', {
    x: 8.25, y: 70, z: 8.5, yaw: 0, pitch: 0, flags: 24, teleportId: 44
  }, { name: 'position', state: 'play' });
  bot._client.write('position_look', {
    x: 8.25, y: 70, z: 8.5, yaw: 1.2, pitch: 0, onGround: false
  });

  bot.entity.position = { x: 8.25, y: 70, z: 8.5 };
  bot.entity.velocity = { x: 0.1, y: -0.08, z: 0 };
  bot.entity.yaw = 1.2;
  bot.entity.pitch = 0;
  bot.entity.onGround = false;
  bot.emit('forcedMove');

  const forcedMove = events.find(event => event.kind === 'movement' && event.name === 'forced_move');
  assert.ok(forcedMove);
  assert.deepEqual(forcedMove.detail.position, { x: 8.25, y: 70, z: 8.5 });
  assert.equal(forcedMove.detail.onGround, false);
  assert.equal(forcedMove.detail.serverPositionCorrection.detail.shape.fields.teleportId, 44);
  assert.equal(forcedMove.detail.responseMovement.name, 'position_look');
  assert.equal(forcedMove.detail.responseMovement.detail.shape.fields.onGround, false);

  monitor.destroy();
});

test('reports successful outgoing chat packet writes without retaining message content', () => {
  const bot = createFakeBot();
  const packets = [];
  const monitor = attach(bot, { onPacket: packet => packets.push(packet) });
  bot._client.state = 'play';

  bot._client.write('chat_message', { message: 'private player reply', timestamp: 1n, signature: Buffer.alloc(0) });

  assert.deepEqual(packets, [{ name: 'chat_message', state: 'play', messageLength: 20 }]);
  assert.doesNotMatch(JSON.stringify(monitor.getRecentEvents(10)), /private player reply/);
  monitor.destroy();
});

test('does not report a chat packet when the underlying protocol write throws', () => {
  const bot = createFakeBot();
  const packets = [];
  bot._client.write = () => { throw Object.assign(new Error('socket failed'), { code: 'SOCKET_WRITE_FAILED' }); };
  const monitor = attach(bot, { onPacket: packet => packets.push(packet) });
  assert.throws(() => bot._client.write('chat_message', { message: 'reply' }), { code: 'SOCKET_WRITE_FAILED' });
  assert.deepEqual(packets, []);
  monitor.destroy();
});
