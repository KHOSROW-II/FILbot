'use strict';

const MAX_WORKERS = 5;
const DEFAULTS = Object.freeze({
  workerCount: 5,
  handoffCount: 20,
  connectionLeaseMs: 1_000,
  baseConnectLatencyMs: 120,
  jitterMs: 35,
  safetyMarginMs: 20,
  producerPacketsPerSecond: 20,
  packetsPerLease: 25,
  seed: 42
});

const WORKER_STATES = Object.freeze({
  IDLE: 'IDLE',
  PREPARING: 'PREPARING',
  READY: 'READY',
  ACTIVE: 'ACTIVE',
  DRAINING: 'DRAINING'
});

function integerOption(value, name, min, max) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    throw new RangeError(name + ' must be an integer between ' + min + ' and ' + max);
  }
  return number;
}

function normalizeOptions(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Simulation options must be an object');
  }
  const value = { ...DEFAULTS, ...input };
  return {
    workerCount: integerOption(value.workerCount, 'workerCount', 1, MAX_WORKERS),
    handoffCount: integerOption(value.handoffCount, 'handoffCount', 1, 10_000),
    connectionLeaseMs: integerOption(value.connectionLeaseMs, 'connectionLeaseMs', 10, 3_600_000),
    baseConnectLatencyMs: integerOption(value.baseConnectLatencyMs, 'baseConnectLatencyMs', 1, 3_600_000),
    jitterMs: integerOption(value.jitterMs, 'jitterMs', 0, 3_600_000),
    safetyMarginMs: integerOption(value.safetyMarginMs, 'safetyMarginMs', 0, 60_000),
    producerPacketsPerSecond: integerOption(value.producerPacketsPerSecond, 'producerPacketsPerSecond', 0, 1_000_000),
    packetsPerLease: integerOption(value.packetsPerLease, 'packetsPerLease', 0, 100_000),
    seed: integerOption(value.seed, 'seed', 0, 0x7fffffff)
  };
}

class AdaptiveLatencyEstimator {
  constructor({ alpha = 0.25, windowSize = 64, safetyMarginMs = 20 } = {}) {
    if (!Number.isFinite(alpha) || alpha <= 0 || alpha > 1) throw new RangeError('alpha must be in (0, 1]');
    if (!Number.isInteger(windowSize) || windowSize < 1) throw new RangeError('windowSize must be a positive integer');
    if (!Number.isFinite(safetyMarginMs) || safetyMarginMs < 0) throw new RangeError('safetyMarginMs must be non-negative');
    this.alpha = alpha;
    this.windowSize = windowSize;
    this.safetyMarginMs = safetyMarginMs;
    this.samples = [];
    this.ewmaMs = null;
  }

  observe(latencyMs) {
    if (!Number.isFinite(latencyMs) || latencyMs < 0) throw new RangeError('Connection latency sample must be a non-negative number');
    const sample = Math.max(0, latencyMs);
    this.samples.push(sample);
    if (this.samples.length > this.windowSize) this.samples.shift();
    this.ewmaMs = this.ewmaMs === null
      ? sample
      : this.alpha * sample + (1 - this.alpha) * this.ewmaMs;
    return this.snapshot();
  }

  snapshot() {
    const sorted = [...this.samples].sort((a, b) => a - b);
    const percentile = p => sorted.length
      ? sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]
      : 0;
    const meanAbsoluteDeviation = sorted.length && this.ewmaMs !== null
      ? sorted.reduce((total, sample) => total + Math.abs(sample - this.ewmaMs), 0) / sorted.length
      : 0;
    const p95Ms = percentile(0.95);
    const jitterEstimateMs = meanAbsoluteDeviation;
    const predictedConnectMs = Math.max(p95Ms, (this.ewmaMs || 0) + 2 * jitterEstimateMs);
    return {
      sampleCount: sorted.length,
      ewmaMs: this.ewmaMs === null ? null : round(this.ewmaMs),
      p95Ms: round(p95Ms),
      jitterEstimateMs: round(jitterEstimateMs),
      recommendedPrewarmMs: Math.ceil(predictedConnectMs + this.safetyMarginMs)
    };
  }
}

function round(value) {
  return Math.round(value * 100) / 100;
}

function createRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function simulateWorkerHandoff(input = {}) {
  const options = normalizeOptions(input);
  const random = createRandom(options.seed);
  const estimator = new AdaptiveLatencyEstimator({ safetyMarginMs: options.safetyMarginMs });
  // Synthetic baseline only: this module never opens a socket or probes live RTT.
  estimator.observe(options.baseConnectLatencyMs);
  const workers = Array.from({ length: options.workerCount }, (_, index) => ({
    id: index + 1,
    state: WORKER_STATES.IDLE,
    readyAtMs: null,
    connectLatencyMs: null,
    lastEpoch: 0
  }));
  const events = [];
  const handoffs = [];
  let nowMs = 0;
  let epoch = 1;
  let activeWorker = workers[0];
  let nextWorkerCursor = 1 % workers.length;
  let lastProducedSequence = 0;
  let lastAcknowledgedSequence = 0;
  let pendingPackets = 0;
  let generatedDuringGaps = 0;
  let acknowledgedAfterHandoff = 0;
  let totalDowntimeMs = 0;
  let previousActiveStartedAt = 0;

  const addEvent = (type, atMs, details = {}) => {
    events.push({ type, atMs: round(atMs), ...details });
  };

  const latencySample = () => {
    const spread = options.jitterMs;
    const delta = spread === 0 ? 0 : Math.round((random() * 2 - 1) * spread);
    return Math.max(1, options.baseConnectLatencyMs + delta);
  };

  const startPreparing = (worker, atMs, reason) => {
    if (!worker || worker.state !== WORKER_STATES.IDLE) return false;
    const latency = latencySample();
    worker.state = WORKER_STATES.PREPARING;
    worker.connectLatencyMs = latency;
    worker.readyAtMs = atMs + latency;
    addEvent('worker_preparing', atMs, {
      workerId: worker.id,
      reason,
      expectedReadyAtMs: round(worker.readyAtMs),
      sampledConnectLatencyMs: latency
    });
    return true;
  };

  const advancePreparations = untilMs => {
    for (const worker of workers) {
      if (worker.state === WORKER_STATES.PREPARING && worker.readyAtMs <= untilMs) {
        worker.state = WORKER_STATES.READY;
        estimator.observe(worker.connectLatencyMs);
        addEvent('worker_ready', worker.readyAtMs, {
          workerId: worker.id,
          observedConnectLatencyMs: worker.connectLatencyMs,
          estimator: estimator.snapshot()
        });
      }
    }
  };

  const nextCandidate = () => {
    const ready = workers.filter(worker => worker.state === WORKER_STATES.READY)
      .sort((a, b) => a.readyAtMs - b.readyAtMs || a.id - b.id);
    if (ready.length) return ready[0];
    const preparing = workers.filter(worker => worker.state === WORKER_STATES.PREPARING)
      .sort((a, b) => a.readyAtMs - b.readyAtMs || a.id - b.id);
    if (preparing.length) return preparing[0];
    const idle = workers.filter(worker => worker.state === WORKER_STATES.IDLE);
    if (idle.length) {
      const chosen = idle[nextWorkerCursor % idle.length];
      nextWorkerCursor = (nextWorkerCursor + 1) % Math.max(1, idle.length);
      startPreparing(chosen, nowMs, 'standby_pool_replenishment');
      return chosen;
    }
    return null;
  };

  const produceAndAcknowledge = (count, worker, phase) => {
    const first = lastProducedSequence + 1;
    if (pendingPackets > 0) {
      const pendingFirst = lastAcknowledgedSequence + 1;
      lastAcknowledgedSequence += pendingPackets;
      acknowledgedAfterHandoff += pendingPackets;
      addEvent('queued_packets_flushed', nowMs, {
        workerId: worker.id,
        epoch,
        firstSequence: pendingFirst,
        lastSequence: lastAcknowledgedSequence,
        packetCount: pendingPackets
      });
      pendingPackets = 0;
    }
    if (count <= 0) return;
    lastProducedSequence += count;
    if (first !== lastAcknowledgedSequence + 1) {
      throw new Error('Sequence continuity invariant failed before acknowledgement');
    }
    lastAcknowledgedSequence = lastProducedSequence;
    addEvent('packets_acknowledged', nowMs, {
      workerId: worker.id,
      epoch,
      phase,
      firstSequence: first,
      lastSequence: lastProducedSequence,
      packetCount: count
    });
  };

  activeWorker.state = WORKER_STATES.ACTIVE;
  activeWorker.lastEpoch = epoch;
  addEvent('worker_active', 0, { workerId: activeWorker.id, epoch, initial: true });
  produceAndAcknowledge(options.packetsPerLease, activeWorker, 'initial_active_lease');

  const firstDeadline = options.connectionLeaseMs;
  const initialLeadMs = estimator.snapshot().recommendedPrewarmMs;
  const initialPrewarmAt = Math.max(0, firstDeadline - initialLeadMs);
  for (const worker of workers.slice(1)) startPreparing(worker, initialPrewarmAt, 'adaptive_pre-warm');

  for (let handoffIndex = 0; handoffIndex < options.handoffCount; handoffIndex += 1) {
    const plannedDisconnectAt = previousActiveStartedAt + options.connectionLeaseMs;
    advancePreparations(plannedDisconnectAt);
    nowMs = plannedDisconnectAt;
    const oldWorker = activeWorker;
    if (!oldWorker || oldWorker.state !== WORKER_STATES.ACTIVE) throw new Error('No active worker at handoff boundary');
    oldWorker.state = WORKER_STATES.DRAINING;
    addEvent('owner_disconnected', nowMs, { workerId: oldWorker.id, epoch });
    activeWorker = null;
    oldWorker.state = WORKER_STATES.IDLE;
    oldWorker.readyAtMs = null;
    oldWorker.connectLatencyMs = null;
    startPreparing(oldWorker, nowMs, 'owner_reconnect_pool_replenishment');

    const candidate = nextCandidate();
    if (!candidate) throw new Error('No worker can be prepared for handoff');
    const readyAt = candidate.state === WORKER_STATES.READY ? nowMs : candidate.readyAtMs;
    const outageMs = Math.max(0, readyAt - nowMs);
    if (outageMs > 0) {
      const gapPackets = Math.floor(outageMs * options.producerPacketsPerSecond / 1000);
      if (gapPackets > 0) {
        const firstQueued = lastProducedSequence + 1;
        lastProducedSequence += gapPackets;
        pendingPackets += gapPackets;
        generatedDuringGaps += gapPackets;
        addEvent('packets_queued_during_gap', nowMs, {
          firstSequence: firstQueued,
          lastSequence: lastProducedSequence,
          packetCount: gapPackets,
          gapDurationMs: round(outageMs)
        });
      }
      totalDowntimeMs += outageMs;
      nowMs = readyAt;
      advancePreparations(nowMs);
    }

    if (candidate.state !== WORKER_STATES.READY) {
      throw new Error('Worker ' + candidate.id + ' did not become ready at its modeled readiness time');
    }
    candidate.state = WORKER_STATES.ACTIVE;
    epoch += 1;
    candidate.lastEpoch = epoch;
    activeWorker = candidate;
    previousActiveStartedAt = nowMs;
    addEvent('ownership_transferred', nowMs, {
      fromWorkerId: oldWorker.id,
      toWorkerId: candidate.id,
      epoch,
      gapMs: round(outageMs),
      resumeAfterSequence: lastAcknowledgedSequence,
      nextSequence: lastAcknowledgedSequence + 1
    });
    handoffs.push({
      index: handoffIndex + 1,
      epoch,
      fromWorkerId: oldWorker.id,
      toWorkerId: candidate.id,
      plannedAtMs: round(plannedDisconnectAt),
      completedAtMs: round(nowMs),
      gapMs: round(outageMs),
      seamless: outageMs === 0,
      prewarmEstimateMs: estimator.snapshot().recommendedPrewarmMs
    });
    produceAndAcknowledge(options.packetsPerLease, activeWorker, 'active_lease');
  }

  const estimatorSnapshot = estimator.snapshot();
  const totalProducedPackets = lastProducedSequence;
  const totalAcknowledgedPackets = lastAcknowledgedSequence;
  const missingPackets = Math.max(0, totalProducedPackets - totalAcknowledgedPackets - pendingPackets);
  const duplicatePackets = 0;
  const continuityVerified = missingPackets === 0 && duplicatePackets === 0 && pendingPackets === 0 &&
    totalAcknowledgedPackets === totalProducedPackets;
  const downtimeCount = handoffs.filter(item => item.gapMs > 0).length;

  return {
    mode: 'offline_simulation',
    networkConnectionsOpened: 0,
    networkPacketsSent: 0,
    options,
    summary: {
      configuredWorkers: options.workerCount,
      handoffsCompleted: handoffs.length,
      seamlessHandoffs: handoffs.length - downtimeCount,
      handoffsWithDowntime: downtimeCount,
      totalDowntimeMs: round(totalDowntimeMs),
      averageDowntimeMs: round(handoffs.length ? totalDowntimeMs / handoffs.length : 0),
      totalSimulatedTimeMs: round(nowMs),
      observedConnectLatency: estimatorSnapshot,
      generatedPackets: totalProducedPackets,
      acknowledgedPackets: totalAcknowledgedPackets,
      queuedPacketsAtEnd: pendingPackets,
      packetsGeneratedDuringGaps: generatedDuringGaps,
      packetsAcknowledgedAfterHandoff: acknowledgedAfterHandoff,
      missingPackets,
      duplicatePackets,
      sequenceContinuityVerified: continuityVerified
    },
    finalWorkers: workers.map(worker => ({
      id: worker.id,
      state: worker.state,
      readyAtMs: worker.readyAtMs === null ? null : round(worker.readyAtMs),
      lastEpoch: worker.lastEpoch
    })),
    handoffs,
    events
  };
}

module.exports = {
  MAX_WORKERS,
  DEFAULTS,
  WORKER_STATES,
  AdaptiveLatencyEstimator,
  normalizeOptions,
  simulateWorkerHandoff
};
