'use strict';

// Low-level SQLite executor for the application memory manager. All SQLite APIs in
// Node 22 are synchronous, so this module runs only in a worker thread. It has
// no independent queue, player-chat hooks, mirror writer, or lock ownership.
const { parentPort } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { validateRecord, MAX_RECORDS } = require('../memory-store');

const SCOPE = /^[a-f0-9]{64}$/u;
const OP_ID = /^[a-f0-9]{32}$/u;
const APPLICATION_ID = 0x46494c42; // FILB
const SCHEMA_VERSION = 1;
let db = null, server = null;

function error(code, message) { const e = new Error(message); e.code = code; return e; }
function canonical(records) {
  return JSON.stringify(records.map(row => ({ id: row.id, server: row.server, category: row.category, player: row.player, content: row.content, source: row.source, confidence: row.confidence, explicitlyConfirmed: row.explicitlyConfirmed, createdAt: row.createdAt, lastConfirmedAt: row.lastConfirmedAt, reviewAt: row.reviewAt })));
}
function digest(records) { return crypto.createHash('sha256').update(canonical(records)).digest('hex'); }
function validateRows(rows, scope) {
  if (!Array.isArray(rows) || rows.length > MAX_RECORDS || rows.some(row => !validateRecord(row, scope)) || new Set(rows.map(row => row.id)).size !== rows.length || Buffer.byteLength(canonical(rows)) > 512 * 1024) throw error('MEMORY_DB_INVALID', 'Invalid memory snapshot.');
}
function readSnapshot() {
  const meta = db.prepare('SELECT server, revision, updated_at, last_operation, last_digest FROM metadata WHERE singleton = 1').get();
  if (!meta || meta.server !== server || !Number.isSafeInteger(meta.revision) || meta.revision < 0 || !Number.isSafeInteger(meta.updated_at) || meta.updated_at < 0 ||
      (meta.revision === 0 ? meta.last_operation !== null || meta.updated_at !== 0 : !OP_ID.test(meta.last_operation || '')) ||
      typeof meta.last_digest !== 'string' || !/^[a-f0-9]{64}$/u.test(meta.last_digest)) throw error('MEMORY_DB_CORRUPT', 'Invalid database metadata.');
  const rows = db.prepare('SELECT id, server, category, player, content, source, confidence, explicitly_confirmed, created_at, last_confirmed_at, review_at FROM records ORDER BY position').all().map(row => ({
    id: row.id, server: row.server, category: row.category, player: row.player, content: row.content, source: row.source,
    confidence: row.confidence, explicitlyConfirmed: row.explicitly_confirmed === 1,
    createdAt: row.created_at, lastConfirmedAt: row.last_confirmed_at, reviewAt: row.review_at
  }));
  try { validateRows(rows, server); } catch (_) { throw error('MEMORY_DB_CORRUPT', 'Database contains invalid records.'); }
  if (meta.last_digest !== digest(rows)) throw error('MEMORY_DB_CORRUPT', 'Database snapshot digest mismatch.');
  return { revision: meta.revision, updatedAt: meta.updated_at, lastOperation: meta.last_operation, digest: meta.last_digest, records: rows };
}
async function init({ filename, scope, create, busyTimeoutMs = 1000 }) {
  if (db || typeof filename !== 'string' || !SCOPE.test(scope || '') || typeof create !== 'boolean' || !Number.isInteger(busyTimeoutMs) || busyTimeoutMs < 0 || busyTimeoutMs > 5000) throw error('MEMORY_DB_INVALID', 'Invalid database initialization.');
  // The manager must create/open the file safely before starting us.
  // Refuse missing, symbolic-linked, multiply-linked or broadly readable files
  // rather than allowing SQLite to create a database at an arbitrary path.
  let stat;
  try { stat = await fs.lstat(filename); } catch (_) { throw error('MEMORY_DB_INIT_FAILED', 'Database file must already exist.'); }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) throw error('MEMORY_DB_INIT_FAILED', 'Database file has unsafe type, permissions or size.');
  server = scope;
  db = new DatabaseSync(filename);
  try {
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}; PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL;`);
    if (db.prepare('PRAGMA foreign_keys').get().foreign_keys !== 1) throw error('MEMORY_DB_INIT_FAILED', 'Foreign-key enforcement is unavailable.');
    const check = db.prepare('PRAGMA integrity_check').all();
    if (check.length !== 1 || check[0].integrity_check !== 'ok') throw error('MEMORY_DB_CORRUPT', 'SQLite integrity check failed.');
    const appId = db.prepare('PRAGMA application_id').get().application_id;
    const version = db.prepare('PRAGMA user_version').get().user_version;
    const objects = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view','trigger') AND name NOT LIKE 'sqlite_%'").all();
    if (create) {
      if (appId !== 0 || version !== 0 || objects.length !== 0) throw error('MEMORY_DB_EXISTS', 'Refusing to initialize a nonempty database.');
      db.exec('PRAGMA journal_mode = DELETE; BEGIN IMMEDIATE');
      try {
        db.exec(`CREATE TABLE metadata (singleton INTEGER PRIMARY KEY CHECK(singleton = 1), server TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision >= 0), updated_at INTEGER NOT NULL, last_operation TEXT, last_digest TEXT NOT NULL);
          CREATE TABLE records (id TEXT PRIMARY KEY, server TEXT NOT NULL, category TEXT NOT NULL, player TEXT, content TEXT NOT NULL, source TEXT NOT NULL, confidence TEXT NOT NULL, explicitly_confirmed INTEGER NOT NULL CHECK(explicitly_confirmed IN (0,1)), created_at INTEGER NOT NULL, last_confirmed_at INTEGER NOT NULL, review_at INTEGER NOT NULL, position INTEGER NOT NULL UNIQUE);
          PRAGMA application_id = ${APPLICATION_ID}; PRAGMA user_version = ${SCHEMA_VERSION};`);
        db.prepare('INSERT INTO metadata VALUES (1, ?, 0, 0, NULL, ?)').run(server, digest([]));
        db.exec('COMMIT');
      } catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
    } else {
      if (appId !== APPLICATION_ID || version !== SCHEMA_VERSION || objects.length !== 2 || !objects.some(item => item.name === 'metadata') || !objects.some(item => item.name === 'records')) throw error('MEMORY_DB_SCHEMA', 'Unrecognized database or unsupported schema version.');
      readSnapshot(); // Validate scope and records before changing journal mode.
      db.exec('PRAGMA journal_mode = DELETE');
    }
    return readSnapshot();
  } catch (e) { try { db.close(); } catch (_) {} db = null; throw e; }
}
function commit({ expectedRevision, operationId, records, updatedAt }) {
  if (!db) throw error('MEMORY_DB_CLOSED', 'Database is not open.');
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !OP_ID.test(operationId || '') || !Number.isSafeInteger(updatedAt) || updatedAt < 0) throw error('MEMORY_DB_INVALID', 'Invalid transaction request.');
  validateRows(records, server);
  const hash = digest(records);
  let began = false, commitStarted = false;
  try {
    db.exec('BEGIN IMMEDIATE'); began = true;
    const meta = db.prepare('SELECT revision, updated_at, last_operation, last_digest FROM metadata WHERE singleton = 1').get();
    if (!meta) throw error('MEMORY_DB_CORRUPT', 'Database metadata is missing.');
    if (meta.last_operation === operationId) {
      if (meta.last_digest !== hash || meta.revision !== expectedRevision + 1 || meta.updated_at !== updatedAt) throw error('MEMORY_DB_CONFLICT', 'Operation identifier was reused with a different snapshot.');
      db.exec('ROLLBACK'); began = false; return { ...readSnapshot(), replayed: true };
    }
    if (meta.revision !== expectedRevision) throw error('MEMORY_DB_CONFLICT', 'Database revision changed; retry requires explicit recovery.');
    db.exec('DELETE FROM records');
    const insert = db.prepare('INSERT INTO records (id,server,category,player,content,source,confidence,explicitly_confirmed,created_at,last_confirmed_at,review_at,position) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
    for (const [index, row] of records.entries()) insert.run(row.id, row.server, row.category, row.player, row.content, row.source, row.confidence, row.explicitlyConfirmed ? 1 : 0, row.createdAt, row.lastConfirmedAt, row.reviewAt, index);
    db.prepare('UPDATE metadata SET revision = ?, updated_at = ?, last_operation = ?, last_digest = ? WHERE singleton = 1').run(expectedRevision + 1, updatedAt, operationId, hash);
    commitStarted = true; db.exec('COMMIT'); began = false;
    return { ...readSnapshot(), replayed: false };
  } catch (e) {
    let rolledBack = false;
    if (began) { try { db.exec('ROLLBACK'); rolledBack = true; } catch (_) {} }
    if (commitStarted && !rolledBack) throw error('MEMORY_DB_INDETERMINATE', 'SQLite commit result is uncertain; reopen and inspect before retrying.');
    if (e.code && e.code.startsWith('MEMORY_')) throw e;
    throw error('MEMORY_DB_WRITE_FAILED', 'SQLite transaction failed and did not commit.');
  }
}
function dispatch(method, input) {
  if (method === 'initialize') return init(input);
  if (method === 'snapshot') { if (!db) throw error('MEMORY_DB_CLOSED', 'Database is not open.'); return readSnapshot(); }
  if (method === 'commit') return commit(input);
  if (method === 'close') { if (db) db.close(); db = null; return null; }
  throw error('MEMORY_DB_INVALID', 'Unsupported database operation.');
}
parentPort.on('message', async request => {
  try { parentPort.postMessage({ id: request.id, result: await dispatch(request.method, request.input || {}) }); }
  catch (e) { parentPort.postMessage({ id: request.id, error: { code: e.code && e.code.startsWith('MEMORY_') ? e.code : 'MEMORY_DB_INIT_FAILED', message: e.code && e.code.startsWith('MEMORY_') ? e.message : 'SQLite operation failed.' } }); }
});
