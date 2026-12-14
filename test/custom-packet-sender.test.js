'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizePacketSpec, CustomPacketSender, MAX_BYTES_PER_SECOND, MAX_PACKET_BYTES, MAX_PACKETS_PER_SECOND,
  REMOTE_MAX_BYTES_PER_SECOND, REMOTE_MAX_PACKETS_PER_SECOND,
  LOCAL_MAX_BYTES_PER_SECOND, LOCAL_MAX_PACKETS_PER_SECOND,
  MAX_STREAM_DURATION_MS, MAX_STREAM_TOTAL_PACKETS, MAX_STREAM_TOTAL_BYTES,
  isLoopbackServer
} = require('../src/web/custom-packet-sender');

function createFakeClient(state = 'play') {
  const writes = [];
  return { state, writes, ended: false, write(name, payload) { writes.push({ name, payload }); } };
}

function createSender(options = {}) {
  return new CustomPacketSender({
    getIdentity: () => ({ username: 'ProbeBot', server: 'localhost:25565' }),
    isIdentitySubmitted: () => true,
    ...options
  });
}


test('loopback detection accepts only localhost and literal loopback IPs', () => {
  for (const server of ['localhost:25565', '127.0.0.1:25565', '127.55.1.2:25565', '[::1]:25565']) {
    assert.equal(isLoopbackServer(server), true, server);
  }
  for (const server of ['mc.example.net:25565', '192.168.1.10:25565', '127.example.com:25565', 'localhost.evil:25565', '127.0.0.1:99999']) {
    assert.equal(isLoopbackServer(server), false, server);
  }
});

test('high packet rates and 20 MB/s are accepted only for loopback identities', () => {
  const client = createFakeClient('play');
  const remote = createSender({
    getClient: () => client,
    isReady: () => true,
    getIdentity: () => ({ username: 'ProbeBot', server: 'mc.example.net:25565' })
  });
  assert.throws(() => remote.sendOnce({
    name: 'custom_payload', payload: {}, bytesPerSecond: 20_000_000, packetsPerSecond: 1_000
  }), /Remote bandwidth is limited/);
  assert.equal(client.writes.length, 0);
  assert.equal(remote.status().targetScope, 'remote');
  remote.close();

  const local = createSender({
    getClient: () => client,
    isReady: () => true,
    getIdentity: () => ({ username: 'ProbeBot', server: '127.0.0.1:25565' })
  });
  const result = local.sendOnce({
    name: 'custom_payload', payload: {}, bytesPerSecond: 20_000_000, packetsPerSecond: 1_000
  });
  assert.equal(result.username, 'ProbeBot');
  assert.equal(result.server, '127.0.0.1:25565');
  assert.equal(local.status().targetScope, 'loopback');
  local.close();
});

test('packet stream duration, packet-count and byte budgets stop the stream', () => {
  const client = createFakeClient('play');
  const sender = createSender({ getClient: () => client, isReady: () => true });
  const result = sender.start({
    name: 'custom_payload', payload: {}, bytesPerSecond: 1024, packetsPerSecond: 1,
    durationMs: 5_000, maxTotalPackets: 1, maxTotalBytes: 1024
  });
  assert.equal(result.running, false);
  assert.equal(client.writes.length, 1);
  assert.equal(result.lastStream.stopReason, 'packet_budget_reached');
  assert.equal(result.lastStream.sentPackets, 1);
  sender.close();
});

test('sender reports TCP, protocol stage and authenticated bot identity independently', () => {
  const client = createFakeClient('login');
  const sender = createSender({
    getClient: () => client,
    isReady: () => true,
    isIdentitySubmitted: () => false
  });
  let status = sender.status();
  assert.equal(status.connection.tcpConnected, true);
  assert.equal(status.connection.protocolState, 'login');
  assert.equal(status.connection.canSend, false);
  assert.equal(status.identity.submitted, false);

  client.state = 'configuration';
  status = sender.status();
  assert.equal(status.connection.canSend, true);
  assert.equal(status.connection.serverAdvancedPastLogin, true);
  assert.equal(status.identity.state, 'server_advanced_past_login');
  sender.close();
});

test('custom packet settings enforce bounded protocol names and JSON payloads', () => {
  const spec = normalizePacketSpec({
    name: 'player_info_update',
    payload: { action: 0, data: [{ uuid: '00000000-0000-0000-0000-000000000000' }] },
    bytesPerSecond: 1024,
    packetsPerSecond: 2
  });
  assert.equal(spec.name, 'player_info_update');
  const binary = normalizePacketSpec({
    name: 'custom_payload', payload: { data: { $bytesBase64: 'AAECAw==' } }
  });
  assert.equal(Buffer.isBuffer(binary.payload.data), true);
  assert.deepEqual([...binary.payload.data], [0, 1, 2, 3]);
  assert.throws(() => normalizePacketSpec({
    name: 'custom_payload', payload: { data: { $bytesBase64: 'not valid!' } }
  }), /canonical Base64/);
  assert.ok(spec.estimatedBytes <= MAX_PACKET_BYTES);
  assert.throws(() => normalizePacketSpec({ name: '../raw', payload: {} }), /Packet name/);
  assert.throws(() => normalizePacketSpec({ name: 'custom_payload', payload: { value: 'x'.repeat(MAX_PACKET_BYTES + 1) } }), /2000000/);
  assert.throws(() => normalizePacketSpec({ name: 'custom_payload', payload: {}, bytesPerSecond: MAX_BYTES_PER_SECOND + 1 }), /128–2000000/);
});

test('sender uses the protocol client and reports transmitted packet size', () => {
  const client = createFakeClient();
  const sender = createSender({ getClient: () => client, isReady: () => true });
  const result = sender.sendOnce({ name: 'custom_payload', payload: { channel: 'test:ping' }, bytesPerSecond: 1024 });
  assert.equal(client.writes.length, 1);
  assert.equal(client.writes[0].name, 'custom_payload');
  assert.equal(result.packet, 'custom_payload');
  assert.equal(sender.status().sentPackets, 1);
  sender.close();
});

test('sender applies a per-second packet cap', () => {
  const client = createFakeClient();
  const sender = createSender({ getClient: () => client, isReady: () => true });
  const config = { name: 'custom_payload', payload: { channel: 'test:ping' }, bytesPerSecond: 1024, packetsPerSecond: 1 };
  sender.sendOnce(config);
  assert.throws(() => sender.sendOnce(config), /rate limit/);
  assert.equal(client.writes.length, 1);
  sender.close();
});

test('sender permits login-stage probes only after Mineflayer submits the configured username', () => {
  const client = createFakeClient('login');
  let identitySubmitted = false;
  const sender = new CustomPacketSender({
    getClient: () => client,
    isReady: () => true,
    getIdentity: () => ({ username: 'ProbeBot', server: 'mc.example.net:25565' }),
    isIdentitySubmitted: () => identitySubmitted
  });
  const probe = {
    stage: 'login',
    name: 'custom_payload',
    payload: { channel: 'test:probe' }
  };
  assert.throws(() => sender.sendOnce(probe), /Waiting for Mineflayer to submit/);
  assert.equal(client.writes.length, 0);
  identitySubmitted = true;
  const result = sender.sendOnce(probe);
  assert.equal(client.writes.length, 1);
  assert.equal(result.protocolState, 'login');
  assert.equal(result.username, 'ProbeBot');
  assert.equal(sender.status().username, 'ProbeBot');
  sender.close();
});

test('sender refuses writes before a Minecraft protocol session or into a mismatched stage', () => {
  const handshaking = createFakeClient('handshaking');
  const sender = createSender({ getClient: () => handshaking, isReady: () => true });
  assert.throws(() => sender.sendOnce({ name: 'custom_payload', payload: {} }), /active Minecraft login/);
  assert.equal(handshaking.writes.length, 0);

  const login = createFakeClient('login');
  const loginSender = createSender({ getClient: () => login, isReady: () => true });
  assert.throws(() => loginSender.sendOnce({
    stage: 'play', name: 'custom_payload', payload: {}
  }), /stage mismatch/);
  assert.throws(() => loginSender.sendOnce({
    name: 'login_start', payload: {}
  }), /managed by Mineflayer/);
  assert.equal(login.writes.length, 0);
  sender.close();
  loginSender.close();
});

test('packet stream starts immediately and can be stopped', () => {
  const client = createFakeClient();
  const sender = createSender({ getClient: () => client, isReady: () => true });
  const status = sender.start({
    name: 'custom_payload', payload: { channel: 'test:ping' },
    bytesPerSecond: 1024, packetsPerSecond: 1
  });
  assert.equal(status.running, true);
  assert.equal(client.writes.length, 1);
  const stopped = sender.stop();
  assert.equal(stopped.wasRunning, true);
  assert.equal(sender.status().running, false);
  sender.close();
});


test('changing configured rate limits does not erase recent sends from the rolling window', () => {
  const client = createFakeClient();
  const sender = createSender({ getClient: () => client, isReady: () => true });
  for (let index = 0; index < 5; index += 1) {
    sender.sendOnce({ name: 'custom_payload', payload: {}, bytesPerSecond: 8192, packetsPerSecond: 5 });
  }
  assert.throws(() => sender.sendOnce({
    name: 'custom_payload', payload: {}, bytesPerSecond: 128, packetsPerSecond: 1
  }), /rate limit/);
  assert.equal(client.writes.length, 5);
  sender.close();
});


test('Packet Lab accepts the two-million-byte size and bandwidth ceilings but keeps packet rate bounded', () => {
  const payload = { data: 'x'.repeat(1_900_000) };
  const spec = normalizePacketSpec({
    name: 'custom_payload',
    payload,
    bytesPerSecond: MAX_BYTES_PER_SECOND,
    packetsPerSecond: MAX_PACKETS_PER_SECOND
  });
  assert.ok(spec.estimatedBytes <= 2_000_000);
  assert.equal(MAX_PACKET_BYTES, 2_000_000);
  assert.equal(REMOTE_MAX_BYTES_PER_SECOND, 2_000_000);
  assert.equal(REMOTE_MAX_PACKETS_PER_SECOND, 20);
  assert.equal(LOCAL_MAX_BYTES_PER_SECOND, 20_000_000);
  assert.equal(LOCAL_MAX_PACKETS_PER_SECOND, 1_000);
  assert.equal(MAX_BYTES_PER_SECOND, 20_000_000);
  assert.equal(MAX_PACKETS_PER_SECOND, 1_000);
  assert.equal(MAX_STREAM_DURATION_MS, 30_000);
  assert.equal(MAX_STREAM_TOTAL_PACKETS, 5_000);
  assert.equal(MAX_STREAM_TOTAL_BYTES, 128 * 1024 * 1024);
  assert.throws(() => normalizePacketSpec({
    name: 'custom_payload', payload: {}, bytesPerSecond: 2_000_001
  }), /Remote bandwidth is limited/);
  assert.throws(() => normalizePacketSpec({
    name: 'custom_payload', payload: {}, bytesPerSecond: 1024, packetsPerSecond: 21
  }), /Remote packet rate is limited/);
  const localStress = normalizePacketSpec({
    name: 'custom_payload', payload: {}, bytesPerSecond: 20_000_000,
    packetsPerSecond: 1_000, durationMs: 10_000,
    maxTotalPackets: 5_000, maxTotalBytes: 128 * 1024 * 1024
  }, { isLoopbackTarget: true });
  assert.equal(localStress.targetScope, 'loopback');
  assert.equal(localStress.bytesPerSecond, 20_000_000);
  assert.equal(localStress.packetsPerSecond, 1_000);
  assert.throws(() => normalizePacketSpec({
    name: 'custom_payload', payload: {}, bytesPerSecond: 20_000_001
  }, { isLoopbackTarget: true }), /Localhost bandwidth/);
  assert.throws(() => normalizePacketSpec({
    name: 'custom_payload', payload: {}, packetsPerSecond: 1_001
  }, { isLoopbackTarget: true }), /Localhost packet rate/);
});
