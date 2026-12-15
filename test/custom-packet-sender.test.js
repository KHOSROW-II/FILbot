'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizePacketSpec, CustomPacketSender, MAX_BYTES_PER_SECOND, MAX_PACKET_BYTES, MAX_PACKETS_PER_SECOND,
  REMOTE_MAX_BYTES_PER_SECOND, REMOTE_MAX_PACKETS_PER_SECOND,
  LOCAL_MAX_BYTES_PER_SECOND, LOCAL_MAX_PACKETS_PER_SECOND,
  MAX_STREAM_DURATION_MS, MAX_STREAM_RECONNECT_WAIT_MS, MAX_STREAM_TOTAL_PACKETS, MAX_STREAM_TOTAL_BYTES,
  TRUSTED_PACKET_LAB_IP, parseTrustedPacketLabIps, isTrustedLoopbackServer, isTrustedPacketLabServer
} = require('../src/web/custom-packet-sender');

function createFakeClient(state = 'play') {
  const writes = [];
  return { state, writes, ended: false, write(name, payload) { writes.push({ name, payload }); } };
}

function createSender(options = {}) {
  return new CustomPacketSender({
    env: { FILBOT_PACKET_LAB_TRUSTED_IPS: '127.0.0.1' },
    getIdentity: () => ({ username: 'ProbeBot', server: '127.0.0.1:25565' }),
    isIdentitySubmitted: () => true,
    ...options
  });
}


test('trusted Packet Lab targets accept exact IPs/domains and the 0.0.0.0 all-target sentinel', () => {
  assert.equal(TRUSTED_PACKET_LAB_IP, '0.0.0.0');
  assert.deepEqual(parseTrustedPacketLabIps({}), []);
  assert.deepEqual(parseTrustedPacketLabIps({ FILBOT_PACKET_LAB_TRUSTED_IPS: '127.0.0.1' }), ['127.0.0.1']);
  assert.deepEqual(parseTrustedPacketLabIps({ FILBOT_PACKET_LAB_TRUSTED_IPS: ' 127.0.0.1,EXAMPLE.com,192.168.1.10 ' }),
    ['127.0.0.1', 'example.com', '192.168.1.10']);
  assert.deepEqual(parseTrustedPacketLabIps({ FILBOT_PACKET_LAB_TRUSTED_IPS: '0.0.0.0' }), ['0.0.0.0']);
  for (const value of [
    '127.0.0.1/8', 'https://example.com', 'example.com:25565',
    '*.example.com', '0.0.0.0,example.com', 'example.com,,other.com'
  ]) {
    assert.throws(() => parseTrustedPacketLabIps({ FILBOT_PACKET_LAB_TRUSTED_IPS: value }));
  }
  const trustedEnv = { FILBOT_PACKET_LAB_TRUSTED_IPS: '127.0.0.1,mc.example.net,192.168.1.10,::1' };
  assert.equal(isTrustedPacketLabServer('127.0.0.1:25565', trustedEnv), true);
  assert.equal(isTrustedPacketLabServer('MC.EXAMPLE.NET:25565', trustedEnv), true);
  assert.equal(isTrustedPacketLabServer('192.168.1.10:25565', trustedEnv), true);
  assert.equal(isTrustedPacketLabServer('[::1]:25565', trustedEnv), true);
  for (const server of ['127.0.0.2:25565', 'other.example.net:25565', 'mc.example.net:99999', '::1:25565']) {
    assert.equal(isTrustedPacketLabServer(server, trustedEnv), false, server);
  }
  assert.equal(isTrustedPacketLabServer('anything.example:25565', { FILBOT_PACKET_LAB_TRUSTED_IPS: '0.0.0.0' }), true);
  assert.equal(isTrustedPacketLabServer('203.0.113.8:25565', { FILBOT_PACKET_LAB_TRUSTED_IPS: '0.0.0.0' }), true);
  assert.equal(isTrustedPacketLabServer('127.0.0.1:25565', {}), false);
});
test('high packet rates and 20 MB/s are accepted only for explicitly trusted 127.0.0.1', () => {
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

  const notTrusted = createSender({
    getClient: () => client,
    isReady: () => true,
    getIdentity: () => ({ username: 'ProbeBot', server: '127.0.0.2:25565' })
  });
  assert.throws(() => notTrusted.sendOnce({
    name: 'custom_payload', payload: {}, bytesPerSecond: 20_000_000, packetsPerSecond: 1_000
  }), /Remote bandwidth is limited/);
  assert.equal(client.writes.length, 0);
  notTrusted.close();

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
  assert.equal(local.status().targetScope, 'trusted');
  local.close();

  assert.throws(() => createSender({
    env: { FILBOT_PACKET_LAB_TRUSTED_IPS: '127.0.0.2/24' }
  }), /exact IPv4\/IPv6 addresses and domain names/);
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
  const binaryLarge = normalizePacketSpec({
    name: 'custom_payload',
    payload: { data: { $bytesBase64: Buffer.alloc(3_000_000).toString('base64') } },
    bytesPerSecond: LOCAL_MAX_BYTES_PER_SECOND
  }, { isTrustedTarget: true });
  assert.equal(binaryLarge.payload.data.length, 3_000_000);
  assert.ok(binaryLarge.estimatedBytes < 3_001_000,
    'the packet estimate counts decoded binary bytes rather than Base64 expansion');
  assert.throws(() => normalizePacketSpec({
    name: 'custom_payload', payload: { data: { $bytesBase64: 'not valid!' } }
  }), /canonical Base64/);
  assert.ok(spec.estimatedBytes <= MAX_PACKET_BYTES);
  assert.throws(() => normalizePacketSpec({ name: '../raw', payload: {} }), /Packet name/);
  assert.throws(() => normalizePacketSpec({ name: 'custom_payload', payload: { value: 'x'.repeat(MAX_PACKET_BYTES + 1) } }), /20000000/);
  assert.throws(() => normalizePacketSpec({ name: 'custom_payload', payload: {}, bytesPerSecond: REMOTE_MAX_BYTES_PER_SECOND + 1 }), /Remote bandwidth is limited/);
});

test('packet flow records protocol serialization and local TCP write completion', async () => {
  const writes = [];
  const socket = {
    write(chunk, callback) {
      writes.push(Buffer.from(chunk));
      setImmediate(() => callback());
      return true;
    }
  };
  const client = createFakeClient();
  client.socket = socket;
  client.write = function write(name, payload) {
    this.writes.push({ name, payload });
    this.socket.write(Buffer.from('encoded-packet'), () => {});
  };
  const sender = createSender({ getClient: () => client, isReady: () => true });
  const result = sender.sendOnce({ name: 'custom_payload', payload: { channel: 'test:trace' } });
  assert.equal(result.flowId, 1);
  assert.equal(writes.length, 1);
  await new Promise(resolve => setImmediate(resolve));
  const flow = sender.status().packetFlows.at(-1);
  assert.equal(flow.status, 'local_write_complete');
  assert.ok(flow.events.some(event => event.label === 'Request received by bot runtime'));
  assert.ok(flow.events.some(event => event.label === 'Protocol serializer accepted packet'));
  assert.ok(flow.events.some(event => event.label === 'TCP write callback completed'));
  sender.close();
});

test('packet flow marks asynchronous socket write errors as failed', async () => {
  const socket = {
    write(_chunk, callback) {
      setImmediate(() => callback(new Error('simulated socket failure')));
      return true;
    }
  };
  const client = createFakeClient();
  client.socket = socket;
  client.write = function write() { this.socket.write(Buffer.from('encoded-packet'), () => {}); };
  const sender = createSender({ getClient: () => client, isReady: () => true });
  sender.sendOnce({ name: 'custom_payload', payload: {} });
  await new Promise(resolve => setImmediate(resolve));
  const flow = sender.status().packetFlows.at(-1);
  assert.equal(flow.status, 'failed');
  assert.ok(flow.events.some(event => event.status === 'failed' && /simulated socket failure/u.test(event.detail)));
  sender.close();
});

test('an asynchronous TCP write failure stops the active packet stream', async () => {
  const socket = {
    write(_chunk, callback) {
      setImmediate(() => callback(new Error('stream socket failure')));
      return true;
    }
  };
  const client = createFakeClient();
  client.socket = socket;
  client.write = function write() { this.socket.write(Buffer.from('encoded-packet'), () => {}); };
  const sender = createSender({ getClient: () => client, isReady: () => true });
  const result = sender.start({
    name: 'custom_payload', payload: {},
    bytesPerSecond: 1024, packetsPerSecond: 1,
    durationMs: 5000, maxTotalPackets: 10, maxTotalBytes: 65536
  });
  assert.equal(result.running, true);
  await new Promise(resolve => setImmediate(resolve));
  const status = sender.status();
  assert.equal(status.running, false);
  assert.equal(status.lastStream.stopReason, 'transport_error');
  assert.equal(status.packetFlows.at(-1).status, 'failed');
  sender.close();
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
  assert.throws(() => sender.sendOnce({ name: 'custom_payload', payload: {} }), /active Minecraft TCP\/login connection/);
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

test('reconnect-resilient streams pause offline and resume on the replacement Minecraft client', async () => {
  let client = createFakeClient('play');
  let ready = true;
  const sender = createSender({
    getClient: () => client,
    isReady: () => ready
  });
  const result = sender.start({
    name: 'custom_payload',
    payload: { channel: 'test:reconnect-resume' },
    bytesPerSecond: 8192,
    packetsPerSecond: 10,
    durationMs: 5_000,
    maxTotalPackets: 5,
    maxTotalBytes: 16_384,
    resumeOnReconnect: true
  });
  assert.equal(result.running, true);
  assert.equal(result.stream.state, 'running');
  assert.equal(result.stream.resumeOnReconnect, true);
  assert.equal(client.writes.length, 1);

  ready = false;
  client.ended = true;
  await new Promise(resolve => setTimeout(resolve, 180));
  const paused = sender.status();
  assert.equal(paused.running, true);
  assert.equal(paused.stream.state, 'waiting_for_reconnect');
  assert.equal(paused.stream.paused, true);
  assert.equal(paused.stream.sentPackets, 1);
  assert.equal(client.writes.length, 1);
  const pausedActiveElapsed = paused.stream.elapsedMs;

  await new Promise(resolve => setTimeout(resolve, 240));
  const stillPaused = sender.status();
  assert.equal(stillPaused.stream.state, 'waiting_for_reconnect');
  assert.equal(stillPaused.stream.sentPackets, 1);
  assert.ok(stillPaused.stream.elapsedMs <= pausedActiveElapsed + 40,
    'active stream duration must not be consumed while disconnected');

  const replacementClient = createFakeClient('play');
  client = replacementClient;
  ready = true;
  await new Promise(resolve => setTimeout(resolve, 260));
  const resumed = sender.status();
  assert.equal(resumed.stream.state, 'running');
  assert.equal(resumed.stream.paused, false);
  assert.ok(resumed.stream.sentPackets >= 2);
  assert.ok(replacementClient.writes.length >= 1);
  assert.ok(resumed.stream.reconnectWaitMs >= 300);
  assert.equal(resumed.stream.maxReconnectWaitMs, MAX_STREAM_RECONNECT_WAIT_MS);
  assert.equal(resumed.stream.maxTotalPackets, 5);
  assert.equal(resumed.stream.maxTotalBytes, 16_384);

  const stopped = sender.stop('test_complete');
  assert.equal(stopped.stopReason, 'test_complete');
  assert.equal(sender.status().running, false);
  sender.close();
});

test('reconnect-resilient streams are restricted to explicitly trusted targets', () => {
  assert.throws(() => normalizePacketSpec({
    name: 'custom_payload',
    payload: {},
    resumeOnReconnect: true
  }), /explicitly trusted target/);
});

test('packet stream starts immediately and can be stopped', () => {
  const client = createFakeClient();
  const sender = createSender({ getClient: () => client, isReady: () => true });
  const status = sender.start({
    name: 'custom_payload', payload: { channel: 'test:ping' },
    bytesPerSecond: 1024, packetsPerSecond: 1
  });
  assert.equal(status.running, true);
  assert.equal(status.stream.running, true);
  assert.equal(status.stream.state, 'running');
  assert.equal(status.stream.sentPackets, 1);
  assert.equal(client.writes.length, 1);
  const stopped = sender.stop();
  assert.equal(stopped.wasRunning, true);
  assert.equal(sender.status().running, false);
  assert.equal(sender.status().stream.stopReason, 'operator_stopped');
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


test('Packet Lab keeps remote limits and permits higher rate settings only after loopback allowlisting', () => {
  const payload = { data: 'x'.repeat(19_000_000) };
  const spec = normalizePacketSpec({
    name: 'custom_payload', payload,
    bytesPerSecond: LOCAL_MAX_BYTES_PER_SECOND,
    packetsPerSecond: REMOTE_MAX_PACKETS_PER_SECOND
  }, { isTrustedTarget: true });
  assert.ok(spec.estimatedBytes <= MAX_PACKET_BYTES);
  assert.equal(MAX_PACKET_BYTES, 20_000_000);
  assert.throws(() => normalizePacketSpec({
    name: 'custom_payload', payload: { data: 'x'.repeat(20_000_001) },
    bytesPerSecond: LOCAL_MAX_BYTES_PER_SECOND
  }, { isTrustedTarget: true }), /20000000 estimated bytes/);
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
  }, { isTrustedTarget: true });
  assert.equal(localStress.targetScope, 'trusted');
  assert.equal(localStress.bytesPerSecond, 20_000_000);
  assert.equal(localStress.packetsPerSecond, 1_000);
  assert.throws(() => normalizePacketSpec({
    name: 'custom_payload', payload: {}, bytesPerSecond: 20_000_001
  }, { isTrustedTarget: true }), /Trusted-target bandwidth/);
  assert.throws(() => normalizePacketSpec({
    name: 'custom_payload', payload: {}, packetsPerSecond: 1_001
  }, { isTrustedTarget: true }), /Trusted-target packet rate/);
  assert.throws(() => normalizePacketSpec({
    name: 'custom_payload', payload: {}, durationMs: MAX_STREAM_DURATION_MS + 1
  }), /1000–30000/);
});


test('preflight Packet Lab rejections are retained in recent packet activity', () => {
  const sender = createSender({ isReady: () => false });
  assert.throws(() => sender.sendOnce({ name: 'custom_payload', payload: {} }), /active Minecraft TCP\/login connection/u);
  let flow = sender.status().packetFlows.at(-1);
  assert.equal(flow.action, 'send');
  assert.equal(flow.status, 'rejected');
  assert.equal(flow.events[0].stage, 'validation');
  assert.match(flow.events[0].detail, /active Minecraft TCP\/login connection/u);

  assert.throws(() => sender.start({ name: 'custom_payload', payload: {} }), /active Minecraft TCP\/login connection/u);
  flow = sender.status().packetFlows.at(-1);
  assert.equal(flow.action, 'start');
  assert.equal(flow.status, 'rejected');
  assert.match(flow.events[0].detail, /active Minecraft TCP\/login connection/u);
  sender.close();
});


test('Packet Lab stream stop reason and final budgets are retained in the activity flow', () => {
  const client = createFakeClient();
  const sender = createSender({ getClient: () => client, isReady: () => true });
  const result = sender.start({
    name: 'custom_payload',
    payload: { channel: 'test:bulk', data: 'sample' },
    bytesPerSecond: 1024,
    packetsPerSecond: 1,
    durationMs: 5000,
    maxTotalPackets: 3,
    maxTotalBytes: 65536
  });
  assert.equal(result.running, true);
  sender.stop('operator_stopped');
  const flow = sender.status().packetFlows.at(-1);
  assert.equal(flow.action, 'start');
  assert.equal(flow.status, 'stream_stopped');
  const stopEvent = flow.events.at(-1);
  assert.equal(stopEvent.stage, 'stream_stop');
  assert.equal(stopEvent.status, 'done');
  assert.match(stopEvent.detail, /operator_stopped/u);
  assert.match(stopEvent.detail, /sent 1\/3 packets/u);
  sender.close();
});
