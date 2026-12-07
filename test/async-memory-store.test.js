'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createAsyncMemoryStore } = require('../src/social/async-memory-store');
const { scopeForServer } = require('../src/social/memory-store');
const server = scopeForServer('example.test', 25565);
const claim = (name = 'Alice', content = 'teams') => ({ category: 'clan_mechanic', player: null, content, source: 'player:' + name, confidence: 'provisional', explicitlyConfirmed: true });
async function fixture(t, options = {}) {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'filbot-async-memory-'));
  const stores = [];
  t.after(async () => { for (const store of stores) { try { await store.close({ timeoutMs: 1000 }); } catch (_) {} } await fsp.rm(directory, { recursive: true, force: true }); });
  const make = opts => { const store = createAsyncMemoryStore({ directory, server, ...options, ...opts }); stores.push(store); return store; };
  return { directory, make, file: path.join(directory, server + '.json'), lock: path.join(directory, '.filbot-memory.lock') };
}
function faultIo({ rename, sync, open } = {}) {
  return new Proxy(fsp, { get(target, name) {
    if (name === 'rename' && rename) return rename;
    if (name === 'open') return async (...args) => {
      if (open) { const error = open(...args); if (error) throw error; }
      const handle = await target.open(...args);
      if (!sync) return handle;
      return new Proxy(handle, { get(obj, property) {
        if (property === 'sync') return () => sync(String(args[0]), () => obj.sync());
        const value = obj[property]; return typeof value === 'function' ? value.bind(obj) : value;
      } });
    };
    const value = target[name]; return typeof value === 'function' ? value.bind(target) : value;
  } });
}
function ioError(code = 'EIO') { return Object.assign(new Error('simulated I/O fault'), { code }); }
test('explicit initialization, ordered durable writes, isolation and restart', async t => {
  const f = await fixture(t); const a = f.make();
  await assert.rejects(a.put(claim()), { code: 'MEMORY_INIT_FAILED' });
  await a.initialize(); assert.equal(a.status().state, 'ready');
  const first = a.put(claim()), second = a.put(claim('Bob', 'individuals'));
  const before = a.list();
  assert.equal((await first).state, 'fully_synchronized'); await second;
  assert.equal((await before).length, 2); assert.equal(a.status().metrics.batches, 1);
  assert.equal((await fsp.stat(f.file)).mode & 0o077, 0);
  await a.close(); const b = f.make(); await b.initialize();
  const all = await b.list(); assert.equal(all.length, 2); assert.equal(all[0].confidence, 'provisional');
  assert.equal(all[0].source, 'player:Alice'); assert.equal(all[0].explicitlyConfirmed, true);
  await b.close(); const other = f.make({ server: scopeForServer('other.test', 25565) }); await other.initialize(); assert.deepEqual(await other.list(), []);
});
test('FIFO deletion barriers and later put preserve accepted order', async t => {
  const f = await fixture(t); const a = f.make(); await a.initialize();
  const operations = [a.put(claim()), a.put(claim('Bob')), a.forgetPlayer('Alice'), a.put(claim('Alice', 'individuals'))];
  await Promise.all(operations); const entries = await a.list();
  assert.deepEqual(entries.map(r => [r.source, r.content]), [['player:Bob', 'teams'], ['player:Alice', 'individuals']]);
});
test('queue saturation rejects without writing and reads wait for preceding work', async t => {
  let unblock, blocked; const entered = new Promise(resolve => { blocked = resolve; });
  let armed = false; const io = faultIo({ rename: async (...args) => { if (armed) { blocked(); await new Promise(resolve => { unblock = resolve; }); } return fsp.rename(...args); } });
  const f = await fixture(t); const a = f.make({ io, queueLimit: 2 }); await a.initialize(); armed = true;
  const put = a.put(claim()); await entered; const read = a.list();
  await assert.rejects(a.put(claim('Bob')), { code: 'MEMORY_QUEUE_FULL' });
  assert.equal(a.status().pending, 2); assert.equal(a.status().saturated, true);
  unblock(); await put; assert.equal((await read).length, 1); assert.equal(a.status().pending, 0); assert.equal(a.status().saturated, false);
  assert.equal((await a.list()).length, 1);
});
test('no-op duplicate is coalesced without another snapshot and batching is bounded', async t => {
  const f = await fixture(t); let time = 500000; const a = f.make({ now: () => time, batchLimit: 3 }); await a.initialize();
  await Promise.all(Array.from({ length: 7 }, (_, i) => a.put(claim('P' + i)))); assert.equal(a.status().metrics.batches, 3);
  const batches = a.status().metrics.batches; await a.put(claim('P0')); assert.equal(a.status().metrics.batches, batches);
  time += 10; await a.put(claim('P0')); assert.equal(a.status().metrics.batches, batches + 1);
});
test('legacy v0 and v1 import preserves records and expiry', async t => {
  let time = 100000; const source = await fixture(t, { now: () => time }); let a = source.make(); await a.initialize(); await a.put(claim()); await a.close();
  const document = JSON.parse(await fsp.readFile(source.file, 'utf8'));
  for (const version of [0, 1]) {
    const f = await fixture(t, { now: () => time });
    const raw = JSON.stringify(version === 0 ? { version: 0, server, facts: document.records } : { version: 1, server, records: document.records });
    await fsp.writeFile(f.file, raw, { mode: 0o600 }); a = f.make(); await a.initialize();
    assert.equal(a.status().recovery, 'legacy_imported'); assert.equal((await a.list())[0].id, document.records[0].id);
    const backups = (await fsp.readdir(f.directory)).filter(name => name.includes('.legacy-'));
    assert.equal(backups.length, 1); assert.equal(await fsp.readFile(path.join(f.directory, backups[0]), 'utf8'), raw);
    await a.close(); a = f.make(); await a.initialize(); assert.equal((await a.list()).length, 1); await a.close();
  }
  time += 31 * 86400000; a = source.make(); await a.initialize();
  assert.deepEqual(await a.list(), []); assert.equal((await a.list({ includeExpired: true }))[0].confidence, 'expired');
});
test('existing lock including invalid or old metadata never permits another writer', async t => {
  const f = await fixture(t); const a = f.make(); await a.initialize(); const b = f.make();
  await assert.rejects(b.initialize(), { code: 'MEMORY_LOCKED' }); await a.close();
  await fsp.writeFile(f.lock, '{"pid":1,"token":"unknown","createdAt":1}', { mode: 0o600 });
  const c = f.make(); await assert.rejects(c.initialize(), { code: 'MEMORY_LOCKED' });
  assert.ok(await fsp.stat(f.lock));
});
test('separate processes respect writer lock; after release a new process acquires it', async t => {
  const f = await fixture(t); const a = f.make(); await a.initialize();
  const modulePath = path.resolve('src/social/async-memory-store.js');
  const script = `const {createAsyncMemoryStore}=require(process.argv[1]); const s=createAsyncMemoryStore({directory:process.argv[2],server:process.argv[3]}); s.initialize().then(()=>s.close().then(()=>process.exit(0))).catch(e=>{console.error(e.code);process.exit(2)});`;
  async function child() { const proc = spawn(process.execPath, ['-e', script, modulePath, f.directory, server], { stdio: ['ignore', 'ignore', 'pipe'] }); let stderr = ''; proc.stderr.on('data', c => { stderr += c; }); const [code] = await once(proc, 'exit'); return { code, stderr }; }
  assert.match((await child()).stderr, /MEMORY_LOCKED/); await a.close(); assert.equal((await child()).code, 0);
});
test('ownership replacement prevents writes and prevents removal of another lock', async t => {
  const f = await fixture(t); const a = f.make(); await a.initialize();
  await fsp.unlink(f.lock); await fsp.writeFile(f.lock, JSON.stringify({ pid: process.pid, token: 'different' }), { mode: 0o600 });
  await assert.rejects(a.put(claim()), { code: 'MEMORY_LOCKED' });
  assert.equal(a.status().writable, false); await assert.rejects(a.close(), { code: 'MEMORY_LOCKED' });
  assert.ok(await fsp.stat(f.lock)); assert.equal((await fsp.readFile(f.lock, 'utf8')).includes('different'), true);
});
test('rename failure reports database commit with a pending mirror and restart repairs it', async t => {
  const f = await fixture(t); let a = f.make(); await a.initialize(); await a.put(claim()); await a.close();
  const before = await fsp.readFile(f.file, 'utf8'); a = f.make({ io: faultIo({ rename: async () => { throw ioError(); } }) }); await a.initialize();
  const one = a.put(claim('Bob')), two = a.put(claim('Carol')); const results = await Promise.all([one, two]);
  assert.ok(results.every(r => r.state === 'database_committed_json_pending' && r.error === 'MEMORY_RENAME_FAILED'));
  assert.equal(await fsp.readFile(f.file, 'utf8'), before); assert.equal(a.status().mirrorState, 'indeterminate');
  await assert.rejects(a.flush(), { code: 'MEMORY_RENAME_FAILED' }); await assert.rejects(a.close());
  const b = f.make(); await b.initialize(); assert.equal((await b.list()).length, 3);
  assert.equal((await fsp.readdir(f.directory)).filter(name => name.endsWith('.tmp')).length, 0);
});
test('mirror file sync and disk-full failures report database committed but JSON pending', async t => {
  for (const kind of ['sync', 'full']) {
    const f = await fixture(t); let armed = false;
    const io = kind === 'sync' ? faultIo({ sync: async (file, real) => armed && file.endsWith('.tmp') ? Promise.reject(ioError()) : real() }) : faultIo({ open: file => armed && String(file).endsWith('.tmp') ? ioError('ENOSPC') : null });
    const a = f.make({ io }); await a.initialize(); armed = true; const result = await a.put(claim());
    assert.equal(result.state, 'database_committed_json_pending'); assert.equal(result.error, kind === 'sync' ? 'MEMORY_SYNC_FAILED' : 'MEMORY_WRITE_FAILED');
    assert.equal(a.status().count, 1); await assert.rejects(a.close());
    armed = false; const b = f.make(); await b.initialize(); assert.equal((await b.list()).length, 1);
  }
});
test('directory sync after rename is indeterminate for the mirror but preserves committed database', async t => {
  const f = await fixture(t); let active = false;
  const io = faultIo({ sync: async (file, real) => active && file === f.directory ? Promise.reject(ioError()) : real() });
  const a = f.make({ io }); await a.initialize(); active = true;
  const result = await a.put(claim()); assert.equal(result.state, 'database_committed_json_pending'); assert.equal(result.error, 'MEMORY_DURABILITY_UNKNOWN');
  assert.equal(a.status().mirrorState, 'indeterminate'); assert.equal(a.status().count, 1); assert.equal(a.status().writable, false);
  await assert.rejects(a.put(claim('Bob')), { code: 'MEMORY_DURABILITY_UNKNOWN' });
  active = false; await assert.rejects(a.close()); const b = f.make(); await b.initialize(); assert.equal((await b.list()).length, 1);
});
test('corrupt, oversized, symbolic-link and unsafe-permission files are not replaced', async t => {
  for (const variant of ['corrupt', 'large', 'symlink', 'permissions']) {
    const f = await fixture(t);
    if (variant === 'symlink') { await fsp.writeFile(path.join(f.directory, 'target'), 'do not touch', { mode: 0o600 }); await fsp.symlink('target', f.file); }
    else await fsp.writeFile(f.file, variant === 'large' ? Buffer.alloc(512 * 1024 + 1, 0x41) : variant === 'corrupt' ? '{broken' : '{}', { mode: variant === 'permissions' ? 0o644 : 0o600 });
    const a = f.make(); await assert.rejects(a.initialize(), { code: 'MEMORY_CORRUPT' });
    await assert.rejects(a.clear(), { code: 'MEMORY_CORRUPT' }); assert.equal(a.status().state, 'failed');
    if (variant === 'symlink') assert.equal(await fsp.readFile(path.join(f.directory, 'target'), 'utf8'), 'do not touch');
  }
});
test('close drains accepted work, rejects new writes and retains lock after a timeout', async t => {
  let unblock, entered; const active = new Promise(resolve => { entered = resolve; });
  let armed = false; const io = faultIo({ rename: async (...args) => { if (armed) { entered(); await new Promise(resolve => { unblock = resolve; }); } return fsp.rename(...args); } });
  const f = await fixture(t); const a = f.make({ io }); await a.initialize(); armed = true;
  const put = a.put(claim()); await active; const close = a.close({ timeoutMs: 10 });
  await assert.rejects(a.put(claim('Bob')), { code: 'MEMORY_READ_ONLY' });
  await assert.rejects(close, { code: 'MEMORY_CLOSE_TIMEOUT' }); assert.ok(await fsp.stat(f.lock));
  unblock(); await put;
  for (let i = 0; i < 100 && a.status().state !== 'closed'; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(a.status().state, 'closed'); await assert.rejects(fsp.stat(f.lock), { code: 'ENOENT' });
  const b = f.make(); await b.initialize(); assert.equal((await b.list()).length, 1);
});
test('export produces unique restricted snapshots and no-op operations do not use synchronous filesystem APIs', async t => {
  const f = await fixture(t); const a = f.make(); await a.initialize(); await a.put(claim());
  const old = fs.readFileSync; fs.readFileSync = () => { throw Error('unexpected synchronous read'); };
  try {
    const one = await a.export(), two = await a.export(); assert.notEqual(one, two);
    assert.equal((await fsp.stat(one)).mode & 0o077, 0); assert.equal(JSON.parse(await fsp.readFile(one, 'utf8')).records.length, 1);
    await a.forgetPlayer('Alice'); assert.equal(JSON.parse(await fsp.readFile(one, 'utf8')).records.length, 1);
  } finally { fs.readFileSync = old; }
});
test('lost ownership prevents even no-op mutations, reads and flushes from appearing successful', async t => {
  const f = await fixture(t); const a = f.make(); await a.initialize(); await a.put(claim());
  await fsp.unlink(f.lock); await fsp.writeFile(f.lock, JSON.stringify({ pid: process.pid, token: 'replacement' }), { mode: 0o600 });
  await assert.rejects(a.forgetPlayer('Missing'), { code: 'MEMORY_LOCKED' });
  await assert.rejects(a.list(), { code: 'MEMORY_LOCKED' }); await assert.rejects(a.flush(), { code: 'MEMORY_LOCKED' });
  assert.equal(a.status().durability, 'failed'); await assert.rejects(a.close()); assert.ok(await fsp.stat(f.lock));
});
test('orphaned temporary files are left untouched, and valid primary survives a restart', async t => {
  const f = await fixture(t); let a = f.make(); await a.initialize(); await a.put(claim()); await a.close();
  const orphan = f.file + '.foreign.tmp'; await fsp.writeFile(orphan, '{partial', { mode: 0o600 });
  a = f.make(); await a.initialize(); assert.equal((await a.list()).length, 1); assert.equal(await fsp.readFile(orphan, 'utf8'), '{partial');
});
test('queue byte limit rejects an operation without accepting it', async t => {
  let release, entered; const wait = new Promise(resolve => { entered = resolve; });
  let firstRename = false;
  const io = faultIo({ rename: async (...args) => { if (firstRename) { firstRename = false; entered(); await new Promise(resolve => { release = resolve; }); } return fsp.rename(...args); } });
  const f = await fixture(t); const a = f.make({ io, queueBytes: 1024 }); await a.initialize(); firstRename = true;
  const first = a.put(claim('P1')); await wait; const results = [];
  for (let i = 2; i < 10; i++) results.push(a.put(claim('P' + i)));
  const captured = results.map(p => p.then(() => true, error => error.code));
  release(); await first; const outcomes = await Promise.all(captured);
  assert.ok(outcomes.includes('MEMORY_QUEUE_FULL'));
  assert.equal((await a.list()).length, 1 + outcomes.filter(value => value === true).length);
});
test('strict asynchronous filesystem usage and event-loop delay are measured on real temporary storage', async t => {
  const { monitorEventLoopDelay } = require('node:perf_hooks');
  const f = await fixture(t); const a = f.make(); await a.initialize();
  const names = ['readFileSync', 'writeFileSync', 'openSync', 'closeSync', 'fsyncSync', 'renameSync', 'mkdirSync', 'lstatSync', 'statSync', 'unlinkSync'];
  const originals = new Map(names.map(name => [name, fs[name]]));
  const delay = monitorEventLoopDelay({ resolution: 10 }); delay.enable();
  try {
    for (const name of names) fs[name] = () => { throw Error('synchronous storage call: ' + name); };
    for (let j = 0; j < 3; j++) await Promise.all(Array.from({ length: 20 }, (_, i) => a.put(claim('P' + (j * 20 + i)))));
    await a.flush(); assert.equal((await a.list()).length, 60);
  } finally { for (const [name, value] of originals) fs[name] = value; delay.disable(); }
  assert.ok(a.status().metrics.totalPersistenceMs >= 0); assert.ok(a.status().metrics.totalQueueWaitMs >= 0);
  assert.ok(Number.isFinite(delay.max));
});
test('record capacity evicts oldest permitted records in the persisted snapshot', async t => {
  const f = await fixture(t); const a = f.make(); await a.initialize();
  for (let base = 0; base < 513; base += 16) await Promise.all(Array.from({ length: Math.min(16, 513 - base) }, (_, i) => a.put(claim('P' + (base + i)))));
  const rows = await a.list(); assert.equal(rows.length, 512); assert.equal(rows.some(row => row.source === 'player:P0'), false);
  await a.close(); const b = f.make(); await b.initialize(); assert.equal((await b.list()).length, 512);
});
test('invalid clock inside a batch fails every member without modifying the committed snapshot', async t => {
  let time = 100000; const f = await fixture(t, { now: () => time }); const a = f.make(); await a.initialize(); await a.put(claim());
  const before = await fsp.readFile(f.file, 'utf8'); time = 99999;
  const outcomes = await Promise.allSettled([a.put(claim('Bob')), a.put(claim())]);
  assert.ok(outcomes.every(item => item.status === 'rejected'));
  assert.equal(await fsp.readFile(f.file, 'utf8'), before); assert.equal((await a.list()).length, 1);
});
test('first initialized writer keeps control when another lock has invalid or PID-reuse-looking metadata', async t => {
  const f = await fixture(t); await fsp.writeFile(f.lock, JSON.stringify({ version: 1, pid: process.pid, token: 'stale-reused-pid', hostname: os.hostname(), processStartedAt: 1, createdAt: 1 }), { mode: 0o600 });
  const a = f.make(); await assert.rejects(a.initialize(), { code: 'MEMORY_LOCKED' });
  assert.match(await fsp.readFile(f.lock, 'utf8'), /stale-reused-pid/);
});
test('rename applied before an error is reported as JSON indeterminate with database committed', async t => {
  const f = await fixture(t); let armed = false; const io = faultIo({ rename: async (...args) => { await fsp.rename(...args); if (armed) throw ioError(); } });
  const a = f.make({ io }); await a.initialize(); armed = true;
  const result = await a.put(claim()); assert.equal(result.state, 'database_committed_json_pending'); assert.equal(result.error, 'MEMORY_RENAME_FAILED');
  assert.equal(a.status().mirrorState, 'indeterminate'); assert.equal(a.status().count, 1);
  await assert.rejects(a.close()); const b = f.make(); await b.initialize(); assert.equal((await b.list()).length, 1);
});
test('missing, stale, malformed and mismatching mirrors recover from SQLite', async t => {
  const f = await fixture(t); let a = f.make(); await a.initialize(); await a.put(claim()); await a.close();
  const expected = await fsp.readFile(f.file, 'utf8');
  for (const variant of ['missing', 'stale', 'malformed', 'mismatch']) {
    if (variant === 'missing') await fsp.unlink(f.file);
    else if (variant === 'malformed') await fsp.writeFile(f.file, '{broken', { mode: 0o600 });
    else { const doc = JSON.parse(expected); if (variant === 'stale') doc.revision--; else doc.records = []; await fsp.writeFile(f.file, JSON.stringify(doc), { mode: 0o600 }); }
    a = f.make(); await a.initialize(); assert.equal(a.status().recovery, 'mirror_rebuilt'); assert.equal((await a.list()).length, 1);
    const rebuilt = JSON.parse(await fsp.readFile(f.file, 'utf8')), original = JSON.parse(expected);
    assert.equal(rebuilt.revision, original.revision); assert.deepEqual(rebuilt.records, original.records); await a.close();
  }
  assert.ok((await fsp.readdir(f.directory)).filter(name => name.includes('.recovery-')).length >= 3);
});
test('corrupt database is not replaced by a valid JSON mirror', async t => {
  const f = await fixture(t); let a = f.make(); await a.initialize(); await a.put(claim()); await a.close();
  const dbfile = path.join(f.directory, server + '.sqlite'); await fsp.writeFile(dbfile, 'damaged', { mode: 0o600 });
  const mirror = await fsp.readFile(f.file, 'utf8'); a = f.make(); await assert.rejects(a.initialize());
  assert.equal(await fsp.readFile(dbfile, 'utf8'), 'damaged'); assert.equal(await fsp.readFile(f.file, 'utf8'), mirror);
});
test('interrupted legacy import after SQLite commit is idempotently recovered', async t => {
  const { createSqliteClient } = require('../src/social/storage/sqlite-client');
  const f = await fixture(t); const record = { id: 'abc12300000000000000000000000000', server, category: 'clan_mechanic', player: null, content: 'teams', source: 'player:Alice', confidence: 'provisional', explicitlyConfirmed: true, createdAt: 1000, lastConfirmedAt: 1000, reviewAt: 100000 };
  const legacy = JSON.stringify({ version: 0, server, facts: [record] }); await fsp.writeFile(f.file, legacy, { mode: 0o600 });
  const databaseFactory = () => { const db = createSqliteClient(); return { ...db, commit: async input => { await db.commit(input); const e = new Error('simulated lost commit response'); e.code = 'MEMORY_DB_INDETERMINATE'; throw e; } }; };
  const failed = f.make({ databaseFactory }); await assert.rejects(failed.initialize(), { code: 'MEMORY_DB_INDETERMINATE' });
  assert.equal(await fsp.readFile(f.file, 'utf8'), legacy); const a = f.make(); await a.initialize();
  assert.deepEqual((await a.list({ includeExpired: true })).map(r => r.id), [record.id]); assert.equal(a.status().databaseRevision, 1); await a.close();
  const b = f.make(); await b.initialize(); assert.equal((await b.list({ includeExpired: true })).length, 1);
});
test('conflicting legacy JSON and an established database are not silently combined', async t => {
  const f = await fixture(t); let a = f.make(); await a.initialize(); await a.put(claim()); await a.close();
  const rows = JSON.parse(await fsp.readFile(f.file, 'utf8')).records; const legacy = JSON.stringify({ version: 1, server, records: rows });
  await fsp.writeFile(f.file, legacy); a = f.make(); await assert.rejects(a.initialize(), { code: 'MEMORY_IMPORT_CONFLICT' });
  assert.equal(await fsp.readFile(f.file, 'utf8'), legacy);
});
test('SQLite commits survive process termination before mirror replacement', async t => {
  const f = await fixture(t); const modulePath = path.resolve('src/social/async-memory-store.js');
  const script = `const fsp=require('node:fs/promises');const {createAsyncMemoryStore}=require(process.argv[1]);let armed=false;const io=new Proxy(fsp,{get(t,p){if(p==='rename')return async (...a)=>{if(armed){process.send('pending');await new Promise(()=>{});}return t.rename(...a)};const v=t[p];return typeof v==='function'?v.bind(t):v}});(async()=>{const s=createAsyncMemoryStore({directory:process.argv[2],server:process.argv[3],io});await s.initialize();armed=true;await s.put({category:'clan_mechanic',player:null,content:'teams',source:'player:Alice',confidence:'provisional',explicitlyConfirmed:true})})().catch(()=>process.exit(2));`;
  const child = spawn(process.execPath, ['-e', script, modulePath, f.directory, server], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  const [message] = await once(child, 'message'); assert.equal(message, 'pending'); child.kill('SIGKILL'); await once(child, 'exit');
  assert.ok(await fsp.stat(f.lock)); await fsp.unlink(f.lock); // Process is confirmed dead; explicit operator recovery.
  const a = f.make(); await a.initialize(); assert.equal(a.status().recovery, 'mirror_rebuilt'); assert.equal((await a.list()).length, 1);
});
test('directory lock excludes a writer for another server scope', async t => {
  const f = await fixture(t), a = f.make(); await a.initialize();
  const b = f.make({ server: scopeForServer('different.test', 25565) }); await assert.rejects(b.initialize(), { code: 'MEMORY_LOCKED' });
  await a.close(); const c = f.make({ server: scopeForServer('different.test', 25565) }); await c.initialize(); assert.deepEqual(await c.list(), []);
});
test('invalid list filters cannot bypass the queued byte limit', async t => {
  const f = await fixture(t), a = f.make(); await a.initialize();
  await assert.rejects(a.list({ arbitrary: 'x'.repeat(500000) }), TypeError);
  await assert.rejects(a.list({ player: 'x'.repeat(1000) }), TypeError); assert.equal(a.status().pending, 0);
});
test('shutdown during asynchronous initialization waits and rejects new operations', async t => {
  const { createSqliteClient } = require('../src/social/storage/sqlite-client');
  let entered, unblock; const waiting = new Promise(resolve => { entered = resolve; });
  const databaseFactory = () => { const db = createSqliteClient(); return { ...db, initialize: async options => { entered(); await new Promise(resolve => { unblock = resolve; }); return db.initialize(options); } }; };
  const f = await fixture(t), a = f.make({ databaseFactory }); const initializing = a.initialize(); await waiting;
  const closing = a.close({ timeoutMs: 5000 }); await assert.rejects(a.put(claim()), { code: 'MEMORY_READ_ONLY' });
  assert.ok(await fsp.stat(f.lock)); unblock(); await initializing; await closing; assert.equal(a.status().state, 'closed');
  await assert.rejects(fsp.stat(f.lock), { code: 'ENOENT' });
});
test('failed legacy import transaction preserves the source and is retried on restart', async t => {
  const { createSqliteClient } = require('../src/social/storage/sqlite-client');
  const f = await fixture(t); const record = { id: 'abc12300000000000000000000000000', server, category: 'clan_mechanic', player: null, content: 'teams', source: 'player:Alice', confidence: 'provisional', explicitlyConfirmed: true, createdAt: 1000, lastConfirmedAt: 1000, reviewAt: 100000 };
  const legacy = JSON.stringify({ version: 1, server, records: [record] }); await fsp.writeFile(f.file, legacy, { mode: 0o600 });
  const databaseFactory = () => { const db = createSqliteClient(); return { ...db, commit: async () => { const e = new Error('simulated rollback'); e.code = 'MEMORY_DB_WRITE_FAILED'; throw e; } }; };
  const failed = f.make({ databaseFactory }); await assert.rejects(failed.initialize(), { code: 'MEMORY_DB_WRITE_FAILED' }); assert.equal(await fsp.readFile(f.file, 'utf8'), legacy);
  const a = f.make(); await a.initialize(); assert.equal((await a.list({ includeExpired: true })).length, 1); assert.equal(a.status().databaseRevision, 1);
});
test('database commit uncertainty is never retried blindly and restart recovers committed data', async t => {
  const { createSqliteClient } = require('../src/social/storage/sqlite-client');
  const f = await fixture(t); const databaseFactory = () => { const db = createSqliteClient(); return { ...db, commit: async input => { await db.commit(input); const error = new Error('response lost'); error.code = 'MEMORY_DB_INDETERMINATE'; throw error; } }; };
  const a = f.make({ databaseFactory }); await a.initialize(); await assert.rejects(a.put(claim()), { code: 'MEMORY_DB_INDETERMINATE' });
  assert.equal(a.status().durability, 'indeterminate'); await assert.rejects(a.put(claim()), { code: 'MEMORY_DB_INDETERMINATE' }); await assert.rejects(a.close());
  const b = f.make(); await b.initialize(); assert.equal((await b.list()).length, 1); assert.equal(b.status().databaseRevision, 1); assert.equal(b.status().mirrorRevision, 1);
});
test('empty valid legacy imports once and malformed records do not create a database', async t => {
  const f = await fixture(t); const original = JSON.stringify({ version: 0, server, facts: [] }); await fsp.writeFile(f.file, original, { mode: 0o600 });
  let a = f.make(); await a.initialize(); assert.deepEqual(await a.list(), []); assert.equal(a.status().databaseRevision, 1); await a.close();
  a = f.make(); await a.initialize(); assert.equal(a.status().databaseRevision, 1); await a.close();
  const other = await fixture(t); const bad = JSON.stringify({ version: 1, server, records: [{ password: 'secret' }] }); await fsp.writeFile(other.file, bad, { mode: 0o600 });
  const c = other.make(); await assert.rejects(c.initialize(), { code: 'MEMORY_CORRUPT' }); assert.equal(await fsp.readFile(other.file, 'utf8'), bad);
  await assert.rejects(fsp.stat(path.join(other.directory, server + '.sqlite')), { code: 'ENOENT' });
});
test('unsafe SQLite sidecar links are refused without touching their targets', async t => {
  const f = await fixture(t); const target = path.join(f.directory, 'other'); await fsp.writeFile(target, 'unchanged', { mode: 0o600 });
  await fsp.symlink(target, path.join(f.directory, server + '.sqlite-journal'));
  const a = f.make(); await assert.rejects(a.initialize(), { code: 'MEMORY_CORRUPT' }); assert.equal(await fsp.readFile(target, 'utf8'), 'unchanged');
});
test('conflicting legacy recovery candidates require operator resolution', async t => {
  const f = await fixture(t); const raw = JSON.stringify({ version: 1, server, records: [] });
  await fsp.writeFile(f.file, raw, { mode: 0o600 });
  const backup = f.file + '.legacy-' + 'a'.repeat(64) + '.json'; await fsp.writeFile(backup, 'different data', { mode: 0o600 });
  let a = f.make(); await assert.rejects(a.initialize(), { code: 'MEMORY_IMPORT_CONFLICT' }); assert.equal(await fsp.readFile(f.file, 'utf8'), raw);
  await fsp.unlink(f.file); a = f.make(); await assert.rejects(a.initialize(), { code: 'MEMORY_IMPORT_CONFLICT' });
  assert.equal(await fsp.readFile(backup, 'utf8'), 'different data');
});
test('interrupted initial SQLite schema creation resumes from a valid empty database', async t => {
  const { createSqliteClient } = require('../src/social/storage/sqlite-client'); const { DatabaseSync } = require('node:sqlite');
  const f = await fixture(t); const legacy = JSON.stringify({ version: 1, server, records: [] }); await fsp.writeFile(f.file, legacy, { mode: 0o600 });
  const databaseFactory = () => { const db = createSqliteClient(); return { ...db, initialize: async input => { const temp = new DatabaseSync(input.filename); temp.exec('PRAGMA application_id = 0'); temp.close(); const error = new Error('interrupted'); error.code = 'MEMORY_DB_INDETERMINATE'; throw error; } }; };
  const first = f.make({ databaseFactory }); await assert.rejects(first.initialize(), { code: 'MEMORY_DB_INDETERMINATE' });
  assert.ok((await fsp.stat(path.join(f.directory, server + '.sqlite'))).size > 0);
  const second = f.make(); await second.initialize(); assert.equal(second.status().databaseRevision, 1); assert.deepEqual(await second.list(), []);
});
test('interrupted backup publication resumes without accepting partial recovery files', async t => {
  const f = await fixture(t), legacy = JSON.stringify({ version: 0, server, facts: [] });
  await fsp.writeFile(f.file, legacy, { mode: 0o600 });
  const hash = require('node:crypto').createHash('sha256').update(legacy).digest('hex');
  const backup = f.file + '.legacy-' + hash + '.json';
  const stage = backup + '.stage-' + 'a'.repeat(32) + '.tmp';
  await fsp.writeFile(stage, legacy, { mode: 0o600 }); await fsp.link(stage, backup);
  // Another unpublished partial stage is never mistaken for a recovery source.
  const partial = f.file + '.legacy-' + hash + '.json.stage-' + 'b'.repeat(32) + '.tmp';
  await fsp.writeFile(partial, 'partial', { mode: 0o600 });
  const store = f.make(); await store.initialize();
  assert.equal(store.status().databaseRevision, 1); assert.equal(await fsp.readFile(backup, 'utf8'), legacy);
  await assert.rejects(fsp.stat(stage), { code: 'ENOENT' }); assert.equal(await fsp.readFile(partial, 'utf8'), 'partial');
});
test('lock loss while mirroring degrades the manager and leaves temporary material untouched', async t => {
  const f = await fixture(t); let armed = false;
  const io = faultIo({ sync: async (file, real) => {
    await real();
    if (armed && file.endsWith('.tmp')) {
      armed = false; await fsp.unlink(f.lock);
      await fsp.writeFile(f.lock, JSON.stringify({ pid: process.pid, token: 'replacement' }), { mode: 0o600 });
    }
  } });
  const store = f.make({ io }); await store.initialize(); armed = true;
  const result = await store.put(claim()); assert.equal(result.state, 'database_committed_json_pending');
  assert.equal(store.status().state, 'degraded'); assert.equal(store.status().writer, 'uncertain');
  assert.ok((await fsp.readdir(f.directory)).some(name => name.endsWith('.tmp')));
  await assert.rejects(store.put(claim('Bob')), { code: 'MEMORY_LOCKED' });
});
test('uncertain worker close retains the directory lock', async t => {
  const { createSqliteClient } = require('../src/social/storage/sqlite-client');
  const f = await fixture(t); let real;
  const store = f.make({ databaseFactory: () => { real = createSqliteClient(); return { ...real, close: async () => { const error = new Error('worker close failed'); error.code = 'MEMORY_DB_INDETERMINATE'; throw error; } }; } });
  await store.initialize(); await assert.rejects(store.close(), { code: 'MEMORY_DB_INDETERMINATE' });
  assert.ok(await fsp.stat(f.lock)); assert.equal(store.status().writer, 'owned');
  await real.close();
});
