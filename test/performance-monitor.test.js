'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
const { startPerformanceMonitor } = require('../src/diagnostics/performance-monitor');
const { loggingConfig } = require('../src/diagnostics/logging-config');

test('performance sampling is optional, bounded, safe, and stops cleanly', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-perf-')); t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const logger = createStructuredLogger({ directory });
  const disabled = startPerformanceMonitor(logger, { intervalMs: 0 });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(disabled.status().enabled, false); assert.equal(logger.status().subsystems.performance, undefined);
  const monitor = startPerformanceMonitor(logger, { intervalMs: 20, directory });
  await new Promise(resolve => setTimeout(resolve, 120)); monitor.stop(); monitor.stop();
  await logger.flush(); const before = await fs.readFile(logger.status().subsystems.performance.file, 'utf8');
  await new Promise(resolve => setTimeout(resolve, 60)); await logger.flush();
  assert.equal(await fs.readFile(logger.status().subsystems.performance.file, 'utf8'), before);
  const rows = before.trim().split('\n').map(JSON.parse); assert.ok(rows.length >= 1 && rows.length <= 8);
  assert.ok(rows.every(row => row.event === 'PERFORMANCE_SAMPLE' && Number.isFinite(row.context.rssBytes) && Number.isFinite(row.context.cpuUserMicros)));
  assert.ok(rows.some(row => row.context.storageSampleValid === true &&
    Number.isFinite(row.context.diskTotalBytes) && Number.isFinite(row.context.diskAvailableBytes) &&
    Number.isFinite(row.context.logStorageBytes) && Number.isFinite(row.context.logArchiveBytes)));
  assert.equal(monitor.status().enabled, false); await logger.close();
});
test('performance monitor configuration rejects malformed or excessive sampling', () => {
  assert.equal(loggingConfig({}).performanceSampleMs, 30000);
  assert.equal(loggingConfig({ FILBOT_LOG_PERFORMANCE_SAMPLE_MS: '0' }).performanceSampleMs, 0);
  assert.throws(() => loggingConfig({ FILBOT_LOG_PERFORMANCE_SAMPLE_MS: '999' }), /FILBOT_LOG_PERFORMANCE_SAMPLE_MS/);
  assert.throws(() => loggingConfig({ FILBOT_LOG_PERFORMANCE_SAMPLE_MS: '3600001' }), /FILBOT_LOG_PERFORMANCE_SAMPLE_MS/);
});
