'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizePacketSpec, CustomPacketSender, MAX_BYTES_PER_SECOND, MAX_PACKET_BYTES
} = require('../src/web/custom-packet-sender');

function createFakeClient(state = 'play') {
  const writes = [];
  return { state, writes, write(name, payload) { writes.push({ name, payload }); } };
}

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
  assert.throws(() => normalizePacketSpec({ name: 'custom_payload', payload: { first: 'x'.repeat(1020), second: 'y'.repeat(1020) } }), /2048/);
  assert.throws(() => normalizePacketSpec({ name: 'custom_payload', payload: {}, bytesPerSecond: MAX_BYTES_PER_SECOND + 1 }), /128–8192/);
});

test('sender uses the protocol client and reports transmitted packet size', () => {
  const client = createFakeClient();
  const sender = new CustomPacketSender({ getClient: () => client, isReady: () => true });
  const result = sender.sendOnce({ name: 'custom_payload', payload: { channel: 'test:ping' }, bytesPerSecond: 1024 });
  assert.equal(client.writes.length, 1);
  assert.equal(client.writes[0].name, 'custom_payload');
  assert.equal(result.packet, 'custom_payload');
  assert.equal(sender.status().sentPackets, 1);
  sender.close();
});

test('sender applies a per-second packet cap', () => {
  const client = createFakeClient();
  const sender = new CustomPacketSender({ getClient: () => client, isReady: () => true });
  const config = { name: 'custom_payload', payload: { channel: 'test:ping' }, bytesPerSecond: 1024, packetsPerSecond: 1 };
  sender.sendOnce(config);
  assert.throws(() => sender.sendOnce(config), /rate limit/);
  assert.equal(client.writes.length, 1);
  sender.close();
});

test('sender refuses sends unless the bot is connected in play state', () => {
  const client = createFakeClient('login');
  const sender = new CustomPacketSender({ getClient: () => client, isReady: () => true });
  assert.throws(() => sender.sendOnce({ name: 'custom_payload', payload: {} }), /play state/);
  assert.equal(client.writes.length, 0);
  sender.close();
});

test('packet stream starts immediately and can be stopped', () => {
  const client = createFakeClient();
  const sender = new CustomPacketSender({ getClient: () => client, isReady: () => true });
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
  const sender = new CustomPacketSender({ getClient: () => client, isReady: () => true });
  for (let index = 0; index < 5; index += 1) {
    sender.sendOnce({ name: 'custom_payload', payload: {}, bytesPerSecond: 8192, packetsPerSecond: 5 });
  }
  assert.throws(() => sender.sendOnce({
    name: 'custom_payload', payload: {}, bytesPerSecond: 128, packetsPerSecond: 1
  }), /rate limit/);
  assert.equal(client.writes.length, 5);
  sender.close();
});
