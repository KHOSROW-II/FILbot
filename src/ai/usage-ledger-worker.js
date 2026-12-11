'use strict';

// SQLite runs only in this worker. Fixed prepared operations, never caller SQL.
const { parentPort } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const { validateReservation, validateSettlement } = require('./usage-record');
const APP_ID = 0x46494c55; // FILU
const MAX_LEDGER_ROWS = 1000000;
const MAX_RATE_EVENTS = 65536;
let db = null;
let rowCount = 0;

function createRateTables(lastTimestamp, legacyCooldownUntil) {
  db.exec('CREATE TABLE rate_events (id INTEGER PRIMARY KEY, request_id TEXT, timestamp INTEGER NOT NULL, provider TEXT NOT NULL, reserved_tokens INTEGER NOT NULL)');
  db.exec('CREATE UNIQUE INDEX rate_events_request_id_idx ON rate_events(request_id) WHERE request_id IS NOT NULL');
  db.exec('CREATE INDEX rate_events_timestamp_idx ON rate_events(timestamp)');
  db.exec('CREATE INDEX rate_events_provider_timestamp_idx ON rate_events(provider, timestamp)');
  db.exec('CREATE TABLE rate_state (id INTEGER PRIMARY KEY CHECK(id=1), last_timestamp INTEGER NOT NULL, legacy_cooldown_until INTEGER NOT NULL)');
  db.prepare('INSERT INTO rate_state (id, last_timestamp, legacy_cooldown_until) VALUES (1, ?, ?)').run(lastTimestamp, legacyCooldownUntil);
}
function validateRateStorage() {
  const states = db.prepare('SELECT * FROM rate_state').all();
  if (states.length !== 1 || states[0].id !== 1 ||
      !Number.isSafeInteger(states[0].last_timestamp) || states[0].last_timestamp < 0 ||
      !Number.isSafeInteger(states[0].legacy_cooldown_until) || states[0].legacy_cooldown_until < 0) {
    throw err('AI_LEDGER_CORRUPT', 'Invalid durable rate state');
  }
  let count = 0;
  const hasRequestId = db.prepare('PRAGMA table_info(rate_events)').all().some(column => column.name === 'request_id');
  const query = hasRequestId
    ? 'SELECT request_id, timestamp, provider, reserved_tokens FROM rate_events'
    : 'SELECT timestamp, provider, reserved_tokens FROM rate_events';
  for (const row of db.prepare(query).iterate()) {
    if (++count > MAX_LEDGER_ROWS || (hasRequestId && row.request_id !== null && (typeof row.request_id !== 'string' || !/^[a-f0-9]{32}$/u.test(row.request_id))) ||
        !Number.isSafeInteger(row.timestamp) || row.timestamp < 0 ||
        typeof row.provider !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/u.test(row.provider) ||
        !Number.isSafeInteger(row.reserved_tokens) || row.reserved_tokens < 0 || row.reserved_tokens > 100000000) {
      throw err('AI_LEDGER_CORRUPT', 'Invalid durable rate event');
    }
  }
}
function validRateSettlement(input) {
  return Boolean(input && typeof input === 'object' && !Array.isArray(input) &&
    Object.keys(input).length === 2 && /^[a-f0-9]{32}$/u.test(input.requestId || '') &&
    Number.isSafeInteger(input.usedTokens) && input.usedTokens >= 0 && input.usedTokens <= 100000000);
}
function validRateScope(scope, nullable = false) {
  if (scope === null && nullable) return true;
  return Boolean(scope && typeof scope === 'object' && !Array.isArray(scope) &&
    Object.keys(scope).length === 2 &&
    Object.hasOwn(scope, 'requestsPerMinute') && Object.hasOwn(scope, 'tokensPerMinute') &&
    [scope.requestsPerMinute, scope.tokensPerMinute].every(value =>
      value === null || (Number.isSafeInteger(value) && value >= 1 && value <= 100000000)));
}
function validRateAdmission(input) {
  return Boolean(input && typeof input === 'object' && !Array.isArray(input) &&
    Object.keys(input).length === 6 && /^[a-f0-9]{32}$/u.test(input.requestId || '') &&
    Number.isSafeInteger(input.timestamp) && input.timestamp >= 0 &&
    typeof input.provider === 'string' && /^[a-z0-9][a-z0-9._-]{1,63}$/u.test(input.provider) &&
    Number.isSafeInteger(input.reservedTokens) && input.reservedTokens >= 0 && input.reservedTokens <= 100000000 &&
    validRateScope(input.globalLimits) && validRateScope(input.providerLimits, true));
}
function scopeWait(events, scope, reservedTokens, timestamp) {
  if (!scope) return 0;
  let wait = 0;
  if (scope.requestsPerMinute !== null && events.length >= scope.requestsPerMinute) {
    const index = events.length - scope.requestsPerMinute;
    wait = Math.max(wait, events[index].timestamp + 60001 - timestamp);
  }
  if (scope.tokensPerMinute !== null) {
    let used = 0;
    for (const event of events) used += event.reserved_tokens;
    if (used + reservedTokens > scope.tokensPerMinute) {
      let remaining = used;
      for (const event of events) {
        remaining -= event.reserved_tokens;
        if (remaining + reservedTokens <= scope.tokensPerMinute) {
          wait = Math.max(wait, event.timestamp + 60001 - timestamp);
          break;
        }
      }
    }
  }
  return Math.max(0, wait);
}
function err(code, message) { const e = new Error(message); e.code = code; return e; }
function initialize({ filename, create }) {
  if (db || typeof filename !== 'string' || typeof create !== 'boolean') throw err('AI_LEDGER_INVALID', 'Invalid ledger initialization');
  const st = fs.lstatSync(filename);
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || (st.mode & 0o077) !== 0) throw err('AI_LEDGER_FILE_UNSAFE', 'Unsafe ledger file');
  db = new DatabaseSync(filename);
  try {
    db.exec('PRAGMA busy_timeout=1000; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL');
    const integrity = db.prepare('PRAGMA integrity_check').all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') throw err('AI_LEDGER_CORRUPT', 'Ledger integrity check failed');
    const appId = db.prepare('PRAGMA application_id').get().application_id;
    const version = db.prepare('PRAGMA user_version').get().user_version;
    const objects = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view','trigger') AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(row => row.name);
    if (create) {
      if (appId !== 0 || version !== 0 || objects.length) throw err('AI_LEDGER_SCHEMA', 'Refusing to initialize a nonempty ledger');
      db.exec('PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE');
      try {
        db.exec('CREATE TABLE requests (request_id TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, category TEXT NOT NULL, reserved_input INTEGER NOT NULL, reserved_output INTEGER NOT NULL, state TEXT NOT NULL, input_tokens INTEGER, output_tokens INTEGER, usage_source TEXT, duration_ms INTEGER, attempts INTEGER)');
        createRateTables(0, 0);
        db.exec(`PRAGMA application_id=${APP_ID}; PRAGMA user_version=3; COMMIT`);
        rowCount = 0;
      } catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
    } else {
      if (appId !== APP_ID) throw err('AI_LEDGER_SCHEMA', 'Unsupported ledger application id');
      if (version === 1 && objects.length === 1 && objects[0] === 'requests') {
        // Version 1 recorded reservations but not dispatch timestamps. Treat the
        // migration as a one-minute global cooldown rather than guessing which
        // historical reservations reached a provider.
        rowCount = validateStoredRows();
        const migratedAt = Date.now();
        db.exec('BEGIN IMMEDIATE');
        try {
          createRateTables(migratedAt, migratedAt + 60000);
          db.exec('PRAGMA user_version=3; COMMIT');
        } catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
      } else if (version === 2 && objects.join(',') === 'rate_events,rate_state,requests') {
        rowCount = validateStoredRows();
        validateRateStorage();
        db.exec('BEGIN IMMEDIATE');
        try {
          db.exec('ALTER TABLE rate_events ADD COLUMN request_id TEXT');
          db.exec('CREATE UNIQUE INDEX rate_events_request_id_idx ON rate_events(request_id) WHERE request_id IS NOT NULL');
          db.exec('PRAGMA user_version=3; COMMIT');
        } catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
      } else if (version === 3 && objects.join(',') === 'rate_events,rate_state,requests') {
        rowCount = validateStoredRows();
        validateRateStorage();
      } else {
        throw err('AI_LEDGER_SCHEMA', 'Unsupported ledger schema');
      }
      db.exec('PRAGMA journal_mode=DELETE');
    }
    return { schemaVersion: 3 };
  } catch (e) { try { db.close(); } catch (_) {} db = null; throw e; }
}
function record(row) {
  return { requestId: row.request_id, timestamp: row.timestamp, provider: row.provider, model: row.model, category: row.category,
    reservedInput: row.reserved_input, reservedOutput: row.reserved_output, state: row.state,
    inputTokens: row.input_tokens, outputTokens: row.output_tokens, usageSource: row.usage_source, durationMs: row.duration_ms, attempts: row.attempts };
}
function validateStoredRows() {
  let count = 0;
  for (const row of db.prepare('SELECT * FROM requests').iterate()) {
    if (++count > MAX_LEDGER_ROWS) throw err('AI_LEDGER_CORRUPT', 'Ledger exceeds the safe validation limit');
    const value = record(row);
    const reservation = { requestId: value.requestId, timestamp: value.timestamp, provider: value.provider, model: value.model, category: value.category, reservedInput: value.reservedInput, reservedOutput: value.reservedOutput };
    if (!validateReservation(reservation)) throw err('AI_LEDGER_CORRUPT', 'Invalid ledger reservation');
    if (value.state === 'reserved') {
      if ([value.inputTokens, value.outputTokens, value.usageSource, value.durationMs, value.attempts].some(x => x !== null)) throw err('AI_LEDGER_CORRUPT', 'Invalid pending reservation');
    } else if (!validateSettlement({ requestId: value.requestId, state: value.state, inputTokens: value.inputTokens, outputTokens: value.outputTokens, usageSource: value.usageSource, durationMs: value.durationMs, attempts: value.attempts })) throw err('AI_LEDGER_CORRUPT', 'Invalid ledger settlement');
  }
  return count;
}
function checkOpen() { if (!db) throw err('AI_LEDGER_CLOSED', 'Ledger is not open'); }
function reserve(input) {
  checkOpen(); if (!validateReservation(input)) throw err('AI_LEDGER_INVALID', 'Invalid usage reservation');
  db.exec('BEGIN IMMEDIATE');
  let commitStarted = false;
  try {
    const existing = db.prepare('SELECT * FROM requests WHERE request_id=?').get(input.requestId);
    if (existing) {
      const actual = record(existing);
      if (actual.timestamp !== input.timestamp || actual.provider !== input.provider || actual.model !== input.model || actual.category !== input.category || actual.reservedInput !== input.reservedInput || actual.reservedOutput !== input.reservedOutput) throw err('AI_LEDGER_CONFLICT', 'Request identifier conflicts with an existing reservation');
      db.exec('ROLLBACK'); return { replayed: true, state: actual.state };
    }
    if (rowCount >= MAX_LEDGER_ROWS) throw err('AI_LEDGER_FULL', 'Usage ledger reached its maximum record count; archive or replace it before accepting more requests');
    db.prepare("INSERT INTO requests (request_id,timestamp,provider,model,category,reserved_input,reserved_output,state) VALUES (?,?,?,?,?,?,?,'reserved')").run(input.requestId, input.timestamp, input.provider, input.model, input.category, input.reservedInput, input.reservedOutput);
    commitStarted = true; db.exec('COMMIT'); rowCount++; return { replayed: false, state: 'reserved' };
  } catch (e) { let rolledBack = false; try { db.exec('ROLLBACK'); rolledBack = true; } catch (_) {} if (commitStarted && !rolledBack) throw err('AI_LEDGER_INDETERMINATE', 'Ledger commit may have succeeded'); throw e; }
}

function admitRate(input) {
  checkOpen();
  if (!validRateAdmission(input)) throw err('AI_LEDGER_INVALID', 'Invalid durable rate admission');
  for (const scope of [input.globalLimits, input.providerLimits]) {
    if (scope && scope.tokensPerMinute !== null && input.reservedTokens > scope.tokensPerMinute) {
      throw err('AI_LEDGER_RATE_REQUEST_TOO_LARGE', 'Request exceeds its configured token-per-minute allowance');
    }
  }
  db.exec('BEGIN IMMEDIATE');
  let commitStarted = false;
  try {
    const existing = db.prepare('SELECT timestamp, provider, reserved_tokens FROM rate_events WHERE request_id=?').get(input.requestId);
    if (existing) {
      if (existing.timestamp !== input.timestamp || existing.provider !== input.provider || existing.reserved_tokens !== input.reservedTokens) throw err('AI_LEDGER_CONFLICT', 'Rate admission replay conflicts with its original reservation');
      db.exec('ROLLBACK');
      return { admitted: true, retryAfterMs: 0, replayed: true };
    }
    const state = db.prepare('SELECT last_timestamp, legacy_cooldown_until FROM rate_state WHERE id=1').get();
    if (!state) throw err('AI_LEDGER_CORRUPT', 'Durable rate state is missing');
    if (input.timestamp < state.last_timestamp) throw err('AI_LEDGER_CLOCK_ROLLBACK', 'System clock moved backward; durable rate admission is paused');
    db.prepare('UPDATE rate_state SET last_timestamp=? WHERE id=1').run(input.timestamp);
    if (state.legacy_cooldown_until > input.timestamp) {
      commitStarted = true;
      db.exec('COMMIT');
      return { admitted: false, retryAfterMs: state.legacy_cooldown_until - input.timestamp, reason: 'legacy_migration_cooldown' };
    }
    const cutoff = input.timestamp - 60000;
    db.prepare('DELETE FROM rate_events WHERE timestamp<=?').run(cutoff);
    const events = db.prepare('SELECT timestamp, provider, reserved_tokens FROM rate_events WHERE timestamp>? ORDER BY timestamp ASC LIMIT ?').all(cutoff, MAX_RATE_EVENTS + 1);
    let retryAfterMs = 0;
    if (events.length > MAX_RATE_EVENTS) {
      retryAfterMs = Math.max(retryAfterMs, events[0].timestamp + 60001 - input.timestamp);
    } else {
      const providerEvents = events.filter(event => event.provider === input.provider);
      retryAfterMs = Math.max(
        scopeWait(events, input.globalLimits, input.reservedTokens, input.timestamp),
        scopeWait(providerEvents, input.providerLimits, input.reservedTokens, input.timestamp)
      );
    }
    if (retryAfterMs > 0) {
      commitStarted = true;
      db.exec('COMMIT');
      return { admitted: false, retryAfterMs, reason: 'rate_limit' };
    }
    db.prepare('INSERT INTO rate_events (request_id, timestamp, provider, reserved_tokens) VALUES (?, ?, ?, ?)').run(input.requestId, input.timestamp, input.provider, input.reservedTokens);
    commitStarted = true;
    db.exec('COMMIT');
    return { admitted: true, retryAfterMs: 0 };
  } catch (e) {
    let rolledBack = false;
    try { db.exec('ROLLBACK'); rolledBack = true; } catch (_) {}
    if (commitStarted && !rolledBack) throw err('AI_LEDGER_INDETERMINATE', 'Rate admission commit may have succeeded');
    throw e;
  }
}
function settleRate(input) {
  checkOpen();
  if (!validRateSettlement(input)) throw err('AI_LEDGER_INVALID', 'Invalid durable rate settlement');
  db.exec('BEGIN IMMEDIATE');
  let commitStarted = false;
  try {
    const row = db.prepare('SELECT reserved_tokens FROM rate_events WHERE request_id=?').get(input.requestId);
    if (!row) {
      commitStarted = true;
      db.exec('COMMIT');
      return { updated: false, expired: true };
    }
    if (row.reserved_tokens === input.usedTokens) {
      db.exec('ROLLBACK');
      return { updated: false, replayed: true };
    }
    db.prepare('UPDATE rate_events SET reserved_tokens=? WHERE request_id=?').run(input.usedTokens, input.requestId);
    commitStarted = true;
    db.exec('COMMIT');
    return { updated: true, previousReservedTokens: row.reserved_tokens, usedTokens: input.usedTokens };
  } catch (e) {
    let rolledBack = false;
    try { db.exec('ROLLBACK'); rolledBack = true; } catch (_) {}
    if (commitStarted && !rolledBack) throw err('AI_LEDGER_INDETERMINATE', 'Rate settlement commit may have succeeded');
    throw e;
  }
}
function settle(input) {
  checkOpen(); if (!validateSettlement(input)) throw err('AI_LEDGER_INVALID', 'Invalid usage settlement');
  db.exec('BEGIN IMMEDIATE');
  let commitStarted = false;
  try {
    const row = db.prepare('SELECT * FROM requests WHERE request_id=?').get(input.requestId);
    if (!row) throw err('AI_LEDGER_MISSING', 'Reservation not found');
    if (row.state !== 'reserved') {
      if (row.state !== input.state || row.input_tokens !== input.inputTokens || row.output_tokens !== input.outputTokens || row.usage_source !== input.usageSource || row.duration_ms !== input.durationMs || row.attempts !== input.attempts) throw err('AI_LEDGER_CONFLICT', 'Request already settled differently');
      db.exec('ROLLBACK'); return { replayed: true };
    }
    db.prepare('UPDATE requests SET state=?,input_tokens=?,output_tokens=?,usage_source=?,duration_ms=?,attempts=? WHERE request_id=?').run(input.state, input.inputTokens, input.outputTokens, input.usageSource, input.durationMs, input.attempts, input.requestId);
    commitStarted = true; db.exec('COMMIT'); return { replayed: false };
  } catch (e) { let rolledBack = false; try { db.exec('ROLLBACK'); rolledBack = true; } catch (_) {} if (commitStarted && !rolledBack) throw err('AI_LEDGER_INDETERMINATE', 'Ledger commit may have succeeded'); throw e; }
}
function recent({ limit = 100 } = {}) {
  checkOpen(); if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw err('AI_LEDGER_INVALID', 'Invalid history limit');
  return db.prepare('SELECT * FROM requests ORDER BY timestamp DESC, request_id DESC LIMIT ?').all(limit).map(record);
}
function summary({ since = 0 } = {}) {
  checkOpen();
  if (!Number.isSafeInteger(since) || since < 0) throw err('AI_LEDGER_INVALID', 'Invalid summary window');
  return db.prepare(`SELECT provider, model, category,
    SUM(CASE WHEN state='reserved' OR input_tokens IS NULL THEN reserved_input ELSE input_tokens END) AS inputTokens,
    SUM(CASE WHEN state='reserved' OR output_tokens IS NULL THEN reserved_output ELSE output_tokens END) AS outputTokens,
    SUM(CASE WHEN usage_source='provider_reported' AND input_tokens IS NOT NULL THEN input_tokens ELSE 0 END) AS actualInput,
    SUM(CASE WHEN usage_source='provider_reported' AND output_tokens IS NOT NULL THEN output_tokens ELSE 0 END) AS actualOutput,
    SUM(CASE WHEN state<>'reserved' AND attempts>0 AND (input_tokens IS NULL OR output_tokens IS NULL OR usage_source='unknown') THEN 1 ELSE 0 END) AS unknownRequests,
    SUM(CASE WHEN state<>'reserved' AND attempts>0 THEN 1 ELSE 0 END) AS completedRequests,
    SUM(CASE WHEN state='reserved' THEN 1 ELSE 0 END) AS pendingRequests,
    COUNT(*) AS requests
    FROM requests WHERE timestamp>=? GROUP BY provider,model,category ORDER BY provider,model,category`).all(since).map(row => ({
      provider: row.provider, model: row.model, category: row.category,
      inputTokens: row.inputTokens, outputTokens: row.outputTokens,
      actualInput: row.actualInput, actualOutput: row.actualOutput,
      unknownRequests: row.unknownRequests, completedRequests: row.completedRequests,
      pendingRequests: row.pendingRequests, requests: row.requests
    }));
}
function dispatch(method, input) {
  if (method === 'initialize') return initialize(input);
  if (method === 'reserve') return reserve(input);
  if (method === 'settle') return settle(input);
  if (method === 'admitRate') return admitRate(input);
  if (method === 'settleRate') return settleRate(input);
  if (method === 'recent') return recent(input);
  if (method === 'summary') return summary(input);
  if (method === 'close') { if (db) db.close(); db = null; return null; }
  throw err('AI_LEDGER_INVALID', 'Unsupported ledger operation');
}
parentPort.on('message', request => {
  try { parentPort.postMessage({ id: request.id, result: dispatch(request.method, request.input || {}) }); }
  catch (e) { parentPort.postMessage({ id: request.id, error: { code: typeof e.code === 'string' && e.code.startsWith('AI_LEDGER_') ? e.code : 'AI_LEDGER_FAILED', message: 'Usage ledger operation failed; inspect the database.' } }); }
});
