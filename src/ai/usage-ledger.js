'use strict';

// Process-scoped durable usage ledger used by token admission and the request manager.
// One bounded queue and one cooperative lock own one SQLite worker.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { Worker } = require('node:worker_threads');
const { validateReservation, validateSettlement, validateRateAdmission, validateRateSettlement } = require('./usage-record');
function fail(code, message) { const e = new Error(message); e.code = code; return e; }
function createUsageLedger({ directory, queueLimit = 64, queueBytes = 128 * 1024, initializationTimeoutMs = 30000, workerFactory = file => new Worker(file) } = {}) {
  if (typeof directory !== 'string' || !directory || /[\x00-\x1f\x7f]/u.test(directory) || !Number.isInteger(queueLimit) || queueLimit < 1 || queueLimit > 64 || !Number.isInteger(queueBytes) || queueBytes < 1024 || queueBytes > 128 * 1024 || !Number.isInteger(initializationTimeoutMs) || initializationTimeoutMs < 100 || initializationTimeoutMs > 120000 || typeof workerFactory !== 'function') throw TypeError('Invalid usage ledger configuration');
  const dir = path.resolve(directory), filename = path.join(dir, 'ai-usage.sqlite'), lockname = path.join(dir, '.ai-usage.lock'), recoveryName = path.join(dir, '.ai-usage.lock.recovery'), token = crypto.randomBytes(24).toString('hex');
  let state = 'new', fault = null, lock = null, worker = null, workerEnded = false, rpc = null, sequence = 0, bytes = 0, running = false, initPromise = null, closePromise = null, closing = false, emptyFileQuarantined = false, permissionsTightened = false;
  const queue = [];
  async function syncDir() { const h = await fsp.open(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW); try { await h.sync(); } finally { await h.close(); } }
  async function safeDir() {
    if (!fs.constants.O_NOFOLLOW || !fs.constants.O_DIRECTORY) throw fail('AI_LEDGER_FAILED', 'Platform does not support safe file operations');
    const root = path.parse(dir).root; let current = root;
    for (const part of dir.slice(root.length).split(path.sep).filter(Boolean)) {
      current = path.join(current, part);
      try { await fsp.mkdir(current, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
      const st = await fsp.lstat(current); if (!st.isDirectory() || st.isSymbolicLink()) throw fail('AI_LEDGER_INVALID', 'Unsafe ledger directory');
    }
    if (((await fsp.lstat(dir)).mode & 0o022) !== 0) throw fail('AI_LEDGER_INVALID', 'Unsafe ledger directory permissions');
  }
  // Existing Railway volumes may contain a database created by an older
  // release with a permissive umask. Open without following symlinks, verify
  // the inode, and only tighten permissions; never broaden access.
  async function securePrivateFile(target, label) {
    let handle;
    try {
      handle = await fsp.open(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    } catch (error) {
      if (error && error.code === 'ENOENT') return null;
      throw fail('AI_LEDGER_FILE_UNSAFE', label + ' cannot be opened safely');
    }
    try {
      const before = await handle.stat();
      if (!before.isFile() || before.nlink !== 1) throw fail('AI_LEDGER_FILE_UNSAFE', label + ' is not a private regular file');
      if ((before.mode & 0o077) !== 0) {
        try { await handle.chmod(0o600); } catch (_) {
          throw fail('AI_LEDGER_FILE_PERMISSIONS', label + ' permissions require manual repair');
        }
        permissionsTightened = true;
        await syncDir();
      }
      const after = await handle.stat();
      const linked = await fsp.lstat(target).catch(() => null);
      if (!linked || linked.isSymbolicLink() || !linked.isFile() || linked.nlink !== 1 ||
          linked.dev !== after.dev || linked.ino !== after.ino || (after.mode & 0o077) !== 0) {
        throw fail('AI_LEDGER_FILE_REPLACED', label + ' changed while permissions were verified');
      }
      return after;
    } catch (error) {
      if (error && typeof error.code === 'string' && error.code.startsWith('AI_LEDGER_')) throw error;
      throw fail('AI_LEDGER_FILE_UNSAFE', label + ' could not be verified safely');
    } finally {
      await handle.close();
    }
  }

  async function createEmptyLedgerFile() {
    await ownsLock();
    const handle = await fsp.open(filename,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { await handle.sync(); } finally { await handle.close(); }
    await syncDir();
  }

  async function ownsLock() {
    if (!lock) throw fail('AI_LEDGER_LOCKED', 'Ledger lock is not owned');
    let h;
    try {
      h = await fsp.open(lockname, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); const st = await h.stat();
      if (!st.isFile() || st.nlink !== 1 || st.size > 4096 || (st.mode & 0o077) || st.dev !== lock.dev || st.ino !== lock.ino) throw Error('unsafe lock');
      const data = JSON.parse(await h.readFile('utf8')); if (data.token !== token || data.pid !== process.pid) throw Error('lock changed');
    } catch (_) { throw fail('AI_LEDGER_LOCKED', 'Ledger lock ownership is uncertain'); }
    finally { if (h) await h.close(); }
  }
  async function release() { if (!lock) return; await ownsLock(); await fsp.unlink(lockname); lock = null; await syncDir(); }

  function processIsAlive(pid) {
    try { process.kill(pid, 0); return true; }
    catch (error) { return error && error.code !== 'ESRCH'; }
  }
  async function readLockSnapshot() {
    let h;
    try {
      h = await fsp.open(lockname, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const stat = await h.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096 || (stat.mode & 0o077)) {
        throw fail('AI_LEDGER_LOCKED', 'Existing ledger lock is unsafe; manual inspection is required');
      }
      const raw = await h.readFile('utf8');
      let data;
      try { data = JSON.parse(raw); } catch (_) {
        throw fail('AI_LEDGER_LOCKED', 'Existing ledger lock is invalid; manual inspection is required');
      }
      return { stat, raw, data };
    } catch (error) {
      if (error && error.code && error.code.startsWith('AI_LEDGER_')) throw error;
      if (error && error.code === 'ENOENT') throw error;
      throw fail('AI_LEDGER_LOCKED', 'Existing ledger lock cannot be inspected safely');
    } finally { if (h) await h.close(); }
  }
  async function createOwnedLock() {
    let h = await fsp.open(lockname, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try {
      lock = await h.stat();
      await h.writeFile(JSON.stringify({ pid: process.pid, hostname: os.hostname(), token }));
      await h.sync();
    } finally { await h.close(); }
    await syncDir();
    await ownsLock();
  }
  async function releaseRecoveryGuard(expected, recoveryToken) {
    let h;
    try {
      h = await fsp.open(recoveryName, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const stat = await h.stat();
      const data = JSON.parse(await h.readFile('utf8'));
      if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== expected.dev || stat.ino !== expected.ino ||
          data.token !== recoveryToken || data.pid !== process.pid || data.hostname !== os.hostname()) {
        throw fail('AI_LEDGER_LOCKED', 'Stale-lock recovery guard ownership is uncertain');
      }
    } catch (error) {
      if (error && error.code && error.code.startsWith('AI_LEDGER_')) throw error;
      throw fail('AI_LEDGER_LOCKED', 'Stale-lock recovery guard cannot be released safely');
    } finally { if (h) await h.close(); }
    await fsp.unlink(recoveryName);
    await syncDir();
  }
  async function acquireLock() {
    try { await createOwnedLock(); return; }
    catch (error) { if (!error || error.code !== 'EEXIST') throw error; }

    // Only one process may inspect and reclaim a stale lock at a time. The
    // main lock is still acquired with O_EXCL after recovery, so a live owner
    // can never be displaced by a competing startup.
    const recoveryToken = crypto.randomBytes(24).toString('hex');
    let recoveryHandle, recoveryStat;
    try {
      recoveryHandle = await fsp.open(recoveryName,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    } catch (error) {
      if (error && error.code === 'EEXIST') throw fail('AI_LEDGER_LOCKED', 'Another process is inspecting or recovering the usage-ledger lock');
      throw error;
    }
    try {
      recoveryStat = await recoveryHandle.stat();
      await recoveryHandle.writeFile(JSON.stringify({ pid: process.pid, hostname: os.hostname(), token: recoveryToken }));
      await recoveryHandle.sync();
    } finally { await recoveryHandle.close(); }
    await syncDir();

    try {
      let snapshot;
      try { snapshot = await readLockSnapshot(); }
      catch (error) {
        if (error && error.code === 'ENOENT') {
          await createOwnedLock();
          return;
        }
        throw error;
      }
      const owner = snapshot.data;
      if (!owner || owner.hostname !== os.hostname() || !Number.isSafeInteger(owner.pid) || owner.pid <= 1 ||
          typeof owner.token !== 'string' || !/^[a-f0-9]{48}$/u.test(owner.token) || processIsAlive(owner.pid)) {
        throw fail('AI_LEDGER_LOCKED', 'Usage-ledger lock belongs to a live, foreign or unverifiable process; manual inspection is required');
      }

      // Re-read and compare the inode and bytes before unlinking. If another
      // operator or process changed the lock, recovery stops without deleting it.
      const current = await readLockSnapshot();
      if (current.stat.dev !== snapshot.stat.dev || current.stat.ino !== snapshot.stat.ino || current.raw !== snapshot.raw) {
        throw fail('AI_LEDGER_LOCKED', 'Usage-ledger lock changed during stale-owner verification');
      }
      await fsp.unlink(lockname);
      await syncDir();
      try { await createOwnedLock(); }
      catch (error) {
        if (error && error.code === 'EEXIST') {
          throw fail('AI_LEDGER_LOCKED', 'Another process acquired the usage ledger during stale-lock recovery');
        }
        throw error;
      }
    } finally {
      if (recoveryStat) await releaseRecoveryGuard(recoveryStat, recoveryToken);
    }
  }

  function startWorker() {
    worker = workerFactory(path.join(__dirname, 'usage-ledger-worker.js'));
    function stopped() {
      workerEnded = true;
      if (rpc) { const item = rpc; rpc = null; item.reject(fail('AI_LEDGER_INDETERMINATE', 'Ledger worker stopped during an operation')); }
    }
    worker.on('error', stopped); worker.on('exit', () => { if (!workerEnded) stopped(); });
    worker.on('message', message => {
      if (!rpc || message.id !== rpc.id) { stopped(); void worker.terminate(); return; }
      const item = rpc; rpc = null;
      if (message.error) item.reject(fail(message.error.code, message.error.message)); else item.resolve(message.result);
    });
  }
  function request(method, input = {}) {
    if (!worker || workerEnded || rpc) return Promise.reject(fail('AI_LEDGER_FAILED', 'Ledger worker is unavailable or busy'));
    const id = ++sequence;
    return new Promise((resolve, reject) => { rpc = { id, resolve, reject }; try { worker.postMessage({ id, method, input }); } catch (_) { rpc = null; reject(fail('AI_LEDGER_INDETERMINATE', 'Ledger worker request failed')); } });
  }
  async function terminateWorker() {
    if (!worker) return true;
    const current = worker;
    try {
      await current.terminate();
      workerEnded = true;
      if (rpc) { const item = rpc; rpc = null; item.reject(fail('AI_LEDGER_TIMEOUT', 'Ledger worker was terminated after initialization timeout')); }
      worker = null;
      return true;
    } catch (_) {
      return false;
    }
  }
  async function closeWorker() {
    if (!worker) return;
    // An error event may precede the worker's actual exit; never release the
    // cooperative lock while it could still be executing SQLite operations.
    if (!workerEnded) { await request('close'); workerEnded = true; }
    await worker.terminate(); worker = null;
  }
  function initialize() {
    if (initPromise) return initPromise;
    if (state !== 'new') return Promise.reject(fail('AI_LEDGER_FAILED', 'Ledger cannot initialize'));
    state = 'initializing';
    initPromise = (async () => {
      try {
        await safeDir();
        await acquireLock();
        let stat, create = false;
        const sidecars = [];
        for (const suffix of ['-journal', '-wal', '-shm']) {
          const side = await securePrivateFile(filename + suffix, 'Ledger SQLite sidecar');
          if (side) sidecars.push({ suffix, size: side.size });
        }
        stat = await securePrivateFile(filename, 'Usage ledger file');
        if (!stat) {
          if (sidecars.length) throw fail('AI_LEDGER_SIDECAR_WITHOUT_FILE', 'SQLite sidecars exist without the main usage ledger; manual inspection is required');
          await createEmptyLedgerFile();
          create = true;
        } else if (stat.size === 0) {
          // A zero-byte file can be left behind if the process is killed after
          // creating the file but before SQLite initializes its schema. It is
          // safe to quarantine only when no journal/WAL/SHM could contain data.
          if (sidecars.length) throw fail('AI_LEDGER_EMPTY_WITH_SIDECARS', 'Empty usage ledger has SQLite sidecars; manual inspection is required');
          const quarantineName = filename + '.empty-' + Date.now() + '-' + token.slice(0, 12);
          const latest = await securePrivateFile(filename, 'Usage ledger file');
          if (!latest || latest.dev !== stat.dev || latest.ino !== stat.ino || latest.size !== 0) {
            throw fail('AI_LEDGER_FILE_REPLACED', 'Empty usage ledger changed before quarantine');
          }
          await fsp.rename(filename, quarantineName);
          await syncDir();
          const quarantined = await fsp.lstat(quarantineName);
          if (!quarantined.isFile() || quarantined.isSymbolicLink() || quarantined.nlink !== 1 ||
              quarantined.size !== 0 || (quarantined.mode & 0o077)) {
            throw fail('AI_LEDGER_EMPTY_RECOVERY_FAILED', 'Empty usage ledger quarantine could not be verified');
          }
          await createEmptyLedgerFile();
          stat = await fsp.lstat(filename);
          create = true;
          emptyFileQuarantined = true;
        }
        startWorker(); await ownsLock();
         let initTimer;
         try {
           await Promise.race([
             request('initialize', { filename, create }),
             new Promise((_, reject) => {
               initTimer = setTimeout(() => reject(fail('AI_LEDGER_TIMEOUT', 'Usage ledger initialization exceeded its deadline')), initializationTimeoutMs);
             })
           ]);
         } finally { clearTimeout(initTimer); }
         state = 'ready';
      } catch (e) {
        fault = e.code && e.code.startsWith('AI_LEDGER_') ? e : fail('AI_LEDGER_FAILED', 'Usage ledger initialization failed'); state = 'failed';
        let stopped = !worker;
        if (fault.code === 'AI_LEDGER_TIMEOUT') stopped = await terminateWorker();
        else { try { await closeWorker(); stopped = true; } catch (_) {} }
        if (stopped) { try { await release(); } catch (_) {} }
        throw fault;
      }
      return status();
    })(); return initPromise;
  }
  async function drain() {
    if (running) return; running = true;
    try {
      while (queue.length) {
        const item = queue.shift();
        try {
          if (fault) throw fault;
          await ownsLock(); const result = await request(item.method, item.input); item.resolve(result);
        } catch (e) {
          fault = e.code && e.code.startsWith('AI_LEDGER_') ? e : fail('AI_LEDGER_FAILED', 'Usage ledger operation failed'); state = 'degraded'; item.reject(fault);
        } finally { bytes -= item.size; }
      }
    } finally { running = false; }
  }
  function enqueue(method, input) {
    if (state !== 'ready' || closing) return Promise.reject(fault || fail('AI_LEDGER_FAILED', 'Usage ledger is not ready'));
    const size = Buffer.byteLength(JSON.stringify(input));
    if (queue.length + Number(running) >= queueLimit || bytes + size > queueBytes) return Promise.reject(fail('AI_LEDGER_FULL', 'Usage ledger queue is full'));
    bytes += size; const promise = new Promise((resolve, reject) => queue.push({ method, input, size, resolve, reject })); void drain(); return promise;
  }
  function reserve(input) { if (!validateReservation(input)) return Promise.reject(fail('AI_LEDGER_INVALID', 'Invalid usage reservation')); return enqueue('reserve', { ...input }); }
  function settle(input) { if (!validateSettlement(input)) return Promise.reject(fail('AI_LEDGER_INVALID', 'Invalid usage settlement')); return enqueue('settle', { ...input }); }
  function admitRate(input) {
    if (!validateRateAdmission(input)) return Promise.reject(fail('AI_LEDGER_INVALID', 'Invalid durable rate admission'));
    return enqueue('admitRate', { ...input, globalLimits: { ...input.globalLimits }, providerLimits: input.providerLimits && { ...input.providerLimits } });
  }
  function settleRate(input) {
    if (!validateRateSettlement(input)) return Promise.reject(fail('AI_LEDGER_INVALID', 'Invalid durable rate settlement'));
    return enqueue('settleRate', { ...input });
  }
  function recent(limit = 100) { if (!Number.isInteger(limit) || limit < 1 || limit > 100) return Promise.reject(fail('AI_LEDGER_INVALID', 'Invalid history limit')); return enqueue('recent', { limit }); }
  function summary(since = 0) { if (!Number.isSafeInteger(since) || since < 0) return Promise.reject(fail('AI_LEDGER_INVALID', 'Invalid summary window')); return enqueue('summary', { since }); }
  function status() { return { state, pending: queue.length + Number(running), queuedBytes: bytes, queueLimit, queueBytes, lock: lock ? 'owned_or_uncertain' : 'not_owned', lastError: fault && fault.code, emptyFileQuarantined, permissionsTightened }; }
  function close({ timeoutMs = 5000 } = {}) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) return Promise.reject(TypeError('Invalid ledger shutdown timeout'));
    if (closePromise) return closePromise; closing = true;
    const completion = (async () => {
      if (initPromise) try { await initPromise; } catch (_) {}
      while (running || queue.length) await new Promise(resolve => setTimeout(resolve, 1));
      await closeWorker(); await release(); const previous = state; state = 'closed'; if (fault || previous !== 'ready') throw fault || fail('AI_LEDGER_FAILED', 'Ledger did not close normally');
    })();
    let timer; const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(fail('AI_LEDGER_TIMEOUT', 'Ledger close timed out; lock remains held until work settles')), timeoutMs); });
    closePromise = Promise.race([completion, timeout]).finally(() => clearTimeout(timer)); return closePromise;
  }
  return { initialize, reserve, settle, admitRate, settleRate, recent, summary, status, close };
}
module.exports = { createUsageLedger };
