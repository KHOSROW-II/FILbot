'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { inventory } = require('../src/diagnostics/log-storage-budget');
const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
async function fixture(t) { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-budget-')); t.after(() => fs.rm(root, { recursive: true, force: true })); return root; }
function cli(command, root, ...extra) { return spawnSync(process.execPath, [path.resolve('tools/logs-admin.js'), command, '--root', root, ...extra], { encoding: 'utf8', timeout: 15000 }); }
test('storage inventory counts active archive quarantine owners and staging bytes without double-counting hardlinks', async t => {
  const root = await fixture(t);
  for (const [name, data] of [['application/system/active.jsonl','active'],['archive/chat/item.gz','archive'],['quarantine/tail.data','tail'],['.owners/claim','owner'],['archive/chat/stage.tmp','stage']]) { const file = path.join(root, name); await fs.mkdir(path.dirname(file),{recursive:true}); await fs.writeFile(file,data); }
  await fs.link(path.join(root,'archive/chat/item.gz'), path.join(root,'archive/chat/duplicate.gz'));
  const report = await inventory(root,{maxBytes:3, reserveBytes:0});
  assert.equal(report.complete,true); assert.equal(report.totalBytes,6+7+4+5+5); assert.equal(report.hardlinkAliases,1);
  assert.equal(report.unsafeEntries,0); assert.equal(report.categories.archive,12); assert.equal(report.overageBytes,24);
  assert.equal(report.cleanup,'blocked'); assert.equal(report.recoverableBytes,null); assert.equal(await fs.readFile(path.join(root,'quarantine/tail.data'),'utf8'),'tail');
});
test('bounded inventory explicitly reports incomplete scan rather than a false quota total', async t => {
  const root = await fixture(t); for (let i=0;i<3;i++) await fs.writeFile(path.join(root,`${i}.jsonl`),'hello');
  const report = await inventory(root,{maxBytes:1,maxEntries:1}); assert.equal(report.complete,false); assert.equal(report.reason,'INVENTORY_ENTRY_LIMIT'); assert.equal(report.overageBytes,null);
});
test('verify and cleanup report safely and preserve files; unsupported apply exits nonzero', async t => {
  const root = await fixture(t), file = path.join(root,'keep.txt'); await fs.writeFile(file,'important');
  let result = cli('cleanup',root); assert.equal(result.status,0,result.stderr); assert.equal(JSON.parse(result.stdout).deletionSupported,false);
  result = cli('cleanup',root,'--apply'); assert.equal(result.status,2,result.stderr); assert.equal(await fs.readFile(file,'utf8'),'important');
  result = cli('verify',root); assert.equal(result.status,0,result.stderr); assert.equal(JSON.parse(result.stdout).modified,false);
});
test('verify detects corrupt sealed archives without exposing file content', async t => {
  const root = await fixture(t), logger = createStructuredLogger({directory:root,maxFileEvents:1});
  logger.chat.info('MESSAGE_RECEIVED',{count:1}); await logger.flush(); logger.chat.info('MESSAGE_RECEIVED',{count:2}); await logger.close();
  const dir = path.join(root,'archive','minecraft','chat'), gz = (await fs.readdir(dir)).find(n=>n.endsWith('.jsonl.gz')); assert.ok(gz);
  const good = cli('verify',root); assert.equal(good.status,0,good.stderr); assert.equal(JSON.parse(good.stdout).verified,1);
  const secret='fake-token-example-8ad91'; await fs.writeFile(path.join(dir,gz),secret);
  const bad = cli('verify',root); assert.equal(bad.status,2); assert.equal(JSON.parse(bad.stdout).failed,1); assert.doesNotMatch(bad.stdout+bad.stderr,/fake-token-example-8ad91/);
  assert.equal(await fs.readFile(path.join(dir,gz),'utf8'),secret);
});
test('recover defaults to inspection and explicit apply runs production recovery on stale segment', {skip:process.platform!=='linux'}, async t => {
  const root = await fixture(t), logger = createStructuredLogger({directory:root}); logger.chat.info('MESSAGE_RECEIVED',{count:7}); await logger.flush();
  const source = logger.status().subsystems.chat.file; await logger.close(); const before = await fs.readFile(source);
  let result = cli('recover',root); assert.equal(result.status,0,result.stderr); assert.deepEqual(await fs.readFile(source),before); assert.equal(JSON.parse(result.stdout).applied,false);
  result = cli('recover',root,'--apply'); assert.equal(result.status,0,result.stderr); assert.equal(JSON.parse(result.stdout).status.recovered,1);
  const { discover,timeline } = require('../src/diagnostics/log-timeline'); const rows=[];
  for await (const row of timeline(await discover(root),{}, {matched:0,partial:0,malformed:0,archives:0})) rows.push(row);
  assert.equal(rows.filter(row=>row.context.count===7).length,1);
});

test('inventory refuses to report a complete quota total for unsafe entries', async t => {
  const root = await fixture(t); await fs.symlink('/tmp', path.join(root, 'link'));
  const report = await inventory(root, { maxBytes: 1 }); assert.equal(report.complete, false); assert.equal(report.unsafeEntries, 1); assert.equal(report.overageBytes, null);
});

test('automatic retention preserves pre-segment historical archives', async t => {
  const root = await fixture(t), dir = path.join(root, 'archive', 'minecraft', 'chat'); await fs.mkdir(dir, {recursive: true, mode: 0o700});
  const old = path.join(dir, `chat-${Date.now() - 40 * 86400000}-${'e'.repeat(32)}.jsonl.gz`); await fs.writeFile(old, 'historical log');
  const logger = createStructuredLogger({directory: root, retentionDays: 1}); await logger.runRetention();
  assert.equal(await fs.readFile(old, 'utf8'), 'historical log'); await logger.close();
});

test('verify checks managed active records and reports corruption without exposing content', async t => {
  const root = await fixture(t), logger = createStructuredLogger({directory:root});
  logger.chat.info('MESSAGE_RECEIVED',{count:3}); await logger.flush(); const active=logger.status().subsystems.chat.file; await logger.close();
  let result=cli('verify',root); assert.equal(result.status,0,result.stderr); assert.equal(JSON.parse(result.stdout).verifiedActive,1);
  const bad='FAKEPASS-918234'; await fs.appendFile(active,bad+'\n');
  result=cli('verify',root); assert.equal(result.status,2,result.stderr); assert.equal(JSON.parse(result.stdout).failed,1); assert.doesNotMatch(result.stdout+result.stderr,/FAKEPASS-918234/);
  assert.ok((await fs.readFile(active,'utf8')).includes(bad));
});

test('verify inspects partial-tail recovery representation and retained source independently', async t => {
  const root = await fixture(t), logger=createStructuredLogger({directory:root}); logger.chat.info('MESSAGE_RECEIVED',{count:9}); await logger.flush(); const active=logger.status().subsystems.chat.file; await logger.close();
  await fs.appendFile(active,'{"partial":'); const recovery=createStructuredLogger({directory:root}); await recovery.close();
  const result=cli('verify',root), body=JSON.parse(result.stdout); assert.equal(result.status,2,result.stderr); assert.equal(body.verifiedRecovered,1); assert.equal(body.failed,1);
});

test('recovery descriptor sequence evidence cannot disagree with its verified segment', async t => {
  const root=await fixture(t), logger=createStructuredLogger({directory:root}); logger.chat.info('MESSAGE_RECEIVED',{count:8}); await logger.flush(); const active=logger.status().subsystems.chat.file; await logger.close();
  await fs.appendFile(active,'{"partial":'); const recovery=createStructuredLogger({directory:root}); await recovery.close();
  const dir=path.join(root,'archive','minecraft','chat'), name=(await fs.readdir(dir)).find(n=>n.endsWith('.recovery.json')); assert.ok(name);
  const descriptor=path.join(dir,name), data=JSON.parse(await fs.readFile(descriptor,'utf8')); data.eventCount += 1; await fs.writeFile(descriptor, JSON.stringify(data)+'\n');
  const result=cli('verify',root); assert.equal(result.status,2); const body=JSON.parse(result.stdout); assert.equal(body.verifiedRecovered,0); assert.ok(body.failed>=1);
  const { discover }=require('../src/diagnostics/log-timeline'); await assert.rejects(discover(root),/RECOVERY_IDENTITY_MISMATCH/);
});

test('verify refuses a valid archive in an unrelated subsystem directory', async t => {
  const root=await fixture(t), logger=createStructuredLogger({directory:root,maxFileEvents:1});
  logger.chat.info('MESSAGE_RECEIVED',{count:1}); await logger.flush(); logger.chat.info('MESSAGE_RECEIVED',{count:2}); await logger.close();
  const source=path.join(root,'archive','minecraft','chat'), name=(await fs.readdir(source)).find(n=>n.endsWith('.jsonl.gz'));
  const wrong=path.join(root,'archive','ai','requests'); await fs.mkdir(wrong,{recursive:true,mode:0o700});
  await fs.copyFile(path.join(source,name),path.join(wrong,name)); await fs.copyFile(path.join(source,name+'.meta.json'),path.join(wrong,name+'.meta.json'));
  const result=cli('verify',root), report=JSON.parse(result.stdout); assert.equal(result.status,2); assert.equal(report.verified,1); assert.equal(report.failed,1); assert.ok(await fs.stat(path.join(wrong,name)));
});
