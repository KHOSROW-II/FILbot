'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createSqliteClient } = require('../src/social/storage/sqlite-client');
let sqliteAvailable = false;
try { sqliteAvailable = typeof require('node:sqlite').DatabaseSync === 'function'; } catch (_) {}
const sqliteTest = sqliteAvailable ? test : test.skip;
const { scopeForServer } = require('../src/social/memory-store');
const scope = scopeForServer('example.test', 25565);
const operation = n => n.toString(16).padStart(32, '0');
function row(n, content = 'teams') { return { id: operation(n), server: scope, category: 'clan_mechanic', player: null, content, source: 'player:Alice', confidence: 'provisional', explicitlyConfirmed: true, createdAt: 1000, lastConfirmedAt: 1000, reviewAt: 100000 }; }
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-sqlite-'));
  const file = path.join(dir, scope + '.sqlite'); const clients = [];
  t.after(async () => { for (const client of clients) { try { await client.close(); } catch (_) {} } await fs.rm(dir, { recursive: true, force: true }); });
  async function createFile() { const handle = await fs.open(file, 'wx', 0o600); await handle.close(); }
  function client() { const c = createSqliteClient(); clients.push(c); return c; }
  return { dir, file, client, createFile };
}
sqliteTest('real SQLite worker creates schema and persists ordered complete snapshots', async t => {
  const f = await fixture(t); await f.createFile(); let db = f.client();
  assert.deepEqual((await db.initialize({ filename: f.file, scope, create: true })).records, []);
  const committed = await db.commit({ expectedRevision: 0, operationId: operation(101), records: [row(1), row(2, 'individuals')], updatedAt: 2000 });
  assert.equal(committed.revision, 1); assert.equal(committed.updatedAt, 2000); assert.equal(committed.replayed, false); assert.deepEqual(committed.records, [row(1), row(2, 'individuals')]);
  await db.close(); db = f.client(); assert.deepEqual((await db.initialize({ filename: f.file, scope, create: false })).records, [row(1), row(2, 'individuals')]);
  assert.equal((await fs.stat(f.file)).mode & 0o077, 0);
});
sqliteTest('revision checks and transaction identifiers prevent stale or duplicate application', async t => {
  const f = await fixture(t); await f.createFile(); const db = f.client(); await db.initialize({ filename: f.file, scope, create: true });
  const input = { expectedRevision: 0, operationId: operation(1), records: [row(1)], updatedAt: 2000 };
  assert.equal((await db.commit(input)).revision, 1); const replay = await db.commit(input); assert.equal(replay.replayed, true); assert.equal(replay.revision, 1);
  await assert.rejects(db.commit({ ...input, records: [row(2)] }), { code: 'MEMORY_DB_CONFLICT' });
  await assert.rejects(db.commit({ ...input, updatedAt: 2001 }), { code: 'MEMORY_DB_CONFLICT' });
  await assert.rejects(db.commit({ ...input, operationId: operation(2) }), { code: 'MEMORY_DB_CONFLICT' });
  assert.deepEqual((await db.snapshot()).records, [row(1)]);
});
sqliteTest('invalid records cannot partially replace an existing transaction', async t => {
  const f = await fixture(t); await f.createFile(); const db = f.client(); await db.initialize({ filename: f.file, scope, create: true });
  await db.commit({ expectedRevision: 0, operationId: operation(1), records: [row(1)], updatedAt: 2000 });
  await assert.rejects(db.commit({ expectedRevision: 1, operationId: operation(2), records: [row(2), { ...row(3), confidence: 'confirmed' }], updatedAt: 3000 }), { code: 'MEMORY_DB_INVALID' });
  const result = await db.snapshot(); assert.equal(result.revision, 1); assert.deepEqual(result.records, [row(1)]);
});
sqliteTest('missing, unrelated, unsafe and corrupt SQLite files fail closed', async t => {
  const f = await fixture(t); let db = f.client(); await assert.rejects(db.initialize({ filename: f.file, scope, create: false }), { code: 'MEMORY_DB_INIT_FAILED' }); await db.close();
  await fs.writeFile(f.file, 'not a database', { mode: 0o600 }); db = f.client(); await assert.rejects(db.initialize({ filename: f.file, scope, create: false })); await db.close();
  assert.equal(await fs.readFile(f.file, 'utf8'), 'not a database');
  await fs.unlink(f.file); await fs.writeFile(path.join(f.dir, 'target'), '', { mode: 0o600 }); await fs.symlink('target', f.file);
  db = f.client(); await assert.rejects(db.initialize({ filename: f.file, scope, create: true }), { code: 'MEMORY_DB_INIT_FAILED' });
  assert.equal((await fs.stat(path.join(f.dir, 'target'))).size, 0);
});
sqliteTest('unsupported schema or incorrect server never overwrites database records', async t => {
  const f = await fixture(t); await f.createFile(); let db = f.client(); await db.initialize({ filename: f.file, scope, create: true });
  await db.commit({ expectedRevision: 0, operationId: operation(1), records: [row(1)], updatedAt: 2000 }); await db.close();
  const other = f.client(); await assert.rejects(other.initialize({ filename: f.file, scope: scopeForServer('other.test', 25565), create: false }), { code: 'MEMORY_DB_CORRUPT' }); await other.close();
  db = f.client(); assert.deepEqual((await db.initialize({ filename: f.file, scope, create: false })).records, [row(1)]);
});
sqliteTest('only one worker RPC is in flight and SQLite work does not execute on the caller event loop', async t => {
  const f = await fixture(t); await f.createFile(); const db = f.client(); await db.initialize({ filename: f.file, scope, create: true });
  const first = db.snapshot(); await assert.rejects(db.snapshot(), { code: 'MEMORY_DB_BUSY' }); await first;
  let ticked = false; setImmediate(() => { ticked = true; });
  await db.commit({ expectedRevision: 0, operationId: operation(1), records: Array.from({ length: 512 }, (_, i) => row(i + 1)), updatedAt: 2000 });
  assert.equal(ticked, true); assert.equal((await db.snapshot()).records.length, 512);
});
sqliteTest('canonical record digests are independent of object property insertion order', async t => {
  const f = await fixture(t); await f.createFile(); const db = f.client(); await db.initialize({ filename: f.file, scope, create: true });
  const value = row(1); const reordered = Object.fromEntries(Object.entries(value).reverse());
  assert.equal((await db.commit({ expectedRevision: 0, operationId: operation(1), records: [reordered], updatedAt: 2000 })).revision, 1);
  assert.deepEqual((await db.snapshot()).records, [value]);
});
sqliteTest('real SQLite transaction rollback keeps the previous committed snapshot', async t => {
  const f = await fixture(t); await f.createFile(); const db = f.client(); await db.initialize({ filename: f.file, scope, create: true });
  await db.commit({ expectedRevision: 0, operationId: operation(1), records: [row(1)], updatedAt: 2000 });
  const { DatabaseSync } = require('node:sqlite'); const external = new DatabaseSync(f.file);
  try {
    external.exec("CREATE TRIGGER injected_failure BEFORE INSERT ON records BEGIN SELECT RAISE(ABORT, 'simulated'); END");
    await assert.rejects(db.commit({ expectedRevision: 1, operationId: operation(2), records: [row(2)], updatedAt: 3000 }), { code: 'MEMORY_DB_WRITE_FAILED' });
    const snapshot = await db.snapshot(); assert.equal(snapshot.revision, 1); assert.deepEqual(snapshot.records, [row(1)]);
  } finally { external.exec('DROP TRIGGER injected_failure'); external.close(); }
});
sqliteTest('SQLite busy timeout rejects the batch without changing the committed database', async t => {
  const f = await fixture(t); await f.createFile(); const db = f.client(); await db.initialize({ filename: f.file, scope, create: true, busyTimeoutMs: 10 });
  const { DatabaseSync } = require('node:sqlite'); const external = new DatabaseSync(f.file);
  external.exec('BEGIN IMMEDIATE');
  try { await assert.rejects(db.commit({ expectedRevision: 0, operationId: operation(1), records: [row(1)], updatedAt: 2000 }), { code: 'MEMORY_DB_WRITE_FAILED' }); }
  finally { external.exec('ROLLBACK'); external.close(); }
  assert.equal((await db.snapshot()).revision, 0);
});
sqliteTest('tampered database content and unsupported schema are rejected rather than rewritten', async t => {
  const f = await fixture(t); await f.createFile(); let db = f.client(); await db.initialize({ filename: f.file, scope, create: true });
  await db.commit({ expectedRevision: 0, operationId: operation(1), records: [row(1)], updatedAt: 2000 }); await db.close();
  const { DatabaseSync } = require('node:sqlite'); const external = new DatabaseSync(f.file);
  external.exec("UPDATE records SET content = 'individuals'"); external.close();
  db = f.client(); await assert.rejects(db.initialize({ filename: f.file, scope, create: false }), { code: 'MEMORY_DB_CORRUPT' }); await db.close();
  const inspect = new DatabaseSync(f.file); assert.equal(inspect.prepare('SELECT content FROM records').get().content, 'individuals');
  inspect.exec('PRAGMA user_version = 999'); inspect.close();
  db = f.client(); await assert.rejects(db.initialize({ filename: f.file, scope, create: false }), { code: 'MEMORY_DB_SCHEMA' });
});
sqliteTest('invalid operation metadata is rejected even when record digest matches', async t => {
  const f = await fixture(t); await f.createFile(); let db = f.client(); await db.initialize({ filename: f.file, scope, create: true });
  await db.commit({ expectedRevision: 0, operationId: operation(1), records: [row(1)], updatedAt: 2000 }); await db.close();
  const { DatabaseSync } = require('node:sqlite'); const external = new DatabaseSync(f.file);
  external.exec("UPDATE metadata SET last_operation = 'invalid'"); external.close();
  db = f.client(); await assert.rejects(db.initialize({ filename: f.file, scope, create: false }), { code: 'MEMORY_DB_CORRUPT' });
});
