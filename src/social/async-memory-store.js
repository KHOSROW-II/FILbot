'use strict';

// One application-wide queue and lock coordinate SQLite and its JSON mirror.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { validateRecord, MAX_RECORDS } = require('./memory-store');
const { createSqliteClient } = require('./storage/sqlite-client');
const HASH = /^[a-f0-9]{64}$/u;
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const MAX_BYTES = 512 * 1024;
const MAX_QUEUE = 64;
const MAX_QUEUE_BYTES = 128 * 1024;
const MAX_BATCH = 16;
const REVIEW_MS = 30 * 86400000;
const YEAR_MS = 365 * 86400000;
const flags = fs.constants;

function failure(code, message, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = code;
  return error;
}
function sameInode(a, b) { return a && b && a.dev === b.dev && a.ino === b.ino; }
function clone(records) { return records.map(record => ({ ...record })); }
function isMissing(error) { return error && error.code === 'ENOENT'; }

function createAsyncMemoryStore({ directory, server, now = Date.now, io = fsp, logger = null,
  queueLimit = MAX_QUEUE, queueBytes = MAX_QUEUE_BYTES, batchLimit = MAX_BATCH, databaseFactory = createSqliteClient } = {}) {
  if (typeof directory !== 'string' || !directory || /[\x00-\x1f\x7f]/u.test(directory) ||
      !HASH.test(server || '') || typeof now !== 'function' || !io || typeof databaseFactory !== 'function' ||
      !Number.isInteger(queueLimit) || queueLimit < 1 || queueLimit > MAX_QUEUE ||
      !Number.isInteger(queueBytes) || queueBytes < 1024 || queueBytes > MAX_QUEUE_BYTES ||
      !Number.isInteger(batchLimit) || batchLimit < 1 || batchLimit > MAX_BATCH) throw TypeError('Invalid memory configuration');
  const dir = path.resolve(directory), filename = path.join(dir, server + '.json'), lockname = path.join(dir, '.filbot-memory.lock');
  const dbFilename = path.join(dir, server + '.sqlite'), intentName = filename + '.import-intent';
  const token = crypto.randomBytes(24).toString('hex');
  let state = 'new', durability = 'uninitialized', records = [], schemaVersion = null;
  let fault = null, lastCommitAt = null, lastMirrorAt = null, lock = null, lockUncertain = false, initPromise = null, closingPromise = null, closeRequested = false;
  let database = null, dbSnapshot = null, mirrorState = 'uninitialized', mirrorRevision = null, recovery = 'none', activeBatch = 0;
  let pending = 0, bytes = 0, running = false, scheduled = false, saturated = false, failed = 0;
  let totalQueueWaitMs = 0, totalPersistenceMs = 0, batches = 0;
  const queue = [];
  const diagnostics = logger && typeof logger.child === 'function' ? logger.child('memory') : null;
  function emit(level, event, details = {}, target = diagnostics) {
    try { if (target && typeof target[level] === 'function') target[level](event, details); } catch (_) {}
  }

  async function syncDirectory() {
    let handle;
    try { handle = await io.open(dir, flags.O_RDONLY | (flags.O_DIRECTORY || 0) | (flags.O_NOFOLLOW || 0)); await handle.sync(); }
    finally { if (handle) await handle.close(); }
  }
  async function ensureDirectory() {
    if (!flags.O_NOFOLLOW) throw failure('MEMORY_INIT_FAILED', 'This platform does not expose no-follow file opens.');
    // Refuse symlink components; do not resolve them into an unintended store.
    const root = path.parse(dir).root;
    let current = root;
    for (const part of dir.slice(root.length).split(path.sep).filter(Boolean)) {
      current = path.join(current, part);
      try { await io.mkdir(current, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      const st = await io.lstat(current);
      if (!st.isDirectory() || st.isSymbolicLink()) throw failure('MEMORY_INIT_FAILED', 'Memory directory contains a symbolic link or non-directory.');
    }
    const stat = await io.lstat(dir);
    if ((stat.mode & 0o022) !== 0) throw failure('MEMORY_INIT_FAILED', 'Memory directory is writable by other users.');
  }
  async function readRegular(file, limit, allowMissing = false) {
    let handle;
    try {
      handle = await io.open(file, flags.O_RDONLY | (flags.O_NOFOLLOW || 0));
      const st = await handle.stat();
      if (!st.isFile() || st.nlink !== 1 || st.size > limit || (st.mode & 0o077) !== 0) throw failure('MEMORY_CORRUPT', 'Memory file has unsafe type, permissions or size.');
      const content = await handle.readFile();
      if (content.length > limit) throw failure('MEMORY_CORRUPT', 'Memory file exceeds the size limit.');
      return { content, stat: st };
    } catch (error) { if (allowMissing && isMissing(error)) return null; if (error.code === 'ELOOP') throw failure('MEMORY_CORRUPT', 'Memory file is a symbolic link.', error); throw error; }
    finally { if (handle) await handle.close(); }
  }
  async function lockStillOwned() {
    if (!lock) throw failure('MEMORY_LOCKED', 'No writer lock is owned.');
    try {
      const actual = await readRegular(lockname, 4096);
      const metadata = JSON.parse(actual.content.toString('utf8'));
      if (!sameInode(lock.stat, actual.stat) || metadata.token !== token || metadata.pid !== process.pid) throw Error('ownership mismatch');
    } catch (error) {
      lockUncertain = true;
      const lost = failure('MEMORY_LOCKED', 'Writer lock ownership is uncertain or has been lost.', error);
      if (state === 'ready' || state === 'closing') { fault = lost; if (durability !== 'database_committed_json_pending') durability = 'failed'; if (state === 'ready') state = 'degraded'; }
      throw lost;
    }
  }
  async function acquire() {
    let handle;
    try {
      handle = await io.open(lockname, flags.O_WRONLY | flags.O_CREAT | flags.O_EXCL | (flags.O_NOFOLLOW || 0), 0o600);
    } catch (error) {
      if (error.code === 'EEXIST') throw failure('MEMORY_LOCKED', 'A writer lock exists; no automatic stale-lock removal is attempted.', error);
      throw error;
    }
    try {
      lock = { stat: await handle.stat() };
      const metadata = { version: 1, pid: process.pid, hostname: os.hostname(), processStartedAt: Math.floor(Date.now() - process.uptime() * 1000), token, createdAt: Date.now() };
      await handle.writeFile(JSON.stringify(metadata)); await handle.sync();
    } finally { await handle.close(); }
    await syncDirectory();
  }
  async function release() {
    if (!lock) return;
    await lockStillOwned();
    await io.unlink(lockname); lock = null;
    await syncDirectory();
  }
  function decode(content) {
    let doc;
    try { doc = JSON.parse(content.toString('utf8')); } catch (error) { throw failure('MEMORY_CORRUPT', 'Memory file is invalid JSON.', error); }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc) || Object.keys(doc).length !== 3 ||
        !Object.hasOwn(doc, 'server') || !Object.hasOwn(doc, 'version') || doc.server !== server ||
        ![0, 1].includes(doc.version) || !Object.hasOwn(doc, doc.version === 0 ? 'facts' : 'records')) throw failure('MEMORY_CORRUPT', 'Memory schema is invalid.');
    const data = doc.version === 0 ? doc.facts : doc.records;
    if (!Array.isArray(data) || data.length > MAX_RECORDS || data.some(record => !validateRecord(record, server)) || new Set(data.map(record => record.id)).size !== data.length) throw failure('MEMORY_CORRUPT', 'Memory records are invalid.');
    return { version: doc.version, data: clone(data) };
  }
  async function createExclusive(file, content) {
    // Publish only complete, fsynced recovery material, without replacing an
    // existing candidate. A crash after link() is repaired on the next start.
    const temp = file + '.stage-' + crypto.randomBytes(16).toString('hex') + '.tmp';
    let handle, created = false;
    try {
      await lockStillOwned();
      handle = await io.open(temp, flags.O_WRONLY | flags.O_CREAT | flags.O_EXCL | flags.O_NOFOLLOW, 0o600); created = true;
      await handle.writeFile(content); await handle.sync(); await handle.close(); handle = null;
      await lockStillOwned(); await io.link(temp, file);
      await lockStillOwned(); await io.unlink(temp); created = false;
      await syncDirectory();
    } finally {
      if (handle) await handle.close();
      if (created) { try { await lockStillOwned(); await io.unlink(temp); } catch (_) {} }
    }
  }
  async function repairPublishedStages() {
    const prefix = path.basename(filename) + '.';
    const pattern = /^(?:import-intent|legacy-[a-f0-9]{64}\.json|recovery-[a-f0-9]{24}\.json)\.stage-[a-f0-9]{32}\.tmp$/u;
    for (const name of await io.readdir(dir)) {
      if (!name.startsWith(prefix) || !pattern.test(name.slice(prefix.length))) continue;
      const staged = path.join(dir, name), target = staged.replace(/\.stage-[a-f0-9]{32}\.tmp$/u, '');
      const stagedStat = await io.lstat(staged); let targetStat;
      try { targetStat = await io.lstat(target); } catch (error) { if (isMissing(error)) continue; throw error; }
      if (!stagedStat.isFile() || stagedStat.isSymbolicLink() || !sameInode(stagedStat, targetStat) || stagedStat.nlink !== 2 || (stagedStat.mode & 0o077) !== 0) continue;
      await lockStillOwned(); await io.unlink(staged); await syncDirectory();
    }
  }
  async function ensureExactFile(file, content) {
    try { await createExclusive(file, content); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const existing = await readRegular(file, MAX_BYTES + 4096);
      if (!existing.content.equals(Buffer.from(content))) throw failure('MEMORY_IMPORT_CONFLICT', 'Existing import recovery material conflicts; operator inspection is required.');
    }
  }
  function canonicalRecords(rows) { return JSON.stringify(rows.map(r => Object.fromEntries(Object.entries(r).sort()))); }
  function mirrorBytes(snapshot, generatedAt) {
    return Buffer.from(JSON.stringify({ version: 2, server, revision: snapshot.revision, generatedAt, records: snapshot.records }, null, 2) + '\n');
  }
  function mirrorMatches(file, snapshot) {
    if (!file) return false;
    try {
      const doc = JSON.parse(file.content.toString('utf8'));
      return Boolean(doc && Object.keys(doc).sort().join(',') === 'generatedAt,records,revision,server,version' && doc.version === 2 && doc.server === server &&
        doc.revision === snapshot.revision && Number.isSafeInteger(doc.generatedAt) && doc.generatedAt >= 0 && Array.isArray(doc.records) &&
        doc.records.length === snapshot.records.length && doc.records.every(r => validateRecord(r, server)) && canonicalRecords(doc.records) === canonicalRecords(snapshot.records));
    } catch (_) { return false; }
  }
  async function writeMirror(snapshot) {
    const generatedAt = now();
    if (!Number.isSafeInteger(generatedAt) || generatedAt < 0) throw failure('MEMORY_WRITE_FAILED', 'Memory clock is invalid.');
    const serialized = mirrorBytes(snapshot, generatedAt);
    const tmp = filename + '.' + crypto.randomBytes(16).toString('hex') + '.tmp';
    let handle, created = false, renamed = false, stage = 'write';
    try {
      await lockStillOwned();
      await readRegular(filename, MAX_BYTES + 4096, true);
      handle = await io.open(tmp, flags.O_WRONLY | flags.O_CREAT | flags.O_EXCL | flags.O_NOFOLLOW, 0o600); created = true;
      await handle.writeFile(serialized); stage = 'sync'; await handle.sync();
      await handle.close(); handle = null; await lockStillOwned();
      stage = 'rename'; await io.rename(tmp, filename); renamed = true;
      stage = 'directory_sync'; await syncDirectory();
      mirrorState = 'synchronized'; mirrorRevision = snapshot.revision; lastMirrorAt = generatedAt;
    } catch (error) {
      mirrorState = renamed || stage === 'rename' ? 'indeterminate' : 'pending';
      if (mirrorState === 'indeterminate') mirrorRevision = null;
      throw failure(error.code === 'MEMORY_LOCKED' ? error.code : renamed ? 'MEMORY_DURABILITY_UNKNOWN' : stage === 'sync' ? 'MEMORY_SYNC_FAILED' : stage === 'rename' ? 'MEMORY_RENAME_FAILED' : 'MEMORY_WRITE_FAILED', 'JSON mirror synchronization failed; SQLite may already be committed.', error);
    } finally {
      if (handle) { try { await handle.close(); } catch (_) {} }
      if (created && !renamed) { try { await lockStillOwned(); await io.unlink(tmp); } catch (_) {} }
    }
  }
  async function prepareIntent(file) {
    const legacy = file ? decode(file.content) : null;
    const hash = file ? crypto.createHash('sha256').update(file.content).digest('hex') : null;
    const createdAt = now();
    if (!Number.isSafeInteger(createdAt) || createdAt < 0) throw failure('MEMORY_INIT_FAILED', 'Memory clock is invalid.');
    const intent = { version: 1, server, legacyHash: hash, createdAt };
    if (file) await ensureExactFile(filename + '.legacy-' + hash + '.json', file.content);
    await ensureExactFile(intentName, Buffer.from(JSON.stringify(intent)));
    return { intent, legacy };
  }
  async function readIntent() {
    const file = await readRegular(intentName, 4096, true);
    if (!file) return null;
    let intent;
    try { intent = JSON.parse(file.content.toString('utf8')); } catch (_) { throw failure('MEMORY_IMPORT_CONFLICT', 'Import intent is invalid.'); }
    if (!intent || Object.keys(intent).sort().join(',') !== 'createdAt,legacyHash,server,version' || intent.version !== 1 || intent.server !== server || !Number.isSafeInteger(intent.createdAt) || intent.createdAt < 0 || !(intent.legacyHash === null || HASH.test(intent.legacyHash))) throw failure('MEMORY_IMPORT_CONFLICT', 'Import intent is invalid.');
    let legacy = null;
    if (intent.legacyHash) {
      const backup = await readRegular(filename + '.legacy-' + intent.legacyHash + '.json', MAX_BYTES);
      if (crypto.createHash('sha256').update(backup.content).digest('hex') !== intent.legacyHash) throw failure('MEMORY_IMPORT_CONFLICT', 'Legacy backup integrity check failed.');
      legacy = decode(backup.content);
    }
    return { intent, legacy };
  }
  async function initializeStorage() {
    try { require('node:sqlite'); } catch (_) { throw failure('MEMORY_INIT_FAILED', 'SQLite memory storage requires Node.js 22.13 or newer.'); }
    await ensureDirectory(); await acquire(); await repairPublishedStages();
    let marker = await readIntent();
    const json = await readRegular(filename, MAX_BYTES + 4096, true);
    let stat;
    try { stat = await io.lstat(dbFilename); } catch (error) { if (!isMissing(error)) throw error; }
    for (const suffix of ['-journal', '-wal', '-shm']) {
      let sidecar; try { sidecar = await io.lstat(dbFilename + suffix); } catch (error) { if (!isMissing(error)) throw error; }
      if (sidecar && (!sidecar.isFile() || sidecar.isSymbolicLink() || sidecar.nlink !== 1 || (sidecar.mode & 0o077) !== 0)) throw failure('MEMORY_CORRUPT', 'Database sidecar has unsafe type or permissions.');
    }
    if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0)) throw failure('MEMORY_CORRUPT', 'Database file has unsafe type or permissions.');
    if (!stat) {
      if (!marker) {
        const prefix = path.basename(filename) + '.';
        const material = (await io.readdir(dir)).filter(name => name.startsWith(prefix) && /^(?:legacy-[a-f0-9]{64}\.json|recovery-[a-f0-9]{24}\.json|corrupt-.*)$/u.test(name.slice(prefix.length)));
        if (material.length) {
          if (!json) throw failure('MEMORY_IMPORT_CONFLICT', 'Recovery files exist without a primary store; operator inspection is required.');
          const hash = crypto.createHash('sha256').update(json.content).digest('hex');
          if (material.some(name => name !== prefix + 'legacy-' + hash + '.json')) throw failure('MEMORY_IMPORT_CONFLICT', 'Multiple recovery sources conflict; operator inspection is required.');
        }
        marker = await prepareIntent(json);
      }
      await lockStillOwned();
      const handle = await io.open(dbFilename, flags.O_WRONLY | flags.O_CREAT | flags.O_EXCL | flags.O_NOFOLLOW, 0o600);
      try { await handle.sync(); } finally { await handle.close(); }
      await syncDirectory(); stat = await io.lstat(dbFilename);
    }
    if (stat.size === 0 && !marker) throw failure('MEMORY_CORRUPT', 'An existing empty database requires operator inspection.');
    await lockStillOwned();
    database = databaseFactory();
    try {
      try { dbSnapshot = await database.initialize({ filename: dbFilename, scope: server, create: stat.size === 0 }); }
      catch (error) {
        if (!marker || error.code !== 'MEMORY_DB_SCHEMA') throw error;
        dbSnapshot = await database.initialize({ filename: dbFilename, scope: server, create: true });
      }
    } catch (error) { throw failure(error.code || 'MEMORY_DB_INIT_FAILED', 'SQLite database could not be opened safely.', error); }
    if (marker) {
      if (marker.legacy) {
        const op = marker.intent.legacyHash.slice(0, 32);
        if (dbSnapshot.revision === 0 && dbSnapshot.lastOperation === null) {
          await lockStillOwned();
          dbSnapshot = await database.commit({ expectedRevision: 0, operationId: op, records: marker.legacy.data, updatedAt: marker.intent.createdAt });
        } else if (dbSnapshot.revision !== 1 || dbSnapshot.lastOperation !== op || dbSnapshot.updatedAt !== marker.intent.createdAt ||
          canonicalRecords(dbSnapshot.records) !== canonicalRecords(marker.legacy.data)) {
          throw failure('MEMORY_IMPORT_CONFLICT', 'Database conflicts with an unfinished legacy import.');
        }
        recovery = 'legacy_imported';
      } else if (dbSnapshot.revision !== 0) throw failure('MEMORY_IMPORT_CONFLICT', 'Database conflicts with unfinished initialization.');
    } else if (json) {
      let parsed;
      try { parsed = JSON.parse(json.content.toString('utf8')); } catch (_) {}
      if (parsed && (parsed.version === 0 || parsed.version === 1)) throw failure('MEMORY_IMPORT_CONFLICT', 'A legacy JSON file and an existing database conflict; operator inspection is required.');
    }
    records = clone(dbSnapshot.records); schemaVersion = 1; lastCommitAt = dbSnapshot.updatedAt || null;
    const matches = mirrorMatches(json, dbSnapshot);
    if (marker && json && !matches) {
      const expectedLegacyHash = marker.intent.legacyHash;
      if (!expectedLegacyHash || crypto.createHash('sha256').update(json.content).digest('hex') !== expectedLegacyHash) throw failure('MEMORY_IMPORT_CONFLICT', 'JSON conflicts with the pending import; operator inspection is required.');
    }
    if (!matches) {
      if (json && !marker) {
        // Preserve malformed or mismatched material before rebuilding from the authoritative database.
        await createExclusive(filename + '.recovery-' + crypto.randomBytes(12).toString('hex') + '.json', json.content);
      }
      await writeMirror(dbSnapshot); if (recovery === 'none') recovery = 'mirror_rebuilt';
    } else { mirrorState = 'synchronized'; mirrorRevision = dbSnapshot.revision; lastMirrorAt = JSON.parse(json.content.toString('utf8')).generatedAt; }
    if (marker) { await lockStillOwned(); await io.unlink(intentName); await syncDirectory(); }
  }
  function initialize() {
    if (initPromise) return initPromise;
    if (state !== 'new') return Promise.reject(failure('MEMORY_INIT_FAILED', 'Memory store cannot be initialized in its current state.'));
    state = 'initializing';
    const startedAt = performance.now();
    emit('info', 'INITIALIZATION_STARTED');
    initPromise = (async () => {
      try {
        await initializeStorage();
        state = 'ready'; durability = 'fully_synchronized';
        emit('info', 'INITIALIZATION_COMPLETED', {
          durationMs: Math.max(0, performance.now() - startedAt),
          count: records.length,
          revision: dbSnapshot && dbSnapshot.revision || 0,
          state
        });
      } catch (error) {
        state = 'failed'; durability = 'failed'; fault = error.code && error.code.startsWith('MEMORY_') ? error : failure('MEMORY_INIT_FAILED', 'Memory initialization failed.', error);
        emit('error', 'INITIALIZATION_FAILED', {
          durationMs: Math.max(0, performance.now() - startedAt),
          state,
          error: fault
        });
        let workerClosed = !database;
        if (database) { try { await database.close(); database = null; workerClosed = true; } catch (_) {} }
        // A worker whose shutdown is uncertain must not outlive its lock.
        if (lock && workerClosed) { try { await release(); } catch (_) {} }
        throw fault;
      }
      return status();
    })();
    return initPromise;
  }
  function status() {
    return { state, writable: state === 'ready', schemaVersion, count: records.length, pending, queueCapacity: queueLimit,
      queuedBytes: bytes, queueByteCapacity: queueBytes, saturated, failed, writer: lock ? (lockUncertain ? 'uncertain' : 'owned') : 'not_owned',
      durability, lastCommitAt, lastMirrorAt, databaseState: database ? (state === 'ready' ? 'open' : state) : (state === 'closed' ? 'closed' : 'unavailable'), databaseRevision: dbSnapshot && dbSnapshot.revision, mirrorState, mirrorRevision, recovery, activeBatch, lastError: fault ? { code: fault.code, message: fault.message } : null,
      metrics: { batches, totalQueueWaitMs, totalPersistenceMs } };
  }
  function enqueue(kind, payload, size = 0) {
    if (closeRequested || state !== 'ready') return Promise.reject(failure(closeRequested || state === 'closing' || state === 'closed' ? 'MEMORY_READ_ONLY' : (fault && fault.code || 'MEMORY_INIT_FAILED'), 'Memory store is not ready for operations.'));
    if (pending >= queueLimit || bytes + size > queueBytes) {
      const wasSaturated = saturated;
      saturated = true;
      if (!wasSaturated) emit('warn', 'QUEUE_SATURATED', { pending, queuedBytes: bytes, activeCount: activeBatch });
      return Promise.reject(failure('MEMORY_QUEUE_FULL', 'Memory operation queue is full.'));
    }
    pending++; bytes += size;
    const result = new Promise((resolve, reject) => queue.push({ kind, payload, size, resolve, reject, queuedAt: performance.now() }));
    if (!running && !scheduled) { scheduled = true; setImmediate(drain); }
    return result;
  }
  function settle(item, error, result) {
    pending--; bytes -= item.size;
    if (pending < queueLimit && bytes < queueBytes) saturated = false;
    if (error) { failed++; item.reject(error); } else item.resolve(result);
  }
  function makeSample(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['category', 'player', 'content', 'source', 'confidence', 'explicitlyConfirmed'].includes(key))) throw TypeError('Invalid memory record');
    const { category, player = null, content, source, confidence, explicitlyConfirmed = false } = input;
    const time = now();
    const sample = { id: crypto.randomBytes(16).toString('hex'), server, category, player, content, source, confidence, explicitlyConfirmed,
      createdAt: time, lastConfirmedAt: time, reviewAt: category === 'proactive_preference' ? Number.MAX_SAFE_INTEGER : time + (['player_interest', 'player_language', 'player_project', 'player_experience', 'player_communication_style', 'conversation_history', 'interaction_topic', 'proactive_contact'].includes(category) ? YEAR_MS : REVIEW_MS) };
    if (!validateRecord(sample, server)) throw TypeError('Invalid memory record');
    return sample;
  }
  function applyPut(next, sample) {
    const { category, player, content, source, lastConfirmedAt: time } = sample;
    const existing = next.find(r => r.category === category && r.player === player && r.content === content && r.source === source);
    const singleValue = ['question_clans', 'player_language', 'player_project', 'player_experience', 'player_communication_style', 'conversation_history'].includes(category);
    next = next.filter(r => !singleValue || r.category !== category || r.player !== player || r.content === content);
    if (existing) {
      const item = next.find(r => r.id === existing.id);
      if (time < item.lastConfirmedAt) throw failure('MEMORY_WRITE_FAILED', 'Memory clock moved backwards.');
      item.lastConfirmedAt = time; item.reviewAt = sample.reviewAt;
    } else next.push({ ...sample });
    while (next.length > MAX_RECORDS) {
      const index = next.findIndex(r => r.category !== 'proactive_preference');
      if (index < 0) throw failure('MEMORY_WRITE_FAILED', 'Memory capacity exhausted.');
      next.splice(index, 1);
    }
    return next;
  }
  async function persist(next) {
    const start = performance.now();
    const operationLogger = diagnostics && logger && typeof logger.newId === 'function'
      ? diagnostics.child({ traceId: logger.newId(), operationId: logger.newId() })
      : diagnostics;
    emit('debug', 'PERSISTENCE_STARTED', { count: next.length, pending, activeCount: activeBatch }, operationLogger);
    try {
      await lockStillOwned();
      const updatedAt = now(), operationId = crypto.randomBytes(16).toString('hex');
      if (!Number.isSafeInteger(updatedAt) || updatedAt < 0) throw failure('MEMORY_WRITE_FAILED', 'Memory clock is invalid.');
      let result;
      try { result = await database.commit({ expectedRevision: dbSnapshot.revision, operationId, records: next, updatedAt }); }
      catch (error) {
        fault = error; state = 'degraded'; durability = error.code === 'MEMORY_DB_INDETERMINATE' ? 'indeterminate' : 'failed';
        emit('error', 'DATABASE_COMMIT_FAILED', { count: next.length, state, error }, operationLogger);
        throw error;
      }
      dbSnapshot = result; records = clone(result.records); lastCommitAt = updatedAt; batches++;
      emit('debug', 'DATABASE_COMMIT_COMPLETED', {
        revision: result.revision, count: records.length,
        durationMs: Math.max(0, performance.now() - start), replayed: Boolean(result.replayed)
      }, operationLogger);
      mirrorState = 'pending'; durability = 'database_committed_json_pending';
      try {
        await writeMirror(dbSnapshot); durability = 'fully_synchronized';
        emit('debug', 'MIRROR_SYNCHRONIZED', {
          revision: result.revision, count: records.length,
          durationMs: Math.max(0, performance.now() - start), state: durability
        }, operationLogger);
        return { state: 'fully_synchronized', revision: result.revision };
      } catch (error) {
        fault = error; state = 'degraded';
        emit('error', 'MIRROR_SYNC_FAILED', {
          revision: result.revision, count: records.length, state: durability, error
        }, operationLogger);
        return { state: 'database_committed_json_pending', revision: result.revision, error: error.code };
      }
    } finally { totalPersistenceMs += Math.max(0, performance.now() - start); }
  }
  function snapshot(options = {}) {
    const time = now(), { player, category, includeExpired = false } = options;
    return records.filter(r => (player === undefined || r.player === player) && (!category || r.category === category) && (includeExpired || r.reviewAt > time)).map(r => ({
      ...r, confidence: r.reviewAt <= time ? 'expired' : r.confidence,
      conflict: !['question_clans', 'player_interest', 'interaction_topic', 'proactive_contact'].includes(r.category) && records.some(other => other.category === r.category && other.player === r.player && other.content !== r.content && other.reviewAt > time)
    }));
  }
  async function exportSnapshot() {
    await lockStillOwned();
    const target = filename + '.export-' + crypto.randomBytes(12).toString('hex') + '.json';
    const content = JSON.stringify({ version: 1, server, records }, null, 2);
    let handle;
    try {
      handle = await io.open(target, flags.O_WRONLY | flags.O_CREAT | flags.O_EXCL | (flags.O_NOFOLLOW || 0), 0o600);
      await handle.writeFile(content); await handle.sync(); await handle.close(); handle = null; await syncDirectory();
      return target;
    } catch (error) { throw failure('MEMORY_WRITE_FAILED', 'Export failed or its durability is uncertain; inspect the export directory.', error); }
    finally { if (handle) { try { await handle.close(); } catch (_) {} } }
  }
  async function drain() {
    scheduled = false; if (running) return; running = true;
    try {
      while (queue.length) {
        const first = queue.shift(), group = [first];
        if (first.kind === 'put') while (group.length < batchLimit && queue[0] && queue[0].kind === 'put') group.push(queue.shift());
        activeBatch = group.length;
        for (const item of group) totalQueueWaitMs += Math.max(0, performance.now() - item.queuedAt);
        try {
          if (fault) throw fault;
          try { await lockStillOwned(); } catch (error) {
            fault = error; durability = 'failed';
            if (state !== 'closing') state = 'degraded';
            throw error;
          }
          if (first.kind === 'put' || first.kind === 'forget' || first.kind === 'clear') {
            let next = clone(records);
            if (first.kind === 'put') for (const item of group) next = applyPut(next, item.payload);
            else if (first.kind === 'forget') next = next.filter(r => r.player !== first.payload && r.source !== 'player:' + first.payload);
            else next = [];
            const result = JSON.stringify(next) !== JSON.stringify(records) ? await persist(next) : { state: 'fully_synchronized', revision: dbSnapshot.revision };
            for (const item of group) settle(item, null, result);
          } else if (first.kind === 'list') settle(first, null, snapshot(first.payload));
          else if (first.kind === 'get') settle(first, null, snapshot({ includeExpired: true }).find(r => r.id === first.payload) || null);
          else if (first.kind === 'export') settle(first, null, await exportSnapshot());
          else settle(first, null, { state: 'fully_synchronized', revision: dbSnapshot && dbSnapshot.revision });
        } catch (error) { for (const item of group) settle(item, error); } finally { activeBatch = 0; }
      }
    } finally { running = false; }
  }
  function put(input) {
    let sample;
    try { sample = makeSample(input); } catch (error) { return Promise.reject(error); }
    return enqueue('put', sample, Buffer.byteLength(JSON.stringify(sample)));
  }
  function get(id) { if (!/^[a-f0-9]{32}$/u.test(id || '')) return Promise.reject(TypeError('Invalid record id')); return enqueue('get', id, 64); }
  function list(options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key => !['player', 'category', 'includeExpired'].includes(key)) ||
        (options.player !== undefined && (typeof options.player !== 'string' || !PLAYER.test(options.player))) ||
        (options.category !== undefined && (typeof options.category !== 'string' || !/^[a-z_]{1,64}$/u.test(options.category))) ||
        (options.includeExpired !== undefined && typeof options.includeExpired !== 'boolean')) return Promise.reject(TypeError('Invalid memory list filters'));
    return enqueue('list', { ...options }, Buffer.byteLength(JSON.stringify(options)) + 32);
  }
  function forgetPlayer(player) {
    if (typeof player !== 'string' || !PLAYER.test(player)) return Promise.reject(TypeError('Invalid player'));
    return enqueue('forget', player, 64);
  }
  function clear() { return enqueue('clear', null, 32); }
  function exportMemory() { return enqueue('export', null, 64); }
  function flush() { return enqueue('flush', null, 32); }
  function close({ timeoutMs = 10000 } = {}) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) return Promise.reject(TypeError('Invalid memory close timeout'));
    if (closingPromise) return closingPromise;
    if (state === 'new') return Promise.reject(failure('MEMORY_INIT_FAILED', 'Memory store is not initialized.'));
    if (state === 'closed') return Promise.resolve();
    closeRequested = true;
    const completion = (async () => {
      let error = null;
      if (state === 'initializing') { try { await initPromise; } catch (e) { error = e; } }
      const previous = state; state = 'closing';
      const barrier = new Promise((resolve, reject) => queue.push({ kind: 'close', size: 0, queuedAt: performance.now(), resolve, reject }));
      pending++;
      if (!running && !scheduled) { scheduled = true; setImmediate(drain); }
      try { await barrier; } catch (e) { error = error || e; }
      let workerClosed = !database;
      if (database) { try { await database.close(); database = null; workerClosed = true; } catch (e) { error = error || e; } }
      if (workerClosed) { try { await release(); } catch (e) { error = error || e; } }
      state = 'closed';
      if (error) throw error;
      if (previous !== 'ready') throw fault || failure('MEMORY_READ_ONLY', 'Memory store closed in a degraded state.');
    })();
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(failure('MEMORY_CLOSE_TIMEOUT', 'Memory close timed out; the lock remains held until the operation settles.')), timeoutMs); });
    closingPromise = Promise.race([completion, timeout]).finally(() => clearTimeout(timer));
    return closingPromise;
  }
  return { asyncOperations: true, initialize, put, get, list, forgetPlayer, clear, export: exportMemory, exportJSON: exportMemory, flush, close, status };
}
module.exports = { createAsyncMemoryStore, MAX_QUEUE, MAX_QUEUE_BYTES, MAX_BATCH };
