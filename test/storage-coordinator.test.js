'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createStorageCoordinator } = require('../src/diagnostics/storage-coordinator');
async function fixture(t) { const dir=await fs.mkdtemp(path.join(os.tmpdir(),'filbot-coord-')); t.after(()=>fs.rm(dir,{recursive:true,force:true})); return dir; }
const code = (e, expected) => e.code===expected;
test('reservation state and ownership are transactional and capacity is durable', async t=>{
  const root=await fixture(t), a=createStorageCoordinator(root,{capacity:100}), b=createStorageCoordinator(root,{capacity:100});
  await Promise.all([a.ready,b.ready]); const r=await a.reserve(70,'stream');
  await assert.rejects(b.reserve(31,'stream'), e=>code(e,'COORD_CAPACITY_EXCEEDED'));
  await assert.rejects(b.release(r.id),e=>code(e,'COORD_NOT_OWNER'));
  await a.start(r.id); await assert.rejects(a.release(r.id),e=>code(e,'COORD_INVALID_TRANSITION'));
  await a.complete(r.id); await a.commit(r.id,40); assert.equal((await a.commit(r.id,40)).replayed,true);
  await assert.rejects(a.commit(r.id,41),e=>code(e,'COORD_CONFLICT'));
  const s=await b.status(); assert.equal(s.committedBytes,40); assert.equal(s.reservedBytes,0);
  await Promise.all([a.close(),b.close()]);
  const c=createStorageCoordinator(root,{capacity:100}); await c.ready; assert.equal((await c.status()).committedBytes,40); await c.close();
});
test('same-process concurrent clients serialize lease and capacity', async t=>{
  const root=await fixture(t), a=createStorageCoordinator(root,{capacity:10}), b=createStorageCoordinator(root,{capacity:10}); await Promise.all([a.ready,b.ready]);
  const results=await Promise.allSettled([a.reserve(7,'archive'),b.reserve(7,'archive')]); assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  const owner=results[0].status==='fulfilled'?a:b, other=owner===a?b:a, id=results.find(x=>x.status==='fulfilled').value.id;
  await owner.acquire('recovery','maintenance'); await assert.rejects(other.acquire('recovery','maintenance'),e=>code(e,'COORD_LEASE_BUSY'));
  await assert.rejects(other.releaseLease('recovery'),e=>code(e,'COORD_NOT_OWNER'));
  await owner.releaseLease('recovery'); await owner.release(id); await Promise.all([a.close(),b.close()]);
});
test('failed close keeps the coordinator usable for resource cleanup and retry', async t=>{
  const root=await fixture(t), coordinator=createStorageCoordinator(root);
  await coordinator.ready;
  await coordinator.acquire('admin_recovery','recovery');
  await assert.rejects(coordinator.close(),e=>code(e,'COORD_PENDING_LEASE'));
  assert.equal((await coordinator.status()).leases,1);
  await coordinator.releaseLease('admin_recovery');
  await coordinator.close();
});
test('separate process interruption preserves reservations and releases only proven stale leases', async t=>{
  const root=await fixture(t), modulePath=path.resolve('src/diagnostics/storage-coordinator.js');
  const script=`const {createStorageCoordinator}=require(${JSON.stringify(modulePath)}); (async()=>{const c=createStorageCoordinator(process.argv[1],{capacity:100}); await c.ready;const r=await c.reserve(80,'archive');await c.start(r.id);await c.acquire('recovery','recovery');process.send({ready:true});process.on('message',m=>{if(m==='kill')process.kill(process.pid,'SIGKILL')});})().catch(e=>{process.send({error:e.code||'unknown'});process.exitCode=2});`;
  const child=spawn(process.execPath,['-e',script,root],{stdio:['ignore','ignore','pipe','ipc']});
  t.after(()=>{if(child.exitCode===null && child.signalCode===null)child.kill('SIGKILL');});
  let stderr=''; child.stderr.on('data',chunk=>{stderr+=chunk});
  const ready=await Promise.race([
    once(child,'message').then(([message])=>message),
    once(child,'close').then(([exitCode,signal])=>({exitCode,signal,stderr}))
  ]);
  assert.deepEqual(ready,{ready:true},JSON.stringify(ready));
  const exited=once(child,'exit'); child.send('kill'); await exited;
  const c=createStorageCoordinator(root,{capacity:100}); await c.ready; const result=await c.reconcile();
  if(process.platform==='linux') assert.equal(result.interrupted,1); else assert.equal(result.ambiguous,true);
  const status=await c.status(); assert.equal(status.reservedBytes,80); assert.equal(status.leases,0);
  await assert.rejects(c.reserve(21,'archive'),e=>code(e,'COORD_CAPACITY_EXCEEDED'));
  if(process.platform==='linux') { await c.acquire('recovery','recovery'); await c.releaseLease('recovery'); }
  else await assert.rejects(c.acquire('recovery','recovery'),e=>code(e,'COORD_LEASE_BUSY'));
  assert.equal((await c.reconcile()).interrupted,0); await c.close();
});
test('unsafe roots and changed capacity fail closed', async t=>{
 const root=await fixture(t), a=createStorageCoordinator(root,{capacity:10}); await a.ready; await a.close();
 const b=createStorageCoordinator(root,{capacity:20}); await assert.rejects(b.ready,e=>code(e,'COORD_CAPACITY_MISMATCH')); await assert.rejects(b.close());
 const link=root+'-link'; await fs.symlink(root,link); t.after(()=>fs.unlink(link)); const c=createStorageCoordinator(link); await assert.rejects(c.ready,e=>code(e,'COORD_UNSAFE_DIRECTORY')); await assert.rejects(c.close());
});
test('unknown coordinator schema fails closed without replacing it', async t=>{
 const root=await fixture(t), c=createStorageCoordinator(root); await c.ready; await c.close();
 const dbPath=path.join(root,'.storage-coordinator','state.sqlite');
 const child=spawn(process.execPath,['-e',`const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.argv[1]);d.exec('PRAGMA user_version=99');d.close()`,dbPath],{stdio:'ignore'}); const [status]=await once(child,'exit'); assert.equal(status,0);
 const d=createStorageCoordinator(root); await assert.rejects(d.ready,e=>code(e,'COORD_UNSUPPORTED_SCHEMA')); await assert.rejects(d.close());
});
test('admin recovery respects another coordinator admin lease', async t=>{
 const root=await fixture(t); await fs.mkdir(path.join(root,'.owners'),{mode:0o700});
 const owner=createStorageCoordinator(root); await owner.ready; await owner.acquire('admin_recovery','recovery');
  try {
    const child=spawn(process.execPath,[path.resolve('tools/logs-admin.js'),'recover','--root',root,'--apply'],{stdio:['ignore','pipe','pipe']}); let stderr=''; child.stderr.on('data',x=>{stderr+=x;}); const [status]=await once(child,'close'); assert.equal(status,2); assert.match(stderr,/COORD_LEASE_BUSY/);
  } finally {
    await owner.releaseLease('admin_recovery');
    await owner.close();
  }
});
test('separate processes cannot concurrently over-reserve', async t=>{
 const root=await fixture(t), modulePath=path.resolve('src/diagnostics/storage-coordinator.js');
 const script=`const {createStorageCoordinator}=require(${JSON.stringify(modulePath)});const c=createStorageCoordinator(process.argv[1],{capacity:10});(async()=>{await c.ready;process.send('ready');process.on('message',async m=>{if(m==='go'){try{await c.reserve(7,'stream');process.send('reserved')}catch(e){process.send(e.code)}}else if(m==='stop')process.exit(0)});})().catch(()=>process.exit(2));`;
 const children=[0,1].map(()=>spawn(process.execPath,['-e',script,root],{stdio:['ignore','ignore','ignore','ipc']}));
 t.after(()=>children.forEach(c=>{if(c.exitCode===null && c.signalCode===null)c.kill('SIGKILL');}));
 await Promise.all(children.map(c=>once(c,'message')));
 const results=children.map(c=>once(c,'message')); children.forEach(c=>c.send('go'));
 const outcomes=(await Promise.all(results)).map(x=>x[0]).sort(); assert.deepEqual(outcomes,['COORD_CAPACITY_EXCEEDED','reserved']);
 const exits=children.map(c=>once(c,'exit')); children.forEach(c=>c.send('stop')); await Promise.all(exits);
 const check=createStorageCoordinator(root,{capacity:10}); await check.ready; assert.equal((await check.status()).reservedBytes,7); await check.close();
});
