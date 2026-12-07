'use strict';

const { monitorEventLoopDelay } = require('node:perf_hooks');
const fs = require('node:fs/promises');
const path = require('node:path');
const { discover } = require('./log-timeline');

function toSafeNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, number)) : 0;
}

async function collectStorage(directory) {
  if (!directory) return null;
  const root = path.resolve(directory);
  const [disk, files] = await Promise.all([
    fs.statfs(root, { bigint: true }),
    discover(root, true, 16384, { selectRepresentations: false })
  ]);
  let activeBytes = 0, archiveBytes = 0, fileCount = 0;
  for (const file of files) {
    let stat;
    try { stat = await fs.lstat(file); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) continue;
    fileCount += 1;
    const relative = path.relative(root, file);
    if (relative.split(path.sep)[0] === 'archive') archiveBytes += stat.size;
    else activeBytes += stat.size;
  }
  const blockSize = disk.bsize;
  const total = disk.blocks * blockSize;
  const free = disk.bfree * blockSize;
  const available = disk.bavail * blockSize;
  const totalNumber = toSafeNumber(total);
  const freeNumber = toSafeNumber(free);
  const availableNumber = toSafeNumber(available);
  return {
    diskTotalBytes: totalNumber,
    diskFreeBytes: freeNumber,
    diskAvailableBytes: availableNumber,
    diskUsagePercent: totalNumber > 0 ? Math.min(100, Math.max(0, (totalNumber - freeNumber) / totalNumber * 100)) : 0,
    logActiveBytes: activeBytes,
    logArchiveBytes: archiveBytes,
    logStorageBytes: activeBytes + archiveBytes,
    logFileCount: fileCount
  };
}

// One timer and one histogram per application, never one per subsystem.
// Samples are asynchronous and never overlap. A zero interval creates no timer
// or histogram. Storage samples contain byte counts only, never paths/content.
function startPerformanceMonitor(logger, { intervalMs = 30000, directory = null } = {}) {
  if (!Number.isInteger(intervalMs) || intervalMs < 0 || intervalMs > 3600000 || (intervalMs > 0 && intervalMs < 10)) throw TypeError('Invalid performance sample interval');
  if (!logger || !logger.performance || typeof logger.status !== 'function') throw TypeError('Invalid logger');
  let stopped = false, sampling = false, timer = null, histogram = null, previousCpu = process.cpuUsage();
  if (intervalMs) {
    histogram = monitorEventLoopDelay({ resolution: 20 }); histogram.enable();
    timer = setInterval(() => {
      if (stopped || sampling) return;
      sampling = true;
      void (async () => {
        try {
          const memory = process.memoryUsage(), cpu = process.cpuUsage(previousCpu); previousCpu = process.cpuUsage();
          const streams = Object.values(logger.status().subsystems);
          const delay = Number.isFinite(histogram.mean) ? histogram.mean / 1e6 : 0;
          let storage = null;
          try { storage = await collectStorage(directory); } catch (_) {}
          logger.performance.info('PERFORMANCE_SAMPLE', {
            rssBytes: memory.rss, heapUsedBytes: memory.heapUsed, eventLoopDelayMs: delay,
            cpuUserMicros: cpu.user, cpuSystemMicros: cpu.system,
            queueDepth: streams.reduce((sum, stream) => sum + stream.queued, 0),
            queuedBytes: streams.reduce((sum, stream) => sum + stream.queuedBytes, 0),
            droppedEvents: streams.reduce((sum, stream) => sum + stream.dropped, 0),
            activeCount: streams.length,
            storageSampleValid: Boolean(storage),
            ...(storage || {})
          });
          histogram.reset();
        } catch (_) {
          // Instrumentation must never alter gameplay or expose raw error text.
          try { process.stderr.write('[structured-log] performance sampling failed\n'); } catch (_) {}
        }
      })().finally(() => { sampling = false; });
    }, intervalMs);
    timer.unref();
  }
  return {
    stop() { if (stopped) return; stopped = true; if (timer) clearInterval(timer); if (histogram) histogram.disable(); },
    status() { return { enabled: Boolean(intervalMs) && !stopped, intervalMs, storageSampling: Boolean(directory) }; }
  };
}
module.exports = { startPerformanceMonitor, collectStorage };
