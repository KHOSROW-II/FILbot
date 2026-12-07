'use strict';

// Experimental, deliberately not connected to the runtime until its lifecycle
// and all historical consumers have been migrated. This is not an adapter for
// the synchronous legacy store.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { validateRecord, MAX_RECORDS } = require('./memory-store');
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

function createAsyncMemoryStore({ directory, server, now = Date.now, io = fsp,
  queueLimit = MAX_QUEUE, queueBytes = MAX_QUEUE_BYTES, batchLimit = MAX_BATCH } = {}) {
  if (typeof directory !== 'string' || !directory || /[\x00-\x1f\x7f]/u.test(directory) ||
      !HASH.test(server || '') || typeof now !== 'function' || !io ||
      !Number.isInteger(queueLimit) || queueLimit < 1 || queueLimit > MAX_QUEUE ||
      !Number.isInteger(queueBytes) || queueBytes < 1024 || queueBytes > MAX_QUEUE_BYTES ||
      !Number.isInteger(batchLimit) || batchLimit < 1 || batchLimit > MAX_BATCH) throw TypeError('Invalid memory configuration');
  const dir = path.resolve(directory), filename = path.join(dir, server + '.json'), lockname = filename + '.lock';
  const token = crypto.randomBytes(24).toString('hex');
  let state = 'new', durability = 'uninitialized', records = [], schemaVersion = null;
  let fault = null, lastCommitAt = null, lock = null, initPromise = null, closingPromise = null;
  let pending = 0, bytes = 0, running = false, scheduled = false, saturated = false, failed = 0;
  let totalQueueWaitMs = 0, totalPersistenceMs = 0, batches = 0;
  const queue = [];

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
    } catch (error) { if (allowMissing && isMissing(error)) return null; throw error; }
    finally { if (handle) await handle.close(); }
  }
  async function lockStillOwned() {
    if (!lock) throw failure('MEMORY_LOCKED', 'No writer lock is owned.');
    try {
      const actual = await readRegular(lockname, 4096);
      const metadata = JSON.parse(actual.content.toString('utf8'));
      if (!sameInode(lock.stat, actual.stat) || metadata.token !== token || metadata.pid !== process.pid) throw Error('ownership mismatch');
    } catch (error) { throw failure('MEMORY_LOCKED', 'Writer lock ownership is uncertain or has been lost.', error); }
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
  function initialize() {
    if (initPromise) return initPromise;
    if (state !== 'new') return Promise.reject(failure('MEMORY_INIT_FAILED', 'Memory store cannot be initialized in its current state.'));
    state = 'initializing';
    initPromise = (async () => {
      try {
        await ensureDirectory(); await acquire();
        let file, loaded;
        try {
          file = await readRegular(filename, MAX_BYTES, true);
          loaded = file ? decode(file.content) : { version: 1, data: [] };
        } catch (error) {
          state = 'corrupt'; durability = 'failed'; fault = failure('MEMORY_CORRUPT', 'Memory file is unreadable or invalid; preserve and inspect it.', error);
          throw fault;
        }
        if (file) {
          let handle;
          try {
            handle = await io.open(filename, flags.O_RDONLY | flags.O_NOFOLLOW);
            if (!sameInode(file.stat, await handle.stat())) throw Error('memory file changed during initialization');
            await handle.sync(); await handle.close(); handle = null; await syncDirectory();
          } catch (error) { throw failure('MEMORY_INIT_FAILED', 'Could not synchronize the existing memory snapshot.', error); }
          finally { if (handle) await handle.close(); }
        }
        records = loaded.data; schemaVersion = loaded.version; state = 'ready'; durability = 'committed';
      } catch (error) {
        if (state !== 'corrupt') {
          state = 'failed'; durability = 'failed'; fault = error.code && error.code.startsWith('MEMORY_') ? error : failure('MEMORY_INIT_FAILED', 'Memory initialization failed.', error);
          // If acquisition failed part way, retain any uncertain lock rather
          // than deleting a lock without proven complete ownership.
          if (lock) { try { await release(); } catch (_) {} }
          throw fault;
        }
        throw error;
      }
      return status();
    })();
    return initPromise;
  }
  function status() {
    return { state, writable: state === 'ready', schemaVersion, count: records.length, pending, queueCapacity: queueLimit,
      queuedBytes: bytes, queueByteCapacity: queueBytes, saturated, failed, writer: lock ? 'owned' : 'not_owned',
      durability, lastCommitAt, lastError: fault ? { code: fault.code, message: fault.message } : null,
      metrics: { batches, totalQueueWaitMs, totalPersistenceMs } };
  }
  function enqueue(kind, payload, size = 0) {
    if (state !== 'ready') return Promise.reject(failure(state === 'closing' || state === 'closed' ? 'MEMORY_READ_ONLY' : (fault && fault.code || 'MEMORY_INIT_FAILED'), 'Memory store is not ready for operations.'));
    if (pending >= queueLimit || bytes + size > queueBytes) { saturated = true; return Promise.reject(failure('MEMORY_QUEUE_FULL', 'Memory operation queue is full.')); }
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
      createdAt: time, lastConfirmedAt: time, reviewAt: category === 'proactive_preference' ? Number.MAX_SAFE_INTEGER : time + (['player_interest', 'player_language', 'player_project', 'interaction_topic', 'proactive_contact'].includes(category) ? YEAR_MS : REVIEW_MS) };
    if (!validateRecord(sample, server)) throw TypeError('Invalid memory record');
    return sample;
  }
  function applyPut(next, sample) {
    const { category, player, content, source, lastConfirmedAt: time } = sample;
    const existing = next.find(r => r.category === category && r.player === player && r.content === content && r.source === source);
    const singleValue = ['question_clans', 'player_language', 'player_project'].includes(category);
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
    const serialized = JSON.stringify({ version: 1, server, records: next });
    if (Buffer.byteLength(serialized) > MAX_BYTES || next.some(r => !validateRecord(r, server))) throw failure('MEMORY_WRITE_FAILED', 'Memory snapshot is invalid or too large.');
    const tmp = filename + '.' + crypto.randomBytes(16).toString('hex') + '.tmp';
    let handle, created = false, renamed = false, stage = 'write';
    const start = performance.now();
    try {
      await lockStillOwned();
      // Check the destination again. A symbolic link or unsafe existing file
      // cannot be silently replaced by a normal mutation.
      await readRegular(filename, MAX_BYTES, true);
      handle = await io.open(tmp, flags.O_WRONLY | flags.O_CREAT | flags.O_EXCL | (flags.O_NOFOLLOW || 0), 0o600); created = true;
      await handle.writeFile(serialized); stage = 'sync'; await handle.sync();
      await handle.close(); handle = null;
      await lockStillOwned(); stage = 'rename'; await io.rename(tmp, filename); renamed = true;
      stage = 'directory_sync'; await syncDirectory();
      records = next; schemaVersion = 1; lastCommitAt = now(); durability = 'committed'; batches++;
    } catch (error) {
      // A failed rename can also be indeterminate on network filesystems:
      // the remote side may have applied it before the client saw an error.
      const uncertain = renamed || stage === 'rename';
      const code = renamed ? 'MEMORY_DURABILITY_UNKNOWN' : error.code === 'MEMORY_LOCKED' ? error.code : stage === 'sync' ? 'MEMORY_SYNC_FAILED' : stage === 'rename' ? 'MEMORY_RENAME_FAILED' : 'MEMORY_WRITE_FAILED';
      fault = failure(code, uncertain ? 'Snapshot replacement may have occurred; durability is indeterminate. Reopen and inspect the store.' : 'Memory snapshot did not commit.', error);
      state = 'degraded'; durability = uncertain ? 'indeterminate' : 'failed'; throw fault;
    } finally {
      totalPersistenceMs += Math.max(0, performance.now() - start);
      if (handle) { try { await handle.close(); } catch (_) {} }
      if (created && !renamed) { try { await io.unlink(tmp); } catch (_) {} }
    }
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
            if (JSON.stringify(next) !== JSON.stringify(records)) await persist(next);
            for (const item of group) settle(item, null, { durability: 'committed' });
          } else if (first.kind === 'list') settle(first, null, snapshot(first.payload));
          else if (first.kind === 'export') settle(first, null, await exportSnapshot());
          else settle(first, null, { durability: 'committed' });
        } catch (error) { for (const item of group) settle(item, error); }
      }
    } finally { running = false; }
  }
  function put(input) {
    let sample;
    try { sample = makeSample(input); } catch (error) { return Promise.reject(error); }
    return enqueue('put', sample, Buffer.byteLength(JSON.stringify(sample)));
  }
  function list(options = {}) { return enqueue('list', { ...options }, 128); }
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
    if (state === 'new' || state === 'initializing') return Promise.reject(failure('MEMORY_INIT_FAILED', 'Memory store is not initialized.'));
    if (state === 'closed') return Promise.resolve();
    const previous = state; state = 'closing';
    // Insert a barrier even when the queue is full: it has constant bounded
    // overhead and cannot permit a new user operation to bypass backpressure.
    const barrier = new Promise((resolve, reject) => queue.push({ kind: 'close', size: 0, queuedAt: performance.now(), resolve, reject }));
    pending++;
    if (!running && !scheduled) { scheduled = true; setImmediate(drain); }
    const completion = (async () => {
      let error = null;
      try { await barrier; } catch (e) { error = e; }
      try { await release(); } catch (e) { error = error || e; }
      state = 'closed';
      if (error) throw error;
      if (previous !== 'ready') throw fault || failure('MEMORY_READ_ONLY', 'Memory store closed in a degraded state.');
    })();
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(failure('MEMORY_CLOSE_TIMEOUT', 'Memory close timed out; the lock remains held until the operation settles.')), timeoutMs); });
    closingPromise = Promise.race([completion, timeout]).finally(() => clearTimeout(timer));
    return closingPromise;
  }
  return { initialize, put, list, forgetPlayer, clear, export: exportMemory, flush, close, status };
}
module.exports = { createAsyncMemoryStore, MAX_QUEUE, MAX_QUEUE_BYTES, MAX_BATCH };
