'use strict';
// SQLite is used from a worker so cross-process transaction waits do not block
// the Minecraft event loop. This is not yet a complete accounting ledger.
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const root = path.resolve(workerData.root), actor = workerData.actor, capacity = workerData.capacity;
const APP_ID = 0x46494c43, MAX_ROWS = 16384;
let db;
function fail(code) { const e = new Error(code); e.code = code; throw e; }
function validId(id) { return typeof id === 'string' && /^[a-f0-9]{32}$/u.test(id); }
function validBytes(value) { return Number.isSafeInteger(value) && value >= 0; }
function safeDir(p) {
  const absolute = path.resolve(p), parsed = path.parse(absolute); let current = parsed.root;
  for (const part of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part); const st = fs.lstatSync(current);
    if (!st.isDirectory() || st.isSymbolicLink()) fail('COORD_UNSAFE_DIRECTORY');
  }
  const st = fs.lstatSync(absolute);
  if ((st.mode & 0o077) || (typeof process.getuid === 'function' && st.uid !== process.getuid())) fail('COORD_UNSAFE_DIRECTORY');
  if (fs.realpathSync(absolute) !== absolute) fail('COORD_ROOT_AMBIGUOUS');
  return st;
}
function syncDir(dir) { const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
function tx(fn) {
  db.exec('BEGIN IMMEDIATE'); let committing = false;
  try { const out = fn(); committing = true; db.exec('COMMIT'); return out; }
  catch (e) { try { db.exec('ROLLBACK'); } catch (_) { if (committing) fail('COORD_COMMIT_INDETERMINATE'); } throw e; }
}
function initialize() {
  if (!validId(actor)) fail('COORD_INVALID_OWNER');
  if (!validBytes(capacity) || capacity < 1) fail('COORD_INVALID_CAPACITY');
  const rootStat = safeDir(root), dir = path.join(root, '.storage-coordinator');
  try { fs.mkdirSync(dir, { mode:0o700 }); syncDir(root); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  safeDir(dir); const file = path.join(dir, 'state.sqlite');
  try { const fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } syncDir(dir); } catch(e) { if(e.code !== 'EEXIST') throw e; }
  const st = fs.lstatSync(file); if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || (st.mode & 0o077) || (typeof process.getuid === 'function' && st.uid !== process.getuid())) fail('COORD_UNSAFE_DB');
  db = new DatabaseSync(file); db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
  tx(() => {
    const id = db.prepare('PRAGMA application_id').get().application_id, version = db.prepare('PRAGMA user_version').get().user_version;
    const objects = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view','trigger') AND name NOT LIKE 'sqlite_%'").all();
    if (id === 0 && version === 0 && objects.length === 0) {
      db.exec(`CREATE TABLE root_identity (device TEXT NOT NULL, inode TEXT NOT NULL, path TEXT NOT NULL, capacity INTEGER NOT NULL);
      CREATE TABLE actors (id TEXT PRIMARY KEY, pid INTEGER NOT NULL, hostname TEXT NOT NULL, boot TEXT, start_ticks TEXT, state TEXT NOT NULL);
      CREATE TABLE leases (name TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL);
      CREATE TABLE reservations (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, bytes INTEGER NOT NULL, actual INTEGER, state TEXT NOT NULL);
      PRAGMA application_id=${APP_ID}; PRAGMA user_version=1;`);
      db.prepare('INSERT INTO root_identity VALUES (?,?,?,?)').run(String(rootStat.dev),String(rootStat.ino),root,capacity);
    } else if (id !== APP_ID || version !== 1 || objects.length !== 4 || !['root_identity','actors','leases','reservations'].every(n=>objects.some(x=>x.name===n))) fail('COORD_UNSUPPORTED_SCHEMA');
    const rows = db.prepare('SELECT * FROM root_identity').all();
    if(rows.length !== 1 || rows[0].device !== String(rootStat.dev) || rows[0].inode !== String(rootStat.ino) || rows[0].path !== root) fail('COORD_ROOT_CHANGED');
    if (rows[0].capacity !== capacity) fail('COORD_CAPACITY_MISMATCH');
  });
  const integrity = db.prepare('PRAGMA quick_check').all(); if(integrity.length !== 1 || integrity[0].quick_check !== 'ok') fail('COORD_CORRUPT');
  let identity = { boot:null, startTicks:null };
  try { const boot=fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim(), raw=fs.readFileSync(`/proc/${process.pid}/stat`,'utf8'), start=raw.slice(raw.lastIndexOf(')')+2).trim().split(/\s+/u)[19]; if (/^[a-f0-9-]{36}$/u.test(boot) && /^\d+$/u.test(start)) identity={boot,startTicks:start}; } catch (_) {}
  tx(() => { if(db.prepare('SELECT COUNT(*) AS n FROM actors').get().n >= MAX_ROWS) fail('COORD_FULL'); db.prepare("INSERT INTO actors VALUES (?,?,?,?,?,'active')").run(actor,process.pid,os.hostname(),identity.boot,identity.startTicks); });
  return { root, device:String(rootStat.dev), inode:String(rootStat.ino), schemaVersion:1 };
}
function ensureOwner() { const row=db.prepare('SELECT state FROM actors WHERE id=?').get(actor); if(!row || row.state !== 'active') fail('COORD_OWNER_NOT_ACTIVE'); }
function validKind(v) { return typeof v === 'string' && /^[a-z][a-z0-9_-]{0,47}$/u.test(v); }
function invoke(method, input = {}) {
  if(method==='initialize') return initialize();
  if(!db) fail('COORD_NOT_INITIALIZED');
  if(method==='status') {
    const a=db.prepare("SELECT COUNT(*) AS n FROM actors WHERE state='active'").get().n;
    const l=db.prepare('SELECT COUNT(*) AS n FROM leases').get().n;
    const r=db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(bytes),0) AS bytes FROM reservations WHERE state IN ('reserved','started','completed','interrupted','failed')").get();
    const committed=db.prepare("SELECT COALESCE(SUM(actual),0) AS bytes FROM reservations WHERE state='committed'").get().bytes;
    if(!validBytes(r.bytes)||!validBytes(committed)) fail('COORD_ACCOUNTING_OVERFLOW');
    return { schemaVersion:1, root, activeRegistrations:a, leases:l, pendingReservations:r.n, reservedBytes:r.bytes, committedBytes:committed, capacity, accountingScope:'coordinator reservations only; not total disk usage', reconciliation:'manual_inspection_required_for_abandoned_records' };
  }
  if(method==='reserve') return tx(()=> {
    ensureOwner(); if(!validBytes(input.bytes)||input.bytes===0||!validKind(input.kind)) fail('COORD_INVALID_RESERVATION');
    if(db.prepare('SELECT COUNT(*) AS n FROM reservations').get().n>=MAX_ROWS) fail('COORD_FULL');
    const totals=db.prepare("SELECT COALESCE(SUM(CASE WHEN state IN ('reserved','started','completed','interrupted','failed') THEN bytes WHEN state='committed' THEN actual ELSE 0 END),0) AS n FROM reservations").get().n;
    if(!validBytes(totals) || !Number.isSafeInteger(totals+input.bytes) || totals+input.bytes>capacity) fail('COORD_CAPACITY_EXCEEDED');
    const id=crypto.randomBytes(16).toString('hex'); db.prepare("INSERT INTO reservations VALUES (?,?,?,?,NULL,'reserved')").run(id,actor,input.kind,input.bytes); return {id,bytes:input.bytes,state:'reserved'};
  });
  if(method==='transition') return tx(()=> {
    ensureOwner(); if(!validId(input.id) || !['started','completed','committed','released','failed'].includes(input.state)) fail('COORD_INVALID_TRANSITION');
    const r=db.prepare('SELECT * FROM reservations WHERE id=?').get(input.id); if(!r || r.owner!==actor) fail('COORD_NOT_OWNER');
    if(r.state===input.state) { if(input.state==='committed' && input.actual!==r.actual) fail('COORD_CONFLICT'); return {state:r.state,replayed:true}; }
    const allowed={reserved:['started','released'],started:['completed','failed'],completed:['committed','failed']};
    if(!allowed[r.state] || !allowed[r.state].includes(input.state)) fail('COORD_INVALID_TRANSITION');
    if(input.state==='committed' && (!validBytes(input.actual)||input.actual>r.bytes)) fail('COORD_INVALID_ACTUAL');
    db.prepare('UPDATE reservations SET state=?, actual=? WHERE id=?').run(input.state,input.state==='committed'?input.actual:null,input.id); return {state:input.state,replayed:false};
  });
  if(method==='acquire') return tx(()=> {
    ensureOwner(); if(!validKind(input.name)||!validKind(input.kind)) fail('COORD_INVALID_LEASE');
    if(db.prepare('SELECT COUNT(*) AS n FROM leases').get().n>=MAX_ROWS) fail('COORD_FULL');
    if(db.prepare('SELECT * FROM leases WHERE name=?').get(input.name)) fail('COORD_LEASE_BUSY');
    db.prepare('INSERT INTO leases VALUES (?,?,?)').run(input.name,actor,input.kind); return { name:input.name, kind:input.kind };
  });
  if(method==='releaseLease') return tx(()=> {
    ensureOwner(); if(!validKind(input.name)) fail('COORD_INVALID_LEASE');
    const r=db.prepare('SELECT * FROM leases WHERE name=?').get(input.name); if(!r || r.owner!==actor) fail('COORD_NOT_OWNER');
    db.prepare('DELETE FROM leases WHERE name=? AND owner=?').run(input.name,actor); return {released:true};
  });
  if(method==='reconcile') return tx(()=> {
    // Only same-host, same-boot, PID/start-tick evidence is accepted. Once
    // that proves an actor is dead, its mutex leases can be released safely;
    // reservations stay interrupted so their capacity remains accounted for.
    ensureOwner(); const host=os.hostname(); let boot;
    try { boot=fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim(); } catch (_) { return {interrupted:0, ambiguous:true}; }
    let interrupted=0, ambiguous=false, releasedLeases=0;
    for(const row of db.prepare("SELECT * FROM actors WHERE state='active' AND id<>?").all(actor)) {
      if(row.hostname!==host || !row.boot || !row.start_ticks || row.boot!==boot) { ambiguous=true; continue; }
      let raw; try { raw=fs.readFileSync(`/proc/${row.pid}/stat`,'utf8'); } catch(e) { if(e.code!=='ENOENT' && e.code!=='ESRCH') {ambiguous=true; continue;} }
      let stale=!raw;
      if(raw) { const ticks=raw.slice(raw.lastIndexOf(')')+2).trim().split(/\s+/u)[19]; if(!/^\d+$/u.test(ticks||'')) {ambiguous=true; continue;} stale=ticks!==row.start_ticks; }
      if(stale) {
        db.prepare("UPDATE actors SET state='interrupted' WHERE id=? AND state='active'").run(row.id);
        db.prepare("UPDATE reservations SET state='interrupted' WHERE owner=? AND state IN ('reserved','started','completed')").run(row.id);
        releasedLeases += db.prepare('DELETE FROM leases WHERE owner=?').run(row.id).changes;
        interrupted++;
      }
    }
    return {interrupted,ambiguous,capacityReclaimed:0,releasedLeases};
  });
  if(method==='close') {
    tx(()=>{ ensureOwner(); if(db.prepare('SELECT COUNT(*) AS n FROM leases WHERE owner=?').get(actor).n) fail('COORD_PENDING_LEASE'); if(db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE owner=? AND state IN ('reserved','started','completed')").get(actor).n) fail('COORD_PENDING_RESERVATION'); db.prepare("UPDATE actors SET state='closed' WHERE id=?").run(actor); });
    db.close(); db=null; return {closed:true};
  }
  fail('COORD_UNKNOWN_METHOD');
}
parentPort.on('message', ({id, method, input}) => {
  try { parentPort.postMessage({id,ok:true,value:invoke(method,input)}); }
  catch(e) {
    const causeClass = ['Error','TypeError','RangeError','AbortError','SyntaxError'].includes(e.name) ? e.name : 'Error';
    const causeCode = typeof e.code === 'string' && /^[A-Z0-9_]{1,64}$/u.test(e.code) ? e.code : null;
    parentPort.postMessage({id,ok:false,code:/^COORD_[A-Z_]+$/u.test(e.code||'')?e.code:'COORD_IO_ERROR',causeClass,causeCode});
  }
});
