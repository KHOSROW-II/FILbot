'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
const { discover,timeline } = require('../src/diagnostics/log-timeline');
async function fixture(t) { const root=await fs.mkdtemp(path.join(os.tmpdir(),'filbot-privacy-')); t.after(()=>fs.rm(root,{recursive:true,force:true})); return root; }
async function allFiles(dir) { const result=[]; for(const entry of await fs.readdir(dir,{withFileTypes:true})) { const p=path.join(dir,entry.name); if(entry.isDirectory()) result.push(...await allFiles(p)); else if(entry.isFile()) result.push(p); } return result; }
test('allowlist redacts fake credentials before active, archive, tail recovery and CLI representations', async t => {
  const root=await fixture(t), secrets=['FAKEPASS-7491','FAKEKEY-7214','FAKETOKEN-4612','FAKEAUTH-9385'];
  const details={password:secrets[0],apiKey:secrets[1],token:secrets[2],headers:{authorization:secrets[3]},message:secrets.join(' '),error:new Error(secrets.join(' ')),count:9};
  const logger=createStructuredLogger({directory:root,maxFileEvents:1});
  logger.chat.info('MESSAGE_RECEIVED',details); await logger.flush(); logger.chat.info('MESSAGE_RECEIVED',details); await logger.flush();
  const active=logger.status().subsystems.chat.file; await logger.close();
  const activeText=await fs.readFile(active,'utf8'); await fs.appendFile(active,activeText.slice(0,80));
  const recovery=createStructuredLogger({directory:root}); await recovery.close();
  const artifacts=await allFiles(root); assert.ok(artifacts.some(f=>f.endsWith('.gz'))); assert.ok(artifacts.some(f=>f.endsWith('journal.jsonl'))); assert.ok(artifacts.some(f=>f.endsWith('tail.data')));
  for(const file of artifacts) { const raw=await fs.readFile(file); const data=file.endsWith('.gz')?zlib.gunzipSync(raw).toString():raw.toString(); for(const secret of secrets) assert.ok(!data.includes(secret),file); }
  for (const command of ['status','verify','cleanup','recover']) {
    const script=command==='status'?'tools/logs-status.js':'tools/logs-admin.js'; const args=command==='status'?['--root',root]:[command,'--root',root];
    const r=spawnSync(process.execPath,[script,...args],{encoding:'utf8'}); for(const secret of secrets) assert.ok(!(r.stdout+r.stderr).includes(secret),command);
  }
});
test('concurrent async sessions keep trace and operation IDs isolated across subsystems', async t => {
  const root=await fixture(t), logger=createStructuredLogger({directory:root}), inputs=Array.from({length:12},()=>({sessionId:logger.newId(),traceId:logger.newId(),operationId:logger.newId()}));
  await Promise.all(inputs.map((binding,i)=>logger.withTrace(async()=>{ logger.chat.info('MESSAGE_RECEIVED',{count:i}); await new Promise(r=>setTimeout(r,i%3)); logger.ai.info('REQUEST_STARTED',{count:i}); await Promise.resolve(); logger.database.info('INITIALIZATION_COMPLETED',{count:i}); },binding)));
  await logger.close(); const rows=[]; for await(const row of timeline(await discover(root),{}, {matched:0,partial:0,malformed:0,archives:0})) rows.push(row);
  assert.equal(rows.length,36); for(const [i,binding] of inputs.entries()) { const group=rows.filter(row=>row.context.count===i); assert.equal(group.length,3); assert.deepEqual(new Set(group.map(row=>row.subsystem)),new Set(['minecraft.chat','ai.requests','storage.database'])); for(const row of group) for(const k of Object.keys(binding)) assert.equal(row[k],binding[k]); }
});
test('craft lifecycle adapter correlates safe milestone events without leaking inventory or identity', async t => {
  const root=await fixture(t), logger=createStructuredLogger({directory:root}), { recordAgentEvent }=require('../src/diagnostics/agent-events');
  const binding={sessionId:logger.newId(),traceId:logger.newId(),operationId:logger.newId()};
  const diagnostic=(subsystem,level,event,details,bound)=>logger.child(subsystem,bound)[level](event,details);
  logger.withTrace(()=>{ recordAgentEvent({type:'progress',stage:'crafting',item:'FAKESECRET-inventory'},diagnostic,binding); recordAgentEvent({type:'decision',action:'craft_item',status:'success',item:'FAKESECRET-inventory'},diagnostic,binding); },binding);
  await logger.close(); const file=logger.status().subsystems.inventory.file, raw=await fs.readFile(file,'utf8'); const rows=raw.trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(r=>r.event),['CRAFT_STARTED','CRAFT_FINISHED']); assert.deepEqual(rows[1].context,{success:true}); assert.doesNotMatch(raw,/FAKESECRET/);
  for(const row of rows) for(const key of Object.keys(binding)) assert.equal(row[key],binding[key]);
});
