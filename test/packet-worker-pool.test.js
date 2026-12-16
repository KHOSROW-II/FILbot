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
  const host = options.host || '127.0.0.1';
  const port = options.port || 25565;
  const extraIds = ['bot-000000000001', 'bot-000000000002', 'bot-000000000003'];
  const ids = options.includePrimary ? ['primary', ...extraIds] : extraIds;
  const bots = ids.map((id, index) => {
    const primary = id === 'primary';
    const username = primary ? 'MainWorker' : 'Worker' + (index + (options.includePrimary ? 0 : 1));
    return {
      id, primary, username,
      config: { host, port },
      connected: true
    };
  });
  const states = new Map(bots.map(bot => [bot.id, {
    targetScope: options.targetScope || 'trusted',
    identity: { username: bot.username, server: host + ':' + port },
    connection: { tcpConnected: true, canSend: true, protocolState: 'play' },
    stream: null,
    lastStream: null
  }]));
  const calls = [];
  const pool = createPacketWorkerPool({
    env: { FILBOT_PACKET_LAB_TRUSTED_IPS: options.trustedIps || host },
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

test('pool accepts explicitly trusted non-loopback hosts but rejects untrusted or wildcard destinations', async () => {
  const remote = setup({ host: 'mc.example.net', trustedIps: 'mc.example.net' });
  const remoteResult = await remote.pool.start(validInput(remote.ids));
  assert.equal(remoteResult.target, 'mc.example.net:25565');
  assert.equal(remoteResult.running, true);

  const ipv6 = setup({ host: '2001:db8::1', trustedIps: '2001:db8::1' });
  const ipv6Result = await ipv6.pool.start(validInput(ipv6.ids));
  assert.equal(ipv6Result.target, '[2001:db8::1]:25565');

  const differentPort = setup({ port: 25566 });
  differentPort.bots[1].config.port = 25567;
  await assert.rejects(differentPort.pool.start(validInput(differentPort.ids)), /same server port/);

  const untrusted = setup({ host: 'mc.example.net', trustedIps: 'other.example.net', targetScope: 'remote' });
  await assert.rejects(untrusted.pool.start(validInput(untrusted.ids)), /exact target host mc\.example\.net/);

  const globalOverride = setup({ trustedIps: '0.0.0.0' });
  await assert.rejects(globalOverride.pool.start(validInput(globalOverride.ids)), /wildcard trust-all entries/);

  const wildcardTarget = setup({ host: '0.0.0.0', trustedIps: '0.0.0.0' });
  await assert.rejects(wildcardTarget.pool.start(validInput(wildcardTarget.ids)), /concrete destination/);

  const notReady = setup();
  notReady.states.get(notReady.ids[1]).connection.canSend = false;
  await assert.rejects(notReady.pool.start(validInput(notReady.ids)), /connected, identity-ready/);
});

test('primary process can be one of the coordinated workers', async () => {
  const { pool, ids, calls } = setup({ includePrimary: true });
  assert.equal(ids[0], 'primary');
  const result = await pool.start(validInput(ids));
  assert.equal(result.workerCount, 2);
  assert.deepEqual(calls.filter(call => call.action === 'packet:start').map(call => call.id),
    ['primary', 'bot-000000000001']);
});

test('packet-size preflight reports the minimum per-worker bandwidth and byte budget', async () => {
  const { pool, ids } = setup();
  const oversizedForWorkerRate = validInput(ids, {
    payload: { data: 'x'.repeat(600) },
    bytesPerSecond: 1024
  });
  await assert.rejects(pool.start(oversizedForWorkerRate), /Increase aggregate bytes\/sec to at least/);

  const oversizedForWorkerBudget = validInput(ids, {
    payload: { data: 'x'.repeat(2200) },
    bytesPerSecond: 10000,
    maxTotalBytes: 4096
  });
  await assert.rejects(pool.start(oversizedForWorkerBudget), /increase the aggregate total byte budget/);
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
