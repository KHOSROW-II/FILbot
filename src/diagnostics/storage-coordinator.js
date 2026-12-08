'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const { Worker } = require('node:worker_threads');
// Each client has a private owner token. SQLite serializes clients across
// workers and processes. Pending/abandoned rows are never released by age.
function createStorageCoordinator(root, { capacity = Number.MAX_SAFE_INTEGER } = {}) {
  const worker = new Worker(path.join(__dirname,'storage-coordinator-worker.js'), { workerData:{root:path.resolve(root), actor:crypto.randomBytes(16).toString('hex'), capacity} });
  const requests = new Map(); let next=0, dead=false;
  function failAll() { dead=true; for(const item of requests.values()) item.reject(Object.assign(Error('Coordinator worker unavailable'),{code:'COORD_WORKER_FAILED'})); requests.clear(); }
  worker.on('message', result=> { const item=requests.get(result.id); if(!item)return; requests.delete(result.id); if(result.ok)item.resolve(result.value); else item.reject(Object.assign(Error(result.code),{code:result.code})); });
  worker.on('error',failAll); worker.on('exit',()=>{if(!dead)failAll();});
  function call(method,input) { if(dead || requests.size>=256) return Promise.reject(Object.assign(Error('Coordinator unavailable'),{code:'COORD_WORKER_FAILED'})); const id=++next; return new Promise((resolve,reject)=>{requests.set(id,{resolve,reject}); try {worker.postMessage({id,method,input});} catch(e){requests.delete(id);reject(e);} }); }
  const ready=call('initialize');
  async function invoke(method,input) { await ready; return call(method,input); }
  return { ready, status:()=>invoke('status'), reserve:(bytes,kind)=>invoke('reserve',{bytes,kind}),
    start:id=>invoke('transition',{id,state:'started'}), complete:id=>invoke('transition',{id,state:'completed'}),
    commit:(id,actual)=>invoke('transition',{id,state:'committed',actual}), release:id=>invoke('transition',{id,state:'released'}),
    fail:id=>invoke('transition',{id,state:'failed'}), reconcile:()=>invoke('reconcile'),
    acquire:(name,kind)=>invoke('acquire',{name,kind}), releaseLease:name=>invoke('releaseLease',{name}),
    async close(){ try { await invoke('close'); } finally { dead=true; await worker.terminate(); } } };
}
module.exports = { createStorageCoordinator };
