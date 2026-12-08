'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createDegradedLogger } = require('../src/diagnostics/degraded-logger');
const SessionLogger = require('../src/diagnostics/session-logger');
test('degraded quota mode rejects records explicitly without creating files or breaking session lifecycle', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-degraded-')); t.after(() => fs.rm(root, {recursive:true, force:true}));
  const logger = createDegradedLogger({ maxTotalBytes: 5, reservedFreeBytes: 10 });
  const session = new SessionLogger({ logger }); assert.equal(session.filePath, null);
  assert.equal(session.write({kind:'chat', message:'FAKE_PRIVATE_SECRET'}), false);
  const result = await logger.withTrace(async () => logger.ai.info('REQUEST_STARTED', {token:'FAKE_PRIVATE_SECRET'})); assert.equal(result, false);
  session.close(); await session.finished; await logger.close(); const status = logger.status();
  assert.equal(status.quota.state, 'unsupported_fail_closed'); assert.equal(status.quota.rejected, 5); assert.equal(status.closed, true);
  assert.equal(status.subsystems.chat.dropped, 1); assert.equal(status.subsystems.ai.durability.accepted, 0);
  assert.doesNotMatch(JSON.stringify(status), /FAKE_PRIVATE_SECRET/); assert.deepEqual(await fs.readdir(root), []);
});
test('application stays running in observable fail-closed quota mode', {timeout:20000}, async t => {
  const { spawn } = require('node:child_process'), { once } = require('node:events');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-budget-app-')); t.after(() => fs.rm(root,{recursive:true,force:true}));
  const logs = path.join(root,'structured');
  const child = spawn(process.execPath,[path.resolve('src/scripts/connect.js'),'127.0.0.1','25678','FILbot','1.20.4','0','0','','--social-memory-dir',path.join(root,'memory')], {
    cwd:root, env:{...process.env, TERM:'xterm', FILBOT_ALLOWED_SERVERS:'127.0.0.1:25678', FILBOT_LOG_ROOT:logs, FILBOT_LOG_MAX_TOTAL_BYTES:'1'}, stdio:['pipe','pipe','pipe'] });
  let stderr=''; child.stderr.on('data',chunk=>{stderr+=chunk.toString();}); child.stdout.resume();
  t.after(()=>{if(child.exitCode===null && child.signalCode===null) child.kill('SIGKILL');});
  const deadline=Date.now()+8000; while(!stderr.includes('Structured logging disabled') && child.exitCode===null && Date.now()<deadline) await new Promise(r=>setTimeout(r,30));
  assert.match(stderr,/Structured logging disabled/); assert.equal(child.exitCode,null); await new Promise(r=>setTimeout(r,400)); assert.equal(child.exitCode,null);
  child.stdin.write('logging status\r'); await new Promise(r=>setTimeout(r,100)); const exited=once(child,'exit'); child.kill('SIGTERM'); const [code,signal]=await exited; assert.equal(code,0); assert.equal(signal,null);
  await assert.rejects(fs.lstat(logs),{code:'ENOENT'});
});
