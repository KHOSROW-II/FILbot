'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const { Worker } = require('node:worker_threads');
// Each client has a private owner token. SQLite serializes clients across
// workers and processes. Pending/abandoned rows are never released by age.
function createStorageCoordinator(root, { capacity = Number.MAX_SAFE_INTEGER, timeoutMs = 10000 } = {}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw TypeError('Invalid coordinator timeout');
  const worker = new Worker(path.join(__dirname,'storage-coordinator-worker.js'), { workerData:{root:path.resolve(root), actor:crypto.randomBytes(16).toString('hex'), capacity} });
  const requests = new Map(); let next=0, dead=false;
  function failAll(code = 'COORD_WORKER_FAILED') {
    dead=true;
    for(const item of requests.values()) { clearTimeout(item.timer); item.reject(Object.assign(Error(code),{code})); }
    requests.clear();
  }
  worker.on('message', result=> { const item=requests.get(result.id); if(!item)return; requests.delete(result.id); clearTimeout(item.timer); if(result.ok)item.resolve(result.value); else item.reject(Object.assign(Error(result.code),{code:result.code,storageErrorClass:result.causeClass,storageErrorCode:result.causeCode})); });
  worker.on('error',()=>failAll()); worker.on('exit',()=>{if(!dead)failAll();});
  function call(method,input) {
    if(dead || requests.size>=256) return Promise.reject(Object.assign(Error('Coordinator unavailable'),{code:'COORD_WORKER_FAILED'}));
    const id=++next;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{ if(!requests.has(id))return; failAll('COORD_REQUEST_TIMEOUT'); void worker.terminate(); },timeoutMs);
      requests.set(id,{resolve,reject,timer});
      try { worker.postMessage({id,method,input}); }
      catch(e) { requests.delete(id); clearTimeout(timer); reject(e); }
    });
  }
  const ready=call('initialize');
  let closePromise = null;
  async function invoke(method,input) { await ready; return call(method,input); }
  return { ready, status:()=>invoke('status'), reserve:(bytes,kind)=>invoke('reserve',{bytes,kind}),
    start:id=>invoke('transition',{id,state:'started'}), complete:id=>invoke('transition',{id,state:'completed'}),
    commit:(id,actual)=>invoke('transition',{id,state:'committed',actual}), release:id=>invoke('transition',{id,state:'released'}),
    fail:id=>invoke('transition',{id,state:'failed'}), reconcile:()=>invoke('reconcile'),
    acquire:(name,kind)=>invoke('acquire',{name,kind}), releaseLease:name=>invoke('releaseLease',{name}),
    async close(){
      if (closePromise) return closePromise;
      closePromise = (async () => {
        // Initialization failures cannot be recovered through this worker;
        // terminate it to release any partially opened database handles.
        try { await ready; }
        catch (error) { dead = true; await worker.terminate(); throw error; }
        // A rejected close (for example COORD_PENDING_LEASE) is recoverable:
        // keep the worker alive so the owner can release resources and retry.
        await call('close');
        dead = true;
        await worker.terminate();
      })();
      try { return await closePromise; }
      catch (error) { closePromise = null; throw error; }
    } };
}
module.exports = { createStorageCoordinator };
