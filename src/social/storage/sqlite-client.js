'use strict';

// One in-flight RPC: ordering and backpressure belong to the existing memory
// manager queue, not to a second unbounded worker message queue.
const { Worker } = require('node:worker_threads');
const path = require('node:path');
function createSqliteClient({ workerPath = path.join(__dirname, 'sqlite-worker.js') } = {}) {
  const worker = new Worker(workerPath);
  let sequence = 0, active = null, ended = false;
  function workerFailure() {
    ended = true;
    if (active) { const pending = active; active = null; const error = new Error('SQLite worker stopped; an in-flight transaction may be indeterminate.'); error.code = 'MEMORY_DB_INDETERMINATE'; pending.reject(error); }
  }
  worker.on('error', workerFailure);
  worker.on('exit', () => { if (!ended) workerFailure(); });
  worker.on('message', message => {
    if (!active || message.id !== active.id) { workerFailure(); void worker.terminate(); return; }
    const pending = active; active = null;
    if (message.error) { const e = new Error(message.error.message); e.code = message.error.code; pending.reject(e); }
    else pending.resolve(message.result);
  });
  function request(method, input = {}) {
    if (ended || active) { const e = new Error(ended ? 'SQLite worker is closed.' : 'SQLite worker already has an operation in flight.'); e.code = ended ? 'MEMORY_DB_CLOSED' : 'MEMORY_DB_BUSY'; return Promise.reject(e); }
    const id = ++sequence;
    return new Promise((resolve, reject) => { active = { id, resolve, reject }; try { worker.postMessage({ id, method, input }); } catch (_) { active = null; const e = new Error('SQLite worker request failed.'); e.code = 'MEMORY_DB_INDETERMINATE'; reject(e); } });
  }
  async function close() {
    if (ended) return;
    await request('close'); ended = true; await worker.terminate();
  }
  return { initialize: input => request('initialize', input), snapshot: () => request('snapshot'), commit: input => request('commit', input), close };
}
module.exports = { createSqliteClient };
