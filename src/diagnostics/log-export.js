'use strict';
// Minimize exported content from both managed and historical data. This does
// not authenticate event names, IDs, paths, or arbitrary historical inputs.
const { FILES, LEVELS, safeContext, safeError } = require('./structured-logger');
const ID = /^[a-f0-9]{32}$/u;
const SUBSYSTEMS = new Map(Object.entries(FILES).map(([name, dir]) => [dir.replaceAll('/', '.'), name]));
const LEGACY_EVENTS = new Set(['LEGACY_SESSION', 'LEGACY_PHYSICS_TICK', 'LEGACY_INBOUND', 'LEGACY_OUTBOUND', 'LEGACY_MOVEMENT', 'LEGACY_FOLLOW']);
function safeExport(row) {
  const event = row.event.startsWith('LEGACY_') && !LEGACY_EVENTS.has(row.event) ? 'LEGACY_EVENT' : row.event;
  const result = { timestamp: row.timestamp, level: Object.hasOwn(LEVELS,row.level) ? row.level : 'INFO', subsystem: row.subsystem, event };
  for (const key of ['applicationId','sessionId','traceId','operationId','segmentId']) if (typeof row[key] === 'string' && ID.test(row[key])) result[key] = row[key];
  if (Number.isSafeInteger(row.sequence) && row.sequence >= 0) result.sequence = row.sequence;
  result.context = safeContext(row.context, SUBSYSTEMS.get(row.subsystem));
  if (row.error) result.error = safeError(row.error);
  return result;
}
module.exports = { safeExport };
