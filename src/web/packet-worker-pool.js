'use strict';

const MAX_WORKERS = 4;
const LOOPBACK_HOST = '127.0.0.1';
const MAX_AGGREGATE_BYTES_PER_SECOND = 2_000_000;
const MAX_AGGREGATE_PACKETS_PER_SECOND = 80;
const MAX_STREAM_DURATION_MS = 30_000;
const MAX_AGGREGATE_TOTAL_PACKETS = 2_000;
const MAX_AGGREGATE_TOTAL_BYTES = 8 * 1024 * 1024;
const MIN_BYTES_PER_WORKER = 128;
const MIN_TOTAL_BYTES_PER_WORKER = 1024;

function splitInteger(total, parts) {
  const base = Math.floor(total / parts);
  const remainder = total % parts;
  return Array.from({ length: parts }, (_, index) => base + (index < remainder ? 1 : 0));
}

function integerInRange(value, min, max, label) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new RangeError(label + ' must be an integer between ' + min + ' and ' + max);
  }
  return number;
}

function normalizePacketPoolInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Worker pool configuration must be an object');
  }
  const workerIds = input.workerIds;
  if (!Array.isArray(workerIds) || workerIds.length < 2 || workerIds.length > MAX_WORKERS ||
      workerIds.some(id => typeof id !== 'string' || !/^bot-[a-f0-9]{12}$/u.test(id)) ||
      new Set(workerIds).size !== workerIds.length) {
    throw new TypeError('Select between 2 and ' + MAX_WORKERS + ' distinct Bot Fleet sessions');
  }
  const workerCount = workerIds.length;
  const stage = String(input.stage || 'auto').toLowerCase();
  if (!['auto', 'login', 'configuration', 'play'].includes(stage)) {
    throw new TypeError('Unsupported protocol stage');
  }
  const name = String(input.name || '').trim();
  if (!/^[a-z0-9_]{1,64}$/iu.test(name)) throw new TypeError('Packet name is invalid');
  const payload = input.payload === undefined ? {} : input.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TypeError('Packet body must be a JSON object');
  }

  const bytesPerSecond = integerInRange(input.bytesPerSecond, workerCount * MIN_BYTES_PER_WORKER,
    MAX_AGGREGATE_BYTES_PER_SECOND, 'Aggregate bandwidth');
  const packetsPerSecond = integerInRange(input.packetsPerSecond, workerCount,
    MAX_AGGREGATE_PACKETS_PER_SECOND, 'Aggregate packet rate');
  const durationMs = integerInRange(input.durationMs, 1_000, MAX_STREAM_DURATION_MS, 'Duration');
  const maxTotalPackets = integerInRange(input.maxTotalPackets, workerCount,
    MAX_AGGREGATE_TOTAL_PACKETS, 'Aggregate packet budget');
  const maxTotalBytes = integerInRange(input.maxTotalBytes, workerCount * MIN_TOTAL_BYTES_PER_WORKER,
    MAX_AGGREGATE_TOTAL_BYTES, 'Aggregate byte budget');

  return {
    workerIds: workerIds.slice(),
    stage,
    name,
    payload,
    bytesPerSecond,
    packetsPerSecond,
    durationMs,
    maxTotalPackets,
    maxTotalBytes
  };
}

function createPacketWorkerPool(options = {}) {
  if (typeof options.listBots !== 'function' ||
      typeof options.getPacketStatus !== 'function' ||
      typeof options.sendPacket !== 'function') {
    throw new TypeError('Packet Worker Pool requires Bot Fleet list, status and send functions');
  }

  const env = options.env || process.env;
  const explicitlyTrustsLoopback = () => {
    const raw = String(env.FILBOT_PACKET_LAB_TRUSTED_IPS || '').trim();
    if (!raw) return false;
    const entries = raw.split(',').map(value => value.trim());
    return entries.includes(LOOPBACK_HOST) && !entries.includes('0.0.0.0');
  };

  let current = null;
  let previous = null;
  let starting = false;

  function idleStatus() {
    return {
      enabled: true,
      state: 'idle',
      running: false,
      target: null,
      workerCount: 0,
      workers: [],
      sentPackets: 0,
      sentBytes: 0,
      limits: null
    };
  }

  async function collectStatus(pool) {
    const workers = await Promise.all(pool.workerIds.map(async id => {
      try {
        const status = await options.getPacketStatus(id);
        const stream = status && status.stream ? status.stream : null;
        const lastStream = status && status.lastStream ? status.lastStream : null;
        const counters = stream && stream.running ? stream : (lastStream || stream || {});
        return {
          id,
          username: status && status.identity && status.identity.username || null,
          connected: Boolean(status && status.connection && status.connection.tcpConnected),
          protocolState: status && status.connection && status.connection.protocolState || 'unknown',
          running: Boolean(stream && stream.running),
          sentPackets: Number.isSafeInteger(counters.sentPackets) ? counters.sentPackets : 0,
          sentBytes: Number.isSafeInteger(counters.sentBytes) ? counters.sentBytes : 0,
          error: status && status.lastError ? String(status.lastError).slice(0, 180) : null
        };
      } catch (error) {
        return { id, username: null, connected: false, protocolState: 'unavailable',
          running: false, sentPackets: 0, sentBytes: 0,
          error: String(error && error.message || 'Worker status unavailable').slice(0, 180) };
      }
    }));

    const runningWorkers = workers.filter(worker => worker.running).length;
    const sentPackets = workers.reduce((total, worker) => total + worker.sentPackets, 0);
    const sentBytes = workers.reduce((total, worker) => total + worker.sentBytes, 0);
    let state = pool.stoppedAt ? 'stopped' : runningWorkers ? 'running' : 'completed';
    const result = {
      enabled: true,
      id: pool.id,
      state,
      running: runningWorkers > 0 && !pool.stoppedAt,
      target: pool.target,
      workerCount: pool.workerIds.length,
      activeWorkers: runningWorkers,
      workers,
      sentPackets,
      sentBytes,
      startedAt: pool.startedAt,
      stoppedAt: pool.stoppedAt || null,
      limits: { ...pool.limits }
    };
    if (!result.running && !pool.stoppedAt) {
      pool.completedAt = pool.completedAt || new Date().toISOString();
      result.completedAt = pool.completedAt;
    }
    pool.lastStatus = result;
    return result;
  }

  function selectedBots(workerIds) {
    const allBots = options.listBots();
    const byId = new Map(allBots.map(bot => [bot.id, bot]));
    const selected = workerIds.map(id => byId.get(id));
    if (selected.some(bot => !bot || bot.primary === true || !bot.config)) {
      throw new Error('Worker Pool can use only existing non-primary Bot Fleet sessions');
    }
    for (const bot of selected) {
      if (bot.config.host !== LOOPBACK_HOST) {
        throw new Error('Packet Worker Pool is restricted to the exact IPv4 loopback address 127.0.0.1');
      }
      if (!Number.isInteger(bot.config.port) || bot.config.port < 1 || bot.config.port > 65535) {
        throw new Error('Worker session has an invalid server port');
      }
    }
    const ports = new Set(selected.map(bot => bot.config.port));
    if (ports.size !== 1) throw new Error('All workers must connect to the same 127.0.0.1 port');
    return selected;
  }

  async function start(input) {
    if (starting) throw new Error('A Worker Pool start request is already in progress');
    starting = true;
    try {
      if (current) {
        const existing = await collectStatus(current);
        if (existing.running) throw new Error('A Packet Worker Pool is already running; stop it first');
        previous = existing;
        current = null;
      }

      const spec = normalizePacketPoolInput(input);
      if (!explicitlyTrustsLoopback()) {
        throw new Error('Set FILBOT_PACKET_LAB_TRUSTED_IPS=127.0.0.1 explicitly; the 0.0.0.0 all-target override is not accepted');
      }
      const bots = selectedBots(spec.workerIds);
      const target = LOOPBACK_HOST + ':' + bots[0].config.port;
      const states = await Promise.all(bots.map(async bot => {
        const status = await options.getPacketStatus(bot.id);
        if (!status || status.targetScope !== 'trusted') {
          throw new Error('Add 127.0.0.1 to FILBOT_PACKET_LAB_TRUSTED_IPS before starting a Worker Pool');
        }
        if (!status.connection || status.connection.canSend !== true || !status.connection.tcpConnected) {
          throw new Error('Every selected worker must have a connected, identity-ready Minecraft session');
        }
        if (!status.identity || status.identity.server !== target ||
            status.identity.username !== bot.username) {
          throw new Error('Worker identity does not match the selected 127.0.0.1 target');
        }
        const protocolState = status.connection.protocolState;
        if (!['login', 'configuration', 'play'].includes(protocolState)) {
          throw new Error('A selected worker is not in a send-capable protocol state');
        }
        if (spec.stage !== 'auto' && spec.stage !== protocolState) {
          throw new Error('All workers must be in the requested protocol stage');
        }
        return protocolState;
      }));
      if (new Set(states).size !== 1) {
        throw new Error('All workers must be in the same live Minecraft protocol stage');
      }

      const count = spec.workerIds.length;
      const perWorker = {
        bytesPerSecond: splitInteger(spec.bytesPerSecond, count),
        packetsPerSecond: splitInteger(spec.packetsPerSecond, count),
        maxTotalPackets: splitInteger(spec.maxTotalPackets, count),
        maxTotalBytes: splitInteger(spec.maxTotalBytes, count)
      };
      if (perWorker.bytesPerSecond.some(value => value < MIN_BYTES_PER_WORKER) ||
          perWorker.packetsPerSecond.some(value => value < 1) ||
          perWorker.maxTotalPackets.some(value => value < 1) ||
          perWorker.maxTotalBytes.some(value => value < MIN_TOTAL_BYTES_PER_WORKER)) {
        throw new RangeError('Aggregate budgets are too small for the selected worker count');
      }

      const pool = {
        id: 'pool-' + Date.now().toString(36),
        workerIds: spec.workerIds,
        target,
        startedAt: new Date().toISOString(),
        stoppedAt: null,
        completedAt: null,
        limits: {
          durationMs: spec.durationMs,
          aggregateBytesPerSecond: spec.bytesPerSecond,
          aggregatePacketsPerSecond: spec.packetsPerSecond,
          aggregateMaxTotalPackets: spec.maxTotalPackets,
          aggregateMaxTotalBytes: spec.maxTotalBytes,
          maxWorkers: MAX_WORKERS
        }
      };
      current = pool;

      const starts = bots.map((bot, index) => options.sendPacket(bot.id, 'packet:start', {
        stage: spec.stage,
        name: spec.name,
        payload: spec.payload,
        bytesPerSecond: perWorker.bytesPerSecond[index],
        packetsPerSecond: perWorker.packetsPerSecond[index],
        durationMs: spec.durationMs,
        maxTotalPackets: perWorker.maxTotalPackets[index],
        maxTotalBytes: perWorker.maxTotalBytes[index],
        resumeOnReconnect: false
      }));
      const results = await Promise.allSettled(starts);
      const failure = results.find(result => result.status === 'rejected');
      if (failure) {
        await Promise.allSettled(spec.workerIds.map(id => options.sendPacket(id, 'packet:stop')));
        current.stoppedAt = new Date().toISOString();
        previous = await collectStatus(current);
        current = null;
        throw new Error('Worker Pool start was rolled back because a worker rejected the stream: ' +
          String(failure.reason && failure.reason.message || failure.reason).slice(0, 180));
      }
      return collectStatus(pool);
    } finally {
      starting = false;
    }
  }

  async function stop() {
    if (!current) return { stopped: true, wasRunning: false, status: previous || idleStatus() };
    const pool = current;
    const before = await collectStatus(pool);
    const results = await Promise.allSettled(pool.workerIds.map(id => options.sendPacket(id, 'packet:stop')));
    pool.stoppedAt = new Date().toISOString();
    const status = await collectStatus(pool);
    previous = status;
    const failures = results.filter(result => result.status === 'rejected').length;
    current = null;
    return { stopped: true, wasRunning: before.running, stopFailures: failures, status };
  }

  async function status() {
    if (!current) return previous || idleStatus();
    return collectStatus(current);
  }

  return Object.freeze({ start, stop, status });
}

module.exports = {
  MAX_WORKERS,
  LOOPBACK_HOST,
  MAX_AGGREGATE_BYTES_PER_SECOND,
  MAX_AGGREGATE_PACKETS_PER_SECOND,
  MAX_STREAM_DURATION_MS,
  MAX_AGGREGATE_TOTAL_PACKETS,
  MAX_AGGREGATE_TOTAL_BYTES,
  splitInteger,
  normalizePacketPoolInput,
  createPacketWorkerPool
};
