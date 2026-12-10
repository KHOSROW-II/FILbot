'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createUsageLedger } = require('../src/ai/usage-ledger');
const reservation = n => ({ requestId: n.toString(16).padStart(32, '0'), timestamp: 1796600000000, provider: 'ollama', model: 'local-model', category: 'interactive_chat', reservedInput: 100, reservedOutput: 50 });
const settled = n => ({ requestId: reservation(n).requestId, state: 'succeeded', inputTokens: 80, outputTokens: 12, usageSource: 'provider_reported', durationMs: 250, attempts: 1 });
async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-usage-')); const ledgers = [];
  t.after(async () => { for (const ledger of ledgers) try { await ledger.close(); } catch (_) {} await fs.rm(directory, { recursive: true, force: true }); });
  return { directory, make: () => { const ledger = createUsageLedger({ directory }); ledgers.push(ledger); return ledger; } };
}
test('real SQLite reservation and usage survive restart without prompt content', async t => {
  const f = await fixture(t); let ledger = f.make(); await ledger.initialize();
  assert.deepEqual(await ledger.reserve(reservation(1)), { replayed: false, state: 'reserved' });
  assert.deepEqual(await ledger.reserve(reservation(1)), { replayed: true, state: 'reserved' });
  assert.deepEqual(await ledger.settle(settled(1)), { replayed: false }); assert.deepEqual(await ledger.settle(settled(1)), { replayed: true });
  await ledger.reserve(reservation(2)); await ledger.close(); ledger = f.make(); await ledger.initialize();
  const entries = await ledger.recent(); assert.equal(entries.length, 2); assert.equal(entries.find(row => row.requestId === reservation(1).requestId).inputTokens, 80);
  const summary = await ledger.summary(Date.UTC(2026, 11, 6));
  assert.equal(summary.length, 1); assert.equal(summary[0].inputTokens, 180); assert.equal(summary[0].outputTokens, 62);
  assert.equal(summary[0].actualInput, 80); assert.equal(summary[0].actualOutput, 12); assert.equal(summary[0].pendingRequests, 1);
  assert.equal(entries.find(row => row.requestId === reservation(2).requestId).state, 'reserved');
  assert.doesNotMatch(JSON.stringify(entries), /prompt|chat message|api.key/iu);
  assert.equal((await fs.stat(path.join(f.directory, 'ai-usage.sqlite'))).mode & 0o077, 0);
});
test('conflicting replay fails closed and leaves original usage intact', async t => {
  const f = await fixture(t); let ledger = f.make(); await ledger.initialize(); await ledger.reserve(reservation(1));
  await assert.rejects(ledger.reserve({ ...reservation(1), reservedInput: 99 }), { code: 'AI_LEDGER_CONFLICT' });
  assert.equal(ledger.status().state, 'degraded'); await assert.rejects(ledger.close());
  ledger = f.make(); await ledger.initialize(); assert.equal((await ledger.recent())[0].reservedInput, 100);
});
test('lock prevents concurrent writers and corrupt SQLite is never replaced', async t => {
  const f = await fixture(t); let a = f.make(); await a.initialize(); const b = f.make(); await assert.rejects(b.initialize(), { code: 'AI_LEDGER_LOCKED' }); await a.close();
  const file = path.join(f.directory, 'ai-usage.sqlite'); await fs.writeFile(file, 'damaged', { mode: 0o600 });
  a = f.make(); await assert.rejects(a.initialize()); assert.equal(await fs.readFile(file, 'utf8'), 'damaged');
});
test('rejects arbitrary and sensitive ledger fields before disk writes', async t => {
  const f = await fixture(t); const ledger = f.make(); await ledger.initialize();
  await assert.rejects(ledger.reserve({ ...reservation(1), prompt: 'private', apiKey: 'secret' }), { code: 'AI_LEDGER_INVALID' });
  assert.deepEqual(await ledger.recent(), []);
});
test('process termination leaves a reservation and safely recovers its stale same-host lock', { timeout: 12000 }, async t => {
  const { spawn } = require('node:child_process'); const { once } = require('node:events'); const f = await fixture(t);
  const script = `const {createUsageLedger}=require(process.argv[1]);(async()=>{const x=createUsageLedger({directory:process.argv[2]});await x.initialize();await x.reserve(JSON.parse(process.argv[3]));process.exit(0)})().catch(()=>process.exit(2));`;
  const child = spawn(process.execPath, ['-e', script, path.resolve('src/ai/usage-ledger.js'), f.directory, JSON.stringify(reservation(1))], { stdio: ['ignore', 'ignore', 'ignore'] });
  const [code] = await once(child, 'exit'); assert.equal(code, 0);
  const lockPath = path.join(f.directory, '.ai-usage.lock');
  const stale = JSON.parse(await fs.readFile(lockPath, 'utf8'));
  assert.equal(stale.hostname, os.hostname());
  assert.notEqual(stale.pid, process.pid);

  const ledger = f.make();
  await ledger.initialize();
  assert.equal(ledger.status().state, 'ready');
  assert.equal(ledger.status().lock, 'owned_or_uncertain');
  assert.equal(await fs.stat(path.join(f.directory, '.ai-usage.lock.recovery')).then(() => true, () => false), false);
  const [record] = await ledger.recent();
  assert.equal(record.state, 'reserved');
  assert.equal(record.reservedInput, 100);
  assert.equal(record.inputTokens, null);
  const current = JSON.parse(await fs.readFile(lockPath, 'utf8'));
  assert.equal(current.pid, process.pid);
});

test('stale locks from another host are never reclaimed automatically', async t => {
  const f = await fixture(t);
  const lockPath = path.join(f.directory, '.ai-usage.lock');
  const foreign = { pid: 99999999, hostname: 'another-host', token: 'a'.repeat(48) };
  await fs.writeFile(lockPath, JSON.stringify(foreign), { mode: 0o600 });
  const ledger = f.make();
  await assert.rejects(ledger.initialize(), { code: 'AI_LEDGER_LOCKED' });
  assert.deepEqual(JSON.parse(await fs.readFile(lockPath, 'utf8')), foreign);
});

test('semantically invalid ledger rows fail closed on reopen', async t => {
  const f = await fixture(t); let ledger = f.make(); await ledger.initialize(); await ledger.reserve(reservation(1)); await ledger.close();
  const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(path.join(f.directory, 'ai-usage.sqlite'));
  db.exec("UPDATE requests SET reserved_input = -3"); db.close();
  ledger = f.make(); await assert.rejects(ledger.initialize(), { code: 'AI_LEDGER_CORRUPT' });
});


test('ledger initialization deadline terminates a stuck worker and releases only after exit', async t => {
  const f = await fixture(t);
  const { EventEmitter } = require('node:events');
  let terminated = false;
  const ledger = createUsageLedger({
    directory: f.directory,
    initializationTimeoutMs: 100,
    workerFactory: () => {
      const worker = new EventEmitter();
      worker.postMessage = () => {}; // Simulate a worker stuck during synchronous DB initialization.
      worker.terminate = async () => {
        terminated = true;
        worker.emit('exit', 1);
        return 1;
      };
      return worker;
    }
  });
  await assert.rejects(ledger.initialize(), { code: 'AI_LEDGER_TIMEOUT' });
  assert.equal(terminated, true);
  assert.equal(ledger.status().state, 'failed');
  assert.equal(ledger.status().lock, 'not_owned');
  await assert.rejects(fs.stat(path.join(f.directory, '.ai-usage.lock')), { code: 'ENOENT' });
});
