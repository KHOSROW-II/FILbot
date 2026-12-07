'use strict';

const { monitorEventLoopDelay } = require('node:perf_hooks');

// One timer and one histogram per application, never one per subsystem.
// The monitor publishes only bounded numeric metadata, never process arguments
// or environment values. A zero interval creates no timer or histogram.
function startPerformanceMonitor(logger, { intervalMs = 30000 } = {}) {
  if (!Number.isInteger(intervalMs) || intervalMs < 0 || intervalMs > 3600000 || (intervalMs > 0 && intervalMs < 10)) throw TypeError('Invalid performance sample interval');
  if (!logger || !logger.performance || typeof logger.status !== 'function') throw TypeError('Invalid logger');
  let stopped = false, timer = null, histogram = null, previousCpu = process.cpuUsage();
  if (intervalMs) {
    histogram = monitorEventLoopDelay({ resolution: 20 }); histogram.enable();
    timer = setInterval(() => {
      try {
        const memory = process.memoryUsage(), cpu = process.cpuUsage(previousCpu); previousCpu = process.cpuUsage();
        const streams = Object.values(logger.status().subsystems);
        const delay = Number.isFinite(histogram.mean) ? histogram.mean / 1e6 : 0;
        logger.performance.info('PERFORMANCE_SAMPLE', {
          rssBytes: memory.rss, heapUsedBytes: memory.heapUsed, eventLoopDelayMs: delay,
          cpuUserMicros: cpu.user, cpuSystemMicros: cpu.system,
          queueDepth: streams.reduce((sum, stream) => sum + stream.queued, 0),
          queuedBytes: streams.reduce((sum, stream) => sum + stream.queuedBytes, 0),
          droppedEvents: streams.reduce((sum, stream) => sum + stream.dropped, 0),
          activeCount: streams.length
        });
        histogram.reset();
      } catch (_) {
        // Instrumentation must never alter gameplay or expose raw error text.
        try { process.stderr.write('[structured-log] performance sampling failed\n'); } catch (_) {}
      }
    }, intervalMs);
    timer.unref();
  }
  return { stop() { if (stopped) return; stopped = true; if (timer) clearInterval(timer); if (histogram) histogram.disable(); }, status() { return { enabled: Boolean(intervalMs) && !stopped, intervalMs }; } };
}
module.exports = { startPerformanceMonitor };
