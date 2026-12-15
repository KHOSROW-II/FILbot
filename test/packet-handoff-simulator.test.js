'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_WORKERS,
  WORKER_STATES,
  AdaptiveLatencyEstimator,
  normalizeOptions,
  simulateWorkerHandoff
} = require('../src/web/packet-handoff-simulator');


test('latency estimator tracks EWMA, p95, jitter and adaptive prewarm lead', () => {
  const estimator = new AdaptiveLatencyEstimator({ alpha: 0.5, safetyMarginMs: 10 });
  estimator.observe(100);
  estimator.observe(200);
  const result = estimator.snapshot();
  assert.equal(result.sampleCount, 2);
  assert.equal(result.ewmaMs, 150);
  assert.equal(result.p95Ms, 200);
  assert.equal(result.jitterEstimateMs, 50);
  assert.equal(result.recommendedPrewarmMs, 260);
});

test('simulator enforces the requested five-worker ceiling and validates scenario values', () => {
  assert.equal(MAX_WORKERS, 5);
  assert.equal(normalizeOptions({ workerCount: 5 }).workerCount, 5);
  assert.throws(() => normalizeOptions({ workerCount: 6 }), /workerCount/);
  assert.throws(() => normalizeOptions({ connectionLeaseMs: 0 }), /connectionLeaseMs/);
});

test('five virtual workers pre-warm in parallel and hand off without gaps under a stable profile', () => {
  const report = simulateWorkerHandoff({
    workerCount: 5,
    handoffCount: 12,
    connectionLeaseMs: 1_000,
    baseConnectLatencyMs: 120,
    jitterMs: 15,
    safetyMarginMs: 25,
    producerPacketsPerSecond: 20,
    packetsPerLease: 10,
    seed: 7
  });
  assert.equal(report.mode, 'offline_simulation');
  assert.equal(report.networkConnectionsOpened, 0);
  assert.equal(report.networkPacketsSent, 0);
  assert.equal(report.summary.handoffsCompleted, 12);
  assert.equal(report.summary.handoffsWithDowntime, 0);
  assert.equal(report.summary.totalDowntimeMs, 0);
  assert.equal(report.handoffs.every(item => item.seamless), true);
  assert.equal(report.summary.sequenceContinuityVerified, true);
  assert.equal(report.summary.generatedPackets, report.summary.acknowledgedPackets);
  assert.equal(report.summary.missingPackets, 0);
  assert.equal(report.summary.duplicatePackets, 0);
});

test('single-worker scenario records reconnect downtime and queues produced sequences', () => {
  const report = simulateWorkerHandoff({
    workerCount: 1,
    handoffCount: 3,
    connectionLeaseMs: 100,
    baseConnectLatencyMs: 80,
    jitterMs: 0,
    producerPacketsPerSecond: 100,
    packetsPerLease: 4,
    seed: 1
  });
  assert.equal(report.summary.handoffsCompleted, 3);
  assert.equal(report.summary.handoffsWithDowntime, 3);
  assert.equal(report.summary.totalDowntimeMs, 240);
  assert.equal(report.summary.packetsGeneratedDuringGaps, 24);
  assert.equal(report.summary.sequenceContinuityVerified, true);
  assert.equal(report.summary.queuedPacketsAtEnd, 0);
  assert.ok(report.events.some(event => event.type === 'packets_queued_during_gap'));
  assert.ok(report.events.some(event => event.type === 'queued_packets_flushed'));
});

test('high and fluctuating modeled latency increases pre-warm lead and may expose downtime', () => {
  const lowLatency = simulateWorkerHandoff({
    workerCount: 2, handoffCount: 2, connectionLeaseMs: 500,
    baseConnectLatencyMs: 40, jitterMs: 5, safetyMarginMs: 10, seed: 9
  });
  const highLatency = simulateWorkerHandoff({
    workerCount: 2, handoffCount: 2, connectionLeaseMs: 500,
    baseConnectLatencyMs: 800, jitterMs: 100, safetyMarginMs: 10, seed: 9
  });
  assert.ok(highLatency.summary.observedConnectLatency.recommendedPrewarmMs >
    lowLatency.summary.observedConnectLatency.recommendedPrewarmMs);
  assert.ok(highLatency.summary.totalDowntimeMs > 0);
});

test('handoff epochs increase monotonically and every handoff has exactly one owner', () => {
  const report = simulateWorkerHandoff({ workerCount: 5, handoffCount: 20, seed: 123 });
  let lastEpoch = 1;
  for (const handoff of report.handoffs) {
    assert.equal(handoff.epoch, lastEpoch + 1);
    assert.notEqual(handoff.fromWorkerId, handoff.toWorkerId);
    assert.ok(handoff.toWorkerId >= 1 && handoff.toWorkerId <= 5);
    lastEpoch = handoff.epoch;
  }
  const activeEvents = report.events.filter(event => event.type === 'worker_active' || event.type === 'ownership_transferred');
  assert.equal(activeEvents.length, report.handoffs.length + 1);
  assert.equal(report.finalWorkers.filter(worker => worker.state === WORKER_STATES.ACTIVE).length, 1);
});

test('simulator is deterministic for the same seed and independent of real time', () => {
  const input = { workerCount: 5, handoffCount: 8, seed: 20261215 };
  assert.deepEqual(simulateWorkerHandoff(input), simulateWorkerHandoff(input));
});
