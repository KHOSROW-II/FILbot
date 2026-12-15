'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  splitInteger,
  normalizePacketPoolInput,
  createPacketWorkerPool,
  MAX_WORKERS,
  MAX_AGGREGATE_PACKETS_PER_SECOND,
  MAX_AGGREGATE_BYTES_PER_SECOND
} = require('../src/web/packet-worker-pool');

function setup(options = {}) {
  const ids = ['bot-000000000001', 'bot-000000000002', 'bot-000000000003'];
  const bots = ids.map((id, index) => ({
    id, primary: false, username: 'Worker' + (index + 1),
    config: { host: options.host || '127.0.0.1', port: options.port || 25565 },
    connected: true
  }));
  const states = new Map(ids.map((id, index) => [id, {
    targetScope: options.targetScope || 'trusted',
    identity: { username: 'Worker' + (index + 1), server: '127.0.0.1:' + (options.port || 25565) },
    connection: { tcpConnected: true, canSend: true, protocolState: 'play' },
    stream: null,
    lastStream: null
  }]));
  const calls = [];
  const pool = createPacketWorkerPool({
    env: { FILBOT_PACKET_LAB_TRUSTED_IPS: options.trustedIps || '127.0.0.1' },
    listBots: () => bots,
    getPacketStatus: async id => {
      if (options.statusFailure === id) throw new Error('status unavailable');
      const status = states.get(id);
      if (!status) throw new Error('missing status');
      return status;
    },
    sendPacket: async (id, action, payload = {}) => {
      calls.push({ id, action, payload });
      const status = states.get(id);
      if (action === 'packet:start') {
        if (options.startFailure === id) throw new Error('rejected by worker');
        status.stream = {
          running: true, sentPackets: 0, sentBytes: 0,
          maxTotalPackets: payload.maxTotalPackets,
          maxTotalBytes: payload.maxTotalBytes,
          packetsPerSecond: payload.packetsPerSecond,
          bytesPerSecond: payload.bytesPerSecond
        };
        return { running: true };
      }
      if (action === 'packet:stop') {
        if (status.stream) {
          status.lastStream = {
            sentPackets: status.stream.sentPackets,
            sentBytes: status.stream.sentBytes,
            stopReason: 'operator_stopped'
          };
          status.stream.running = false;
        }
        return { stopped: true };
      }
      throw new Error('unexpected action');
    }
  });
  return { pool, bots, states, calls, ids };
}

function validInput(ids, overrides = {}) {
  return {
    workerIds: ids.slice(0, 2),
    stage: 'play',
    name: 'custom_payload',
    payload: { channel: 'filbot:worker-pool-test' },
    bytesPerSecond: 1024,
    packetsPerSecond: 10,
    durationMs: 5000,
    maxTotalPackets: 101,
    maxTotalBytes: 4096,
    ...overrides
  };
}

test('integer budgets split exactly without multiplying aggregate limits', () => {
  assert.deepEqual(splitInteger(101, 2), [51, 50]);
  assert.deepEqual(splitInteger(1000, 4), [250, 250, 250, 250]);
  assert.deepEqual(splitInteger(7, 3), [3, 2, 2]);
});

test('worker pool input validates bounded worker count and aggregate ceilings', () => {
  const ids = ['bot-000000000001', 'bot-000000000002'];
  assert.equal(normalizePacketPoolInput(validInput(ids)).workerIds.length, 2);
  assert.throws(() => normalizePacketPoolInput(validInput(ids, { workerIds: [ids[0]] })), /between 2 and/);
  assert.throws(() => normalizePacketPoolInput(validInput(ids, { workerIds: [ids[0], ids[0]] })), /distinct/);
  assert.throws(() => normalizePacketPoolInput(validInput(ids, { workerIds: ids.concat('bot-000000000003', 'bot-000000000004', 'bot-000000000005') })), /between 2 and/);
  assert.throws(() => normalizePacketPoolInput(validInput(ids, { packetsPerSecond: MAX_AGGREGATE_PACKETS_PER_SECOND + 1 })), /Aggregate packet rate/);
  assert.throws(() => normalizePacketPoolInput(validInput(ids, { bytesPerSecond: MAX_AGGREGATE_BYTES_PER_SECOND + 1 })), /Aggregate bandwidth/);
  assert.throws(() => normalizePacketPoolInput(validInput(ids, { durationMs: 30001 })), /Duration/);
  assert.equal(MAX_WORKERS, 4);
});

test('pool starts only preconnected workers on the exact same 127.0.0.1 endpoint', async () => {
  const remote = setup({ host: 'mc.example.net' });
  await assert.rejects(remote.pool.start(validInput(remote.ids)), /exact IPv4 loopback/);
  assert.equal(remote.calls.length, 0);

  const differentPort = setup({ port: 25566 });
  differentPort.bots[1].config.port = 25567;
  await assert.rejects(differentPort.pool.start(validInput(differentPort.ids)), /same 127.0.0.1 port/);

  const untrusted = setup({ targetScope: 'remote' });
  await assert.rejects(untrusted.pool.start(validInput(untrusted.ids)), /FILBOT_PACKET_LAB_TRUSTED_IPS/);

  const globalOverride = setup({ trustedIps: '0.0.0.0' });
  await assert.rejects(globalOverride.pool.start(validInput(globalOverride.ids)), /0.0.0.0 all-target override/);

  const notReady = setup();
  notReady.states.get(notReady.ids[1]).connection.canSend = false;
  await assert.rejects(notReady.pool.start(validInput(notReady.ids)), /connected, identity-ready/);
});

test('pool apportions all rate and cumulative budgets across workers', async () => {
  const { pool, ids, calls } = setup();
  const result = await pool.start(validInput(ids));
  const starts = calls.filter(call => call.action === 'packet:start');
  assert.equal(starts.length, 2);
  assert.deepEqual(starts.map(call => call.payload.packetsPerSecond), [5, 5]);
  assert.deepEqual(starts.map(call => call.payload.bytesPerSecond), [512, 512]);
  assert.deepEqual(starts.map(call => call.payload.maxTotalPackets), [51, 50]);
  assert.deepEqual(starts.map(call => call.payload.maxTotalBytes), [2048, 2048]);
  assert.ok(starts.every(call => call.payload.resumeOnReconnect === false));
  assert.equal(result.running, true);
  assert.equal(result.activeWorkers, 2);
  assert.equal(result.limits.aggregatePacketsPerSecond, 10);
  assert.equal(result.limits.aggregateBytesPerSecond, 1024);
});

test('remaining connected worker continues after another worker disconnects', async () => {
  const { pool, ids, states } = setup();
  await pool.start(validInput(ids));
  states.get(ids[0]).stream.sentPackets = 7;
  states.get(ids[0]).stream.sentBytes = 700;
  states.get(ids[1]).stream.running = false;
  states.get(ids[1]).lastStream = { sentPackets: 4, sentBytes: 400 };
  const status = await pool.status();
  assert.equal(status.running, true);
  assert.equal(status.activeWorkers, 1);
  assert.equal(status.sentPackets, 11);
  assert.equal(status.sentBytes, 1100);
  assert.equal(status.workers[1].running, false);
});

test('emergency stop sends stop to every worker', async () => {
  const { pool, ids, calls } = setup();
  await pool.start(validInput(ids));
  const result = await pool.stop();
  assert.equal(result.stopped, true);
  assert.equal(result.wasRunning, true);
  assert.equal(calls.filter(call => call.action === 'packet:stop').length, 2);
  assert.equal(result.status.running, false);
  assert.equal((await pool.status()).state, 'stopped');
});

test('a partial start failure rolls back every worker stream', async () => {
  const { pool, ids, calls } = setup({ startFailure: 'bot-000000000002' });
  await assert.rejects(pool.start(validInput(ids)), /rolled back/);
  assert.equal(calls.filter(call => call.action === 'packet:stop').length, 2);
  assert.equal((await pool.status()).state, 'stopped');
});
