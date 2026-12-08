'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
const { cleanupPlan } = require('../src/diagnostics/log-cleanup-plan');
const { validateTailJournal } = require('../src/diagnostics/segment-tail-recovery');
async function fixture(t) { const root = await fs.mkdtemp(path.join(os.tmpdir(),'filbot-cleanup-')); t.after(() => fs.rm(root,{recursive:true,force:true})); return root; }
test('configured budget refuses logger before writing any artifacts', async t => {
  const root = await fixture(t);
  for (const options of [{maxTotalBytes:1},{reservedFreeBytes:1}]) assert.throws(() => createStructuredLogger({directory:root,...options}), {code:'LOG_BUDGET_UNSUPPORTED'});
  assert.deepEqual(await fs.readdir(root),[]);
});
test('recovery apply refuses configured quota without modifying disk', async t => {
  const root = await fixture(t), marker = path.join(root,'keep'); await fs.writeFile(marker,'important');
  const result = spawnSync(process.execPath, ['tools/logs-admin.js','recover','--root',root,'--apply'], {encoding:'utf8', env:{...process.env,FILBOT_LOG_MAX_TOTAL_BYTES:'1'}});
  assert.equal(result.status,2); assert.match(result.stderr,/budget cannot be enforced/); assert.deepEqual(await fs.readdir(root),['keep']); assert.equal(await fs.readFile(marker,'utf8'),'important');
});
test('cleanup audits valid expired only-copy, preserves it and remains idempotent', async t => {
  const root = await fixture(t), logger = createStructuredLogger({directory:root,maxFileEvents:1});
  logger.chat.info('MESSAGE_RECEIVED',{count:1}); await logger.flush(); logger.chat.info('MESSAGE_RECEIVED',{count:2}); await logger.close();
  const dir = path.join(root,'archive','minecraft','chat'), name = (await fs.readdir(dir)).find(n=>n.endsWith('.jsonl.gz')); assert.ok(name);
  const file = path.join(dir,name), original = await fs.readFile(file), now = Date.now()+40*86400000;
  const first = await cleanupPlan(root,{retentionDays:30,now,quotaPressure:true});
  assert.equal(first.decisions.length,1); assert.equal(first.decisions[0].verified,true); assert.equal(first.decisions[0].expired,true);
  assert.equal(first.decisions[0].reason,'ONLY_VERIFIED_COPY'); assert.equal(first.decisions[0].action,'retain');
  assert.deepEqual(await cleanupPlan(root,{retentionDays:30,now,quotaPressure:true}),first); assert.deepEqual(await fs.readFile(file),original);
});
test('journal accepts only supported forward transitions and rejects forged ordering', () => {
  const step = state => ({version:1, algorithm:'verified-newline-prefix-v1', state});
  const seq = ['CLAIMED','SOURCE_PRESERVED','TAIL_ISOLATED','REPRESENTATION_CREATED','METADATA_PUBLISHED','VERIFIED','COMPLETED'];
  for (let i=1;i<=seq.length;i++) assert.equal(validateTailJournal(seq.slice(0,i).map(step)),true);
  assert.equal(validateTailJournal(['CLAIMED','RESUME_SOURCE_VERIFIED','RESUME_TAIL_VERIFIED','RESUME_REPRESENTATION_VERIFIED','RESUME_METADATA_VERIFIED','COMPLETED'].map(step)),true);
  for (const invalid of [['CLAIMED','TAIL_ISOLATED'],['CLAIMED','CLAIMED'],['CLAIMED','SOURCE_PRESERVED','COMPLETED'],['CLAIMED','RESUME_TAIL_VERIFIED'],['CLAIMED','MANUAL_INSPECTION_REQUIRED']]) assert.throws(() => validateTailJournal(invalid.map(step)),/RESUME_JOURNAL_TRANSITION/);
});
test('cleanup dry run reports corrupt archived evidence without deletion or secret leakage', async t => {
  const root = await fixture(t), logger = createStructuredLogger({directory:root,maxFileEvents:1});
  logger.chat.info('MESSAGE_RECEIVED',{count:1}); await logger.flush(); logger.chat.info('MESSAGE_RECEIVED',{count:2}); await logger.close();
  const dir = path.join(root,'archive','minecraft','chat'), file = path.join(dir,(await fs.readdir(dir)).find(n=>n.endsWith('.jsonl.gz')));
  const secret='fake-password-private-832649'; await fs.writeFile(file,secret);
  const result = spawnSync(process.execPath,['tools/logs-admin.js','cleanup','--root',root,'--dry-run'],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr); const plan=JSON.parse(result.stdout).plan;
  assert.equal(plan.decisions.length,1); assert.equal(plan.decisions[0].action,'retain'); assert.equal(plan.decisions[0].verified,false);
  assert.doesNotMatch(result.stdout+result.stderr,/fake-password-private-832649/); assert.equal(await fs.readFile(file,'utf8'),secret);
});
test('verified duplicate still retained; active recovery claim blocks even inspection eligibility', async t => {
  const zlib=require('node:zlib'); const root=await fixture(t), logger=createStructuredLogger({directory:root,maxFileEvents:1});
  logger.chat.info('MESSAGE_RECEIVED',{count:1}); await logger.flush(); logger.chat.info('MESSAGE_RECEIVED',{count:2}); await logger.close();
  const dir=path.join(root,'archive','minecraft','chat'), name=(await fs.readdir(dir)).find(n=>n.endsWith('.jsonl.gz')), gz=path.join(dir,name), raw=gz.slice(0,-3);
  const meta=JSON.parse(await fs.readFile(gz+'.meta.json','utf8')); await fs.writeFile(raw,zlib.gunzipSync(await fs.readFile(gz)),{mode:0o600}); await fs.writeFile(raw+'.meta.json',JSON.stringify(meta),{mode:0o600});
  const now=Date.now()+40*86400000; let report=await cleanupPlan(root,{retentionDays:30,now});
  assert.equal(report.decisions[0].duplicateVerified,true); assert.equal(report.decisions[0].reason,'INODE_CONDITIONAL_UNLINK_UNAVAILABLE');
  const claim=path.join(root,'.owners',meta.applicationId+'.recovery'); await fs.writeFile(claim,'active-or-uncertain',{mode:0o600});
  report=await cleanupPlan(root,{retentionDays:30,now}); assert.equal(report.decisions[0].reason,'RECOVERY_CLAIM_PRESENT');
  assert.ok(await fs.stat(gz)); assert.ok(await fs.stat(raw));
});
test('environment quota cannot be bypassed by direct logger constructor', async t => {
  const root=await fixture(t); const code="const {createStructuredLogger}=require('./src/diagnostics/structured-logger');try{createStructuredLogger({directory:process.argv[1],maxTotalBytes:0});process.exit(3)}catch(e){if(e.code!=='LOG_BUDGET_UNSUPPORTED')process.exit(4)}";
  const child=spawnSync(process.execPath,['-e',code,root],{env:{...process.env,FILBOT_LOG_MAX_TOTAL_BYTES:'1'}}); assert.equal(child.status,0); assert.deepEqual(await fs.readdir(root),[]);
});
test('concurrent quota-enabled writers all fail before creating artifacts', async t => {
  const { spawn }=require('node:child_process'), { once }=require('node:events'), root=await fixture(t);
  const script="const {createStructuredLogger}=require('./src/diagnostics/structured-logger');try{createStructuredLogger({directory:process.argv[1]});process.exit(3)}catch(e){if(e.code!=='LOG_BUDGET_UNSUPPORTED')process.exit(4)}";
  const children=Array.from({length:6},()=>spawn(process.execPath,['-e',script,root],{stdio:'ignore',env:{...process.env,FILBOT_LOG_MAX_TOTAL_BYTES:'1000'}}));
  const exits=await Promise.all(children.map(child=>once(child,'exit')));
  for(const [code,signal] of exits) { assert.equal(code,0); assert.equal(signal,null); }
  assert.deepEqual(await fs.readdir(root),[]);
});
test('concurrent writer and cleanup never remove the active file', async t => {
  const root=await fixture(t), logger=createStructuredLogger({directory:root});
  logger.chat.info('MESSAGE_RECEIVED',{count:0}); await logger.flush(); const active=logger.status().subsystems.chat.file;
  await Promise.all([ (async()=>{ for(let i=1;i<=10;i++){ logger.chat.info('MESSAGE_RECEIVED',{count:i}); await logger.flush(); } })(),
    (async()=>{for(let i=0;i<4;i++){const plan=await cleanupPlan(root,{retentionDays:1,quotaPressure:true}); assert.ok(plan.decisions.every(d=>d.action==='retain'));}})() ]);
  await logger.close(); assert.equal((await fs.readFile(active,'utf8')).trim().split('\n').length,11);
});
test('out-of-order recovery journal fails closed without changing original', async t => {
  const root=await fixture(t), logger=createStructuredLogger({directory:root}); logger.chat.info('MESSAGE_RECEIVED',{count:4}); await logger.flush();
  const file=logger.status().subsystems.chat.file; await logger.close(); await fs.appendFile(file,'{"partial":'); const original=await fs.readFile(file);
  const script="const {createStructuredLogger}=require('./src/diagnostics/structured-logger'); const l=createStructuredLogger({directory:process.argv[1],faultHook:p=>{if(p==='recovery_claimed')process.kill(process.pid,'SIGKILL')}});l.close();";
  const killed=spawnSync(process.execPath,['-e',script,root],{timeout:10000}); assert.equal(killed.signal,'SIGKILL');
  const journal=path.join(root,'quarantine',path.basename(file).slice(5,-6),'journal.jsonl'), first=JSON.parse((await fs.readFile(journal,'utf8')).trim());
  await fs.appendFile(journal,JSON.stringify({...first,state:'TAIL_ISOLATED'})+'\n');
  const restart=createStructuredLogger({directory:root}); await restart.close(); assert.ok(restart.status().recovery.inspectionRequired>0); assert.deepEqual(await fs.readFile(file),original);
  const archive=path.join(root,'archive','minecraft','chat'); let names=[]; try { names=await fs.readdir(archive); } catch(e) { if(e.code!=='ENOENT') throw e; }
  assert.ok(!names.some(name=>name.includes('-recovered-')));
});
