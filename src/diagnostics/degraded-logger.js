'use strict';
// Last-resort logger when an explicitly configured disk budget cannot safely
// be honored. This never writes files and never claims the record was queued.
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { FILES, LEVELS } = require('./structured-logger');
function createDegradedLogger({ maxTotalBytes = 0, reservedFreeBytes = 0, defaultLevel = 'INFO' } = {}) {
  const makeId = () => crypto.randomBytes(16).toString('hex');
  const app = makeId(), context = new AsyncLocalStorage(), streams = new Map();
  let closed = false, total = 0;
  const increment = value => Math.min(Number.MAX_SAFE_INTEGER, value + 1);
  function state(name) {
    if (!streams.has(name)) streams.set(name, { level: defaultLevel, rejected: 0 });
    return streams.get(name);
  }
  function child(name) {
    if (!Object.hasOwn(FILES, name)) throw TypeError('Unknown logging subsystem');
    const s = state(name), result = { child: () => child(name) };
    for (const level of Object.keys(LEVELS)) result[level.toLowerCase()] = () => {
      s.rejected = increment(s.rejected); total = increment(total); return false;
    };
    return result;
  }
  function status() {
    return { applicationId: app, closing: closed, closed,
      quota: { state: 'unsupported_fail_closed', maxTotalBytes, reservedFreeBytes, rejected: total, accountingAvailable: false },
      recovery: { state: 'not_started_quota_unsupported' }, compression: { active: 0, queued: 0, failed: 0, completed: 0 },
      retention: { runs: 0, removed: 0, removedBytes: 0, error: null, lastRun: null },
      subsystems: Object.fromEntries([...streams].map(([name, s]) => [name, { level: s.level, file: null, queued: 0, queuedBytes: 0, dropped: s.rejected, error: 'LOG_BUDGET_UNSUPPORTED', durability: { accepted: 0, rejected: s.rejected, written: 0, synchronized: 0, lostOrUncertain: 0, syncFailures: 0, volatile: 0, degraded: true, recent: [] } }])) };
  }
  const logger = { applicationId: app, child, status, newId: makeId,
    withTrace: (fn, binding = {}) => { const parent = context.getStore() || {}; return context.run({ ...parent, ...binding, traceId: binding.traceId || parent.traceId || makeId(), operationId: binding.operationId || parent.operationId || makeId() }, fn); },
    setLevel(name, level) { if (!Object.hasOwn(FILES, name) || !Object.hasOwn(LEVELS, level)) throw TypeError('Invalid logging level'); state(name).level = level; },
    async flush() {}, async close() { closed = true; }, async runRetention() {} };
  for (const name of Object.keys(FILES)) logger[name] = child(name);
  return logger;
}
module.exports = { createDegradedLogger };
