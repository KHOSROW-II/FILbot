'use strict';

// SQLite runs only in this worker. Fixed prepared operations, never caller SQL.
const { parentPort } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const { validateReservation, validateSettlement } = require('./usage-record');
const APP_ID = 0x46494c55; // FILU
let db = null;
function err(code, message) { const e = new Error(message); e.code = code; return e; }
function initialize({ filename, create }) {
  if (db || typeof filename !== 'string' || typeof create !== 'boolean') throw err('AI_LEDGER_INVALID', 'Invalid ledger initialization');
  const st = fs.lstatSync(filename);
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || (st.mode & 0o077) !== 0) throw err('AI_LEDGER_INVALID', 'Unsafe ledger file');
  db = new DatabaseSync(filename);
  try {
    db.exec('PRAGMA busy_timeout=1000; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL');
    const integrity = db.prepare('PRAGMA integrity_check').all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') throw err('AI_LEDGER_CORRUPT', 'Ledger integrity check failed');
    const appId = db.prepare('PRAGMA application_id').get().application_id;
    const version = db.prepare('PRAGMA user_version').get().user_version;
    const objects = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view','trigger') AND name NOT LIKE 'sqlite_%'").all();
    if (create) {
      if (appId !== 0 || version !== 0 || objects.length) throw err('AI_LEDGER_SCHEMA', 'Refusing to initialize a nonempty ledger');
      db.exec('PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE');
      try {
        db.exec(`CREATE TABLE requests (request_id TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, category TEXT NOT NULL, reserved_input INTEGER NOT NULL, reserved_output INTEGER NOT NULL, state TEXT NOT NULL, input_tokens INTEGER, output_tokens INTEGER, usage_source TEXT, duration_ms INTEGER, attempts INTEGER); PRAGMA application_id=${APP_ID}; PRAGMA user_version=1; COMMIT`);
      } catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
    } else {
      if (appId !== APP_ID || version !== 1 || objects.length !== 1 || objects[0].name !== 'requests') throw err('AI_LEDGER_SCHEMA', 'Unsupported ledger schema');
      validateStoredRows();
      db.exec('PRAGMA journal_mode=DELETE');
    }
    return { schemaVersion: 1 };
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
    if (++count > 1000000) throw err('AI_LEDGER_CORRUPT', 'Ledger exceeds the safe validation limit');
    const value = record(row);
    const reservation = { requestId: value.requestId, timestamp: value.timestamp, provider: value.provider, model: value.model, category: value.category, reservedInput: value.reservedInput, reservedOutput: value.reservedOutput };
    if (!validateReservation(reservation)) throw err('AI_LEDGER_CORRUPT', 'Invalid ledger reservation');
    if (value.state === 'reserved') {
      if ([value.inputTokens, value.outputTokens, value.usageSource, value.durationMs, value.attempts].some(x => x !== null)) throw err('AI_LEDGER_CORRUPT', 'Invalid pending reservation');
    } else if (!validateSettlement({ requestId: value.requestId, state: value.state, inputTokens: value.inputTokens, outputTokens: value.outputTokens, usageSource: value.usageSource, durationMs: value.durationMs, attempts: value.attempts })) throw err('AI_LEDGER_CORRUPT', 'Invalid ledger settlement');
  }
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
    db.prepare("INSERT INTO requests (request_id,timestamp,provider,model,category,reserved_input,reserved_output,state) VALUES (?,?,?,?,?,?,?,'reserved')").run(input.requestId, input.timestamp, input.provider, input.model, input.category, input.reservedInput, input.reservedOutput);
    commitStarted = true; db.exec('COMMIT'); return { replayed: false, state: 'reserved' };
  } catch (e) { let rolledBack = false; try { db.exec('ROLLBACK'); rolledBack = true; } catch (_) {} if (commitStarted && !rolledBack) throw err('AI_LEDGER_INDETERMINATE', 'Ledger commit may have succeeded'); throw e; }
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
function dispatch(method, input) {
  if (method === 'initialize') return initialize(input);
  if (method === 'reserve') return reserve(input);
  if (method === 'settle') return settle(input);
  if (method === 'recent') return recent(input);
  if (method === 'close') { if (db) db.close(); db = null; return null; }
  throw err('AI_LEDGER_INVALID', 'Unsupported ledger operation');
}
parentPort.on('message', request => {
  try { parentPort.postMessage({ id: request.id, result: dispatch(request.method, request.input || {}) }); }
  catch (e) { parentPort.postMessage({ id: request.id, error: { code: typeof e.code === 'string' && e.code.startsWith('AI_LEDGER_') ? e.code : 'AI_LEDGER_FAILED', message: 'Usage ledger operation failed; inspect the database.' } }); }
});
