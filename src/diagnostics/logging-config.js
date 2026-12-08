'use strict';
const path = require('node:path');
const { LEVELS } = require('./structured-logger');

// A malformed setting is a startup error, never a silent logging disable.
function loggingConfig(env = process.env) {
  function number(name, fallback, min, max) {
    const text = env[name];
    if (text === undefined || text === '') return fallback;
    if (!/^[0-9]+$/u.test(text) || !Number.isSafeInteger(Number(text)) || Number(text) < min || Number(text) > max) throw TypeError(`Invalid ${name}`);
    return Number(text);
  }
  const root = env.FILBOT_LOG_ROOT || env.FILBOT_STRUCTURED_LOG_DIR || './logs/structured';
  if (typeof root !== 'string' || root.length > 4096 || /[\x00-\x1f\x7f]/u.test(root)) throw TypeError('Invalid FILBOT_LOG_ROOT');
  const defaultLevel = env.FILBOT_LOG_LEVEL || 'INFO';
  const enabled = env.FILBOT_LOG_MOVEMENT_ENABLED ?? 'true';
  if (!['true', 'false'].includes(enabled)) throw TypeError('Invalid FILBOT_LOG_MOVEMENT_ENABLED');
  const packetLevel = env.FILBOT_LOG_MOVEMENT_PACKET_LEVEL || 'DEBUG';
  if (!Object.hasOwn(LEVELS, packetLevel)) throw TypeError('Invalid FILBOT_LOG_MOVEMENT_PACKET_LEVEL');
  if (!Object.hasOwn(LEVELS, defaultLevel)) throw TypeError('Invalid FILBOT_LOG_LEVEL');
  const performanceSampleMs = number('FILBOT_LOG_PERFORMANCE_SAMPLE_MS', 30000, 0, 3600000);
  if (performanceSampleMs > 0 && performanceSampleMs < 1000) throw TypeError('Invalid FILBOT_LOG_PERFORMANCE_SAMPLE_MS');
  return { directory: path.resolve(root), defaultLevel,
    maxFileBytes: number('FILBOT_LOG_MAX_FILE_BYTES', 10 * 1024 * 1024, 1024, 100 * 1024 * 1024),
    maxFileEvents: number('FILBOT_LOG_MAX_FILE_EVENTS', 10000, 1, 100000),
    maxEvents: number('FILBOT_LOG_MAX_QUEUE_EVENTS', 1000, 1, 4096),
    maxBytes: number('FILBOT_LOG_MAX_QUEUE_BYTES', 4 * 1024 * 1024, 1024, 4 * 1024 * 1024),
    retentionDays: number('FILBOT_LOG_RETENTION_DAYS', 30, 1, 365),
    maxTotalBytes: number('FILBOT_LOG_MAX_TOTAL_BYTES', 0, 0, Number.MAX_SAFE_INTEGER),
    reservedFreeBytes: number('FILBOT_LOG_RESERVED_FREE_BYTES', 0, 0, Number.MAX_SAFE_INTEGER),
    compressionConcurrency: number('FILBOT_LOG_COMPRESSION_CONCURRENCY', 1, 1, 8),
    compressionQueueSize: number('FILBOT_LOG_COMPRESSION_QUEUE_SIZE', 64, 1, 4096),
    performanceSampleMs,
    movementEnabled: enabled === 'true', movementSampleMs: number('FILBOT_LOG_MOVEMENT_SAMPLE_MS', 250, 0, 60000), movementPacketLevel: packetLevel };
}
module.exports = { loggingConfig };
