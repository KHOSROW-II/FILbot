'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { verifySegment, validateMetadata } = require('../src/diagnostics/segment-integrity');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-seg-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const id = 'a'.repeat(32), app = 'b'.repeat(32);
  const rows = [1, 2].map(sequence => ({ timestamp: '2026-12-07T00:00:00.000Z', level: 'INFO', subsystem: 'minecraft.chat', event: 'MESSAGE_RECEIVED', applicationId: app, segmentId: id, sequence, context: {} }));
  const data = Buffer.from(rows.map(JSON.stringify).join('\n') + '\n');
  const meta = { segmentId: id, applicationId: app, subsystem: 'minecraft.chat', formatVersion: 1, createdAt: '2026-12-07T00:00:00.000Z', sealedAt: '2026-12-07T00:01:00.000Z', firstSequence: 1, lastSequence: 2, eventCount: 2, uncompressedBytes: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex'), state: 'SEALED' };
  async function file(name, bytes) { const dest = path.join(root, name); await fs.writeFile(dest, bytes, { mode: 0o600 }); return dest; }
  return { root, rows, data, meta, file };
}
test('stream-verifies raw and gzip representations against segment identity, count and SHA-256', async t => {
  const f = await fixture(t), raw = await f.file('segment.jsonl', f.data), gz = await f.file('segment.jsonl.gz', zlib.gzipSync(f.data));
  const a = await verifySegment(raw, f.meta), b = await verifySegment(gz, f.meta, { compressed: true });
  assert.deepEqual(a, b); assert.equal(a.eventCount, 2); assert.equal(a.sha256, f.meta.sha256);
});
test('rejects corruption, wrong identity, count, truncated gzip and incomplete lines without altering bytes', async t => {
  const f = await fixture(t); const wrong = await f.file('wrong.jsonl', f.data);
  await assert.rejects(verifySegment(wrong, { ...f.meta, sha256: '0'.repeat(64) }), /SEGMENT_INTEGRITY_MISMATCH/);
  await assert.rejects(verifySegment(wrong, { ...f.meta, segmentId: 'c'.repeat(32) }), /SEGMENT_IDENTITY_MISMATCH/);
  const gzip = zlib.gzipSync(f.data); const bad = await f.file('bad.gz', gzip.subarray(0, gzip.length - 3));
  await assert.rejects(verifySegment(bad, f.meta, { compressed: true }));
  const partial = f.data.subarray(0, f.data.length - 1), partialPath = await f.file('partial.jsonl', partial);
  const meta = { ...f.meta, uncompressedBytes: partial.length, sha256: crypto.createHash('sha256').update(partial).digest('hex') };
  await assert.rejects(verifySegment(partialPath, meta), /SEGMENT_PARTIAL_LINE/);
  assert.deepEqual(await fs.readFile(partialPath), partial); assert.deepEqual(await fs.readFile(bad), gzip.subarray(0, gzip.length - 3));
});
test('rejects unsafe file types, hard links and invalid metadata', async t => {
  const f = await fixture(t), raw = await f.file('raw.jsonl', f.data), link = path.join(f.root, 'link.jsonl');
  await fs.link(raw, link); await assert.rejects(verifySegment(raw, f.meta), /UNSAFE_SEGMENT_FILE/);
  assert.throws(() => validateMetadata({ ...f.meta, state: 'garbage' }), /INVALID_SEGMENT_METADATA/);
  assert.throws(() => validateMetadata({ ...f.meta, applicationId: 'not-an-id' }), /INVALID_SEGMENT_METADATA/);
});

test('owner identity detects live processes, PID reuse and ambiguous foreign ownership', { skip: process.platform !== 'linux' }, async t => {
  const { createOwner, readOwner, ownerState } = require('../src/diagnostics/log-ownership');
  const f = await fixture(t), app = 'b'.repeat(32), { file, owner, handle } = await createOwner(f.root, app);
  t.after(() => handle.close());
  const observed = await readOwner(file, app); assert.equal(observed.owner.token, owner.token);
  assert.equal(await ownerState(owner, app), 'active');
  assert.equal(await ownerState({ ...owner, startTicks: '0' }, app), 'stale');
  assert.equal(await ownerState({ ...owner, hostname: 'foreign.example' }, app), 'unknown');
  await assert.rejects(createOwner(f.root, app), { code: 'EEXIST' });
  const content = await fs.readFile(file, 'utf8'); await fs.unlink(file); await fs.symlink(path.join(f.root, 'other'), file);
  await assert.rejects(readOwner(file, app)); assert.ok(content.includes(owner.token));
});

test('archiver verifies and publishes before retiring a sealed source', async t => {
  const { archiveSegment, readMetadata } = require('../src/diagnostics/segment-archiver');
  const f = await fixture(t), source = await f.file('segment.jsonl', f.data), archive = path.join(f.root, 'segment.jsonl.gz');
  await archiveSegment({ source, archive, metadata: f.meta });
  await assert.rejects(fs.stat(source), { code: 'ENOENT' });
  assert.equal((await readMetadata(archive + '.meta.json')).state, 'ARCHIVED');
  assert.deepEqual(zlib.gunzipSync(await fs.readFile(archive)), f.data);
});
test('archiver refuses a conflicting archive and retains the original sealed source', async t => {
  const { archiveSegment } = require('../src/diagnostics/segment-archiver');
  const f = await fixture(t), source = await f.file('source.jsonl', f.data), archive = await f.file('segment.jsonl.gz', zlib.gzipSync(Buffer.from('conflict')));
  await assert.rejects(archiveSegment({ source, archive, metadata: f.meta }));
  assert.deepEqual(await fs.readFile(source), f.data); assert.equal(zlib.gunzipSync(await fs.readFile(archive)).toString(), 'conflict');
});

test('production logger seals and compresses with stable segment metadata and no truncation', async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const { discover, timeline } = require('../src/diagnostics/log-timeline');
  const f = await fixture(t), logger = createStructuredLogger({ directory: f.root, maxFileEvents: 2 });
  for (let i = 0; i < 5; i++) { assert.equal(logger.chat.info('MESSAGE_RECEIVED', { count: i }), true); await logger.flush(); }
  await logger.close(); assert.equal(logger.status().subsystems.chat.rotations, 2);
  const files = await discover(f.root), stats = { matched: 0, partial: 0, malformed: 0, archives: 0 }, rows = [];
  for await (const row of timeline(files, {}, stats)) rows.push(row);
  assert.deepEqual(rows.map(row => row.context.count), [0, 1, 2, 3, 4]);
  assert.equal(new Set(rows.map(row => row.segmentId)).size, 3); assert.equal(stats.archives, 2);
  assert.deepEqual(rows.map(row => row.sequence), [1, 2, 3, 4, 5]);
  assert.equal(logger.status().compression.completed, 2);
});

test('duplicate verified raw and archived representations appear only once in the timeline', async t => {
  const { discover, timeline } = require('../src/diagnostics/log-timeline');
  const f = await fixture(t), folder = path.join(f.root, 'archive', 'minecraft', 'chat'); await fs.mkdir(folder, { recursive: true });
  const base = `chat-v1-1800000000000-${f.meta.segmentId}.jsonl`, raw = path.join(folder, base), archive = raw + '.gz';
  await fs.writeFile(raw, f.data, { mode: 0o600 }); await fs.writeFile(raw + '.meta.json', JSON.stringify(f.meta), { mode: 0o600 });
  await fs.writeFile(archive, zlib.gzipSync(f.data), { mode: 0o600 }); await fs.writeFile(archive + '.meta.json', JSON.stringify({ ...f.meta, state: 'ARCHIVED' }), { mode: 0o600 });
  for (let run = 0; run < 2; run++) {
    const files = await discover(f.root), stats = { matched: 0, partial: 0, malformed: 0, archives: 0 }, rows = [];
    for await (const row of timeline(files, {}, stats)) rows.push(row);
    assert.equal(rows.length, 2); assert.deepEqual(rows.map(row => row.sequence), [1, 2]); assert.equal(stats.archives, 1);
  }
  await fs.writeFile(archive, 'broken');
  const files = await discover(f.root), stats = { matched: 0, partial: 0, malformed: 0, archives: 0 }, rows = [];
  for await (const row of timeline(files, {}, stats)) rows.push(row);
  assert.equal(rows.length, 2); assert.equal(stats.archives, 0); assert.equal(await fs.readFile(archive, 'utf8'), 'broken');
});

test('active segment manifest reconstruction refuses incomplete records without modifying the file', async t => {
  const { describeActive } = require('../src/diagnostics/segment-integrity');
  const f = await fixture(t), active = await f.file('active.jsonl', f.data);
  const args = { segmentId: f.meta.segmentId, applicationId: f.meta.applicationId, subsystem: f.meta.subsystem, sealedAt: f.meta.sealedAt };
  const meta = await describeActive(active, args); assert.equal(meta.sha256, f.meta.sha256); assert.equal(meta.eventCount, 2);
  const partial = Buffer.concat([f.data, Buffer.from('{"timestamp":')]); await fs.writeFile(active, partial);
  await assert.rejects(describeActive(active, args), /SEGMENT_PARTIAL_LINE/); assert.deepEqual(await fs.readFile(active), partial);
});

test('restart recovers a complete active segment left by a terminated process', { skip: process.platform !== 'linux', timeout: 10000 }, async t => {
  const { spawn } = require('node:child_process'); const { once } = require('node:events');
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger'); const { discover, timeline } = require('../src/diagnostics/log-timeline');
  const f = await fixture(t);
  const script = `const {createStructuredLogger}=require(${JSON.stringify(path.resolve('src/diagnostics/structured-logger'))}); const l=createStructuredLogger({directory:process.argv[1]}); l.chat.info('MESSAGE_RECEIVED',{count:71}); l.flush().then(()=>console.log('READY')); setInterval(()=>{},1000);`;
  const child = spawn(process.execPath, ['-e', script, f.root], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  let output = ''; for await (const chunk of child.stdout) { output += chunk; if (output.includes('READY')) break; }
  child.kill('SIGKILL'); await once(child, 'exit');
  const next = createStructuredLogger({ directory: f.root }); next.ai.info('REQUEST_STARTED', {}); await next.close();
  assert.equal(next.status().recovery.recovered, 1);
  const stats = { matched: 0, partial: 0, malformed: 0, archives: 0 }, rows = [];
  for await (const row of timeline(await discover(f.root), {}, stats)) rows.push(row);
  assert.equal(rows.filter(row => row.event === 'MESSAGE_RECEIVED' && row.context.count === 71).length, 1);
  const repeat = createStructuredLogger({ directory: f.root }); await repeat.close();
  const rows2 = []; for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) rows2.push(row);
  assert.equal(rows2.filter(row => row.event === 'MESSAGE_RECEIVED' && row.context.count === 71).length, 1);
});

test('recovery does not seal or move an active logger process segment', { skip: process.platform !== 'linux' }, async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const f = await fixture(t), writer = createStructuredLogger({ directory: f.root });
  writer.chat.info('MESSAGE_RECEIVED', { count: 1 }); await writer.flush();
  const file = writer.status().subsystems.chat.file, before = await fs.stat(file);
  const other = createStructuredLogger({ directory: f.root }); other.ai.info('REQUEST_STARTED', {}); await other.close();
  assert.ok(other.status().recovery.activeOwners >= 1);
  const after = await fs.stat(file); assert.equal(before.ino, after.ino);
  writer.chat.info('MESSAGE_RECEIVED', { count: 2 }); await writer.close();
  const rows = (await fs.readFile(file, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(row => row.context.count), [1, 2]);
});

test('process termination at sealing boundaries preserves durable events and recovery is repeatable', { skip: process.platform !== 'linux', timeout: 20000 }, async t => {
  const { spawn } = require('node:child_process'); const { once } = require('node:events');
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger'); const { discover, timeline } = require('../src/diagnostics/log-timeline');
  for (const boundary of ['before_seal_sync', 'after_seal_sync', 'after_sealed_publication', 'before_new_active', 'after_new_active']) {
    const f = await fixture(t), loggerFile = path.resolve('src/diagnostics/structured-logger');
    const script = `const {createStructuredLogger}=require(${JSON.stringify(loggerFile)}); const l=createStructuredLogger({directory:process.argv[1],maxFileEvents:1,faultHook:p=>{if(p===process.argv[2])process.kill(process.pid,'SIGKILL')}}); (async()=>{l.chat.info('MESSAGE_RECEIVED',{count:71});await l.flush();l.chat.info('MESSAGE_RECEIVED',{count:72});await l.flush();process.exit(2)})();`;
    const child = spawn(process.execPath, ['-e', script, f.root, boundary], { stdio: 'ignore' }); const [code, signal] = await once(child, 'exit');
    assert.equal(code, null, boundary); assert.equal(signal, 'SIGKILL', boundary);
    for (let run = 0; run < 2; run++) {
      const recovery = createStructuredLogger({ directory: f.root }); await recovery.close();
      assert.equal(recovery.status().recovery.state, 'ready', boundary + ' ' + JSON.stringify(recovery.status().recovery));
      const rows = []; for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) rows.push(row);
      assert.equal(rows.filter(row => row.context.count === 71).length, 1, boundary);
    }
  }
});

test('process termination across compression publication retains each durable event', { skip: process.platform !== 'linux', timeout: 20000 }, async t => {
  const { spawn } = require('node:child_process'); const { once } = require('node:events');
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger'); const { discover, timeline } = require('../src/diagnostics/log-timeline');
  for (const boundary of ['during_gzip', 'after_gzip_completion', 'before_archive_publication', 'after_archive_publication', 'before_source_retirement', 'after_source_retirement']) {
    const f = await fixture(t), loggerFile = path.resolve('src/diagnostics/structured-logger');
    const script = `const {createStructuredLogger}=require(${JSON.stringify(loggerFile)});const l=createStructuredLogger({directory:process.argv[1],maxFileEvents:1,faultHook:p=>{if(p===process.argv[2])process.kill(process.pid,'SIGKILL')}}); (async()=>{l.chat.info('MESSAGE_RECEIVED',{count:71});await l.flush();l.chat.info('MESSAGE_RECEIVED',{count:72});await l.flush();await l.close();process.exit(2)})();`;
    const child = spawn(process.execPath, ['-e', script, f.root, boundary], { stdio: 'ignore' }); const [code, signal] = await once(child, 'exit');
    assert.equal(code, null, boundary); assert.equal(signal, 'SIGKILL', boundary);
    for (let run = 0; run < 2; run++) {
      const logger = createStructuredLogger({ directory: f.root }); await logger.close();
      assert.equal(logger.status().recovery.state, 'ready', boundary + ' ' + JSON.stringify(logger.status().recovery));
      const rows = []; for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) rows.push(row);
      assert.equal(rows.filter(row => row.context.count === 71).length, 1, boundary);
      assert.ok(rows.filter(row => row.context.count === 72).length <= 1, boundary);
    }
  }
});

test('unexpected owner replacement stops writes and surfaces a failure', { skip: process.platform !== 'linux' }, async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger'); const f = await fixture(t), logger = createStructuredLogger({ directory: f.root });
  logger.chat.info('MESSAGE_RECEIVED', { count: 1 }); await logger.flush();
  const file = logger.status().subsystems.chat.file, before = await fs.readFile(file, 'utf8');
  const owner = path.join(f.root, '.owners', logger.applicationId + '.owner'); const content = await fs.readFile(owner, 'utf8');
  await fs.unlink(owner); await fs.writeFile(owner, content, { mode: 0o600 });
  logger.chat.info('MESSAGE_RECEIVED', { count: 2 }); await assert.rejects(logger.flush(), { code: 'LOG_FLUSH_FAILED' });
  assert.equal(await fs.readFile(file, 'utf8'), before); assert.equal(logger.status().subsystems.chat.error, 'SYNC_FAILED');
  await assert.rejects(logger.close(), { code: 'LOG_FLUSH_FAILED' });
});

test('slow compression does not block writer and queue saturation retains sealed data', { timeout: 10000 }, async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const { discover, timeline } = require('../src/diagnostics/log-timeline');
  const f = await fixture(t); let release, started;
  const gate = new Promise(resolve => { release = resolve; }); const began = new Promise(resolve => { started = resolve; });
  const logger = createStructuredLogger({ directory: f.root, maxFileEvents: 1, compressionConcurrency: 1, compressionQueueSize: 1,
    faultHook: point => { if (point === 'during_gzip') { started(); return gate; } } });
  logger.chat.info('MESSAGE_RECEIVED', { count: 0 }); await logger.flush();
  logger.chat.info('MESSAGE_RECEIVED', { count: 1 }); await logger.flush(); await began;
  logger.chat.info('MESSAGE_RECEIVED', { count: 2 }); await logger.flush();
  logger.chat.info('MESSAGE_RECEIVED', { count: 3 }); await logger.flush();
  assert.equal(logger.status().subsystems.chat.rotations, 3);
  assert.equal(logger.status().subsystems.chat.compressionError, 'COMPRESSION_QUEUE_FULL');
  assert.equal(logger.status().compression.active, 1); assert.equal(logger.status().compression.queued, 1);
  release(); await logger.close(); const rows = [];
  for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) rows.push(row);
  assert.deepEqual(rows.map(row => row.context.count), [0, 1, 2, 3]);
  assert.equal(logger.status().compression.completed, 2);
  const restarted = createStructuredLogger({ directory: f.root }); await restarted.close();
  assert.ok(restarted.status().recovery.recovered >= 2);
  const replay = []; for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) replay.push(row);
  assert.deepEqual(replay.map(row => row.context.count), [0, 1, 2, 3]);
});

test('sealed segment integrity rejects metadata count and sequence mismatches', async t => {
  const f = await fixture(t), raw = await f.file('segment.jsonl', f.data);
  await assert.rejects(verifySegment(raw, { ...f.meta, eventCount: 3 }), /SEGMENT_INTEGRITY_MISMATCH/);
  await assert.rejects(verifySegment(raw, { ...f.meta, firstSequence: 2 }), /SEGMENT_INTEGRITY_MISMATCH/);
  await assert.rejects(verifySegment(raw, { ...f.meta, lastSequence: 3 }), /SEGMENT_INTEGRITY_MISMATCH/);
});

test('incomplete active segment remains readable with an inspection-required recovery status', async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger'); const { discover, timeline } = require('../src/diagnostics/log-timeline');
  const f = await fixture(t), writer = createStructuredLogger({ directory: f.root });
  writer.chat.info('MESSAGE_RECEIVED', { count: 7 }); await writer.flush(); const active = writer.status().subsystems.chat.file; await writer.close();
  await fs.appendFile(active, '{"partial":'); const before = await fs.readFile(active);
  const restarted = createStructuredLogger({ directory: f.root }); await restarted.close();
  assert.equal(restarted.status().recovery.state, 'inspection_required'); assert.deepEqual(await fs.readFile(active), before);
  const stats = { matched: 0, partial: 0, malformed: 0, archives: 0 }, rows = [];
  for await (const row of timeline(await discover(f.root), {}, stats)) rows.push(row);
  assert.equal(rows.filter(row => row.context.count === 7).length, 1); assert.equal(stats.partial, 1);
});

test('corrupt archive is quarantined when a verified raw segment exists', async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger'); const { discover, timeline } = require('../src/diagnostics/log-timeline');
  const f = await fixture(t), writer = createStructuredLogger({ directory: f.root, maxFileEvents: 1 });
  writer.chat.info('MESSAGE_RECEIVED', { count: 10 }); await writer.flush();
  writer.chat.info('MESSAGE_RECEIVED', { count: 11 }); await writer.flush(); await writer.close();
  const archiveDir = path.join(f.root, 'archive', 'minecraft', 'chat');
  const gz = path.join(archiveDir, (await fs.readdir(archiveDir)).find(n => n.endsWith('.jsonl.gz')));
  const raw = gz.slice(0, -3), bytes = zlib.gunzipSync(await fs.readFile(gz));
  await fs.writeFile(raw, bytes, { mode: 0o600 }); await fs.writeFile(gz, 'corrupt archive');
  const restarted = createStructuredLogger({ directory: f.root }); await restarted.close();
  assert.equal(restarted.status().recovery.quarantined, 1);
  const quarantine = path.join(f.root, 'quarantine'), entries = await fs.readdir(quarantine);
  const preserved = entries.find(name => name.endsWith('.data')), reason = entries.find(name => name.endsWith('.reason.json'));
  assert.equal(await fs.readFile(path.join(quarantine, preserved), 'utf8'), 'corrupt archive');
  assert.equal(JSON.parse(await fs.readFile(path.join(quarantine, reason), 'utf8')).reason, 'CORRUPT_ARCHIVE');
  const rows = []; for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) rows.push(row);
  assert.deepEqual(rows.map(row => row.context.count), [10, 11]);
});

test('interrupted seal metadata is preserved and explicitly reported for inspection', { skip: process.platform !== 'linux', timeout: 10000 }, async t => {
  const { spawn } = require('node:child_process'); const { once } = require('node:events');
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger'); const { discover, timeline } = require('../src/diagnostics/log-timeline');
  const f = await fixture(t), loggerFile = path.resolve('src/diagnostics/structured-logger');
  const script = `const {createStructuredLogger}=require(${JSON.stringify(loggerFile)});const l=createStructuredLogger({directory:process.argv[1],maxFileEvents:1,faultHook:p=>{if(p==='after_sealed_metadata')process.kill(process.pid,'SIGKILL')}});(async()=>{l.chat.info('MESSAGE_RECEIVED',{count:41});await l.flush();l.chat.info('MESSAGE_RECEIVED',{count:42});await l.flush()})();`;
  const child = spawn(process.execPath, ['-e', script, f.root], { stdio: 'ignore' }); const [code, signal] = await once(child, 'exit'); assert.equal(code, null); assert.equal(signal, 'SIGKILL');
  for (let run = 0; run < 2; run++) {
    const logger = createStructuredLogger({ directory: f.root }); await logger.close();
    assert.equal(logger.status().recovery.state, 'inspection_required');
    const rows = []; for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) rows.push(row);
    assert.equal(rows.filter(row => row.context.count === 41).length, 1);
  }
});

test('byte and UTC-day boundaries seal independent, bounded ordered segments', async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger'); const { discover, timeline } = require('../src/diagnostics/log-timeline');
  const f = await fixture(t); let clock = Date.parse('2026-12-07T23:59:59Z');
  const logger = createStructuredLogger({ directory: f.root, maxFileBytes: 1024, now: () => clock });
  for (let i = 0; i < 12; i++) { logger.chat.info('MESSAGE_RECEIVED', { count: i }); if (i === 6) clock += 2000; await logger.flush(); }
  await logger.close(); assert.ok(logger.status().subsystems.chat.rotations >= 3);
  const rows = []; for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) rows.push(row);
  assert.deepEqual(rows.map(row => row.context.count), Array.from({ length: 12 }, (_, i) => i));
  const dir = path.join(f.root, 'archive', 'minecraft', 'chat');
  for (const file of (await fs.readdir(dir)).filter(n => n.endsWith('.gz.meta.json'))) {
    const meta = JSON.parse(await fs.readFile(path.join(dir, file), 'utf8')); assert.ok(meta.uncompressedBytes <= 1024); assert.equal(meta.state, 'ARCHIVED');
  }
});

test('concurrent queued subsystem writes preserve per-stream order across sealing', async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger'); const { discover, timeline } = require('../src/diagnostics/log-timeline');
  const f = await fixture(t), logger = createStructuredLogger({ directory: f.root, maxFileEvents: 3, maxEvents: 128 });
  for (let i = 0; i < 24; i++) { assert.ok(logger.chat.info('MESSAGE_RECEIVED', { count: i })); assert.ok(logger.ai.info('REQUEST_STARTED', { count: i })); }
  await logger.close(); const rows = []; for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) rows.push(row);
  for (const subsystem of ['minecraft.chat', 'ai.requests']) assert.deepEqual(rows.filter(row => row.subsystem === subsystem).map(row => row.context.count), Array.from({ length: 24 }, (_, i) => i));
});

test('flush synchronizes the active file and reports an injected sync failure', async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const f = await fixture(t); let syncs = 0, fail = true;
  const logger = createStructuredLogger({ directory: f.root, faultHook: point => {
    if (point === 'before_active_fsync') { syncs++; if (fail) throw Error('injected sync failure'); }
  } });
  assert.equal(logger.chat.info('MESSAGE_RECEIVED', { count: 1 }), true);
  await assert.rejects(logger.flush(), { code: 'LOG_FLUSH_FAILED' });
  assert.equal(logger.status().subsystems.chat.error, 'SYNC_FAILED');
  fail = false; await logger.flush(); assert.equal(syncs, 2);
  await logger.close();
});

test('same-size active inode replacement is not appended to or accepted as durable', async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const f = await fixture(t), logger = createStructuredLogger({ directory: f.root });
  assert.equal(logger.chat.info('MESSAGE_RECEIVED', { count: 1 }), true); await logger.flush();
  const active = logger.status().subsystems.chat.file, original = await fs.readFile(active);
  await fs.rename(active, active + '.preserved');
  await fs.writeFile(active, original, { mode: 0o600 });
  assert.equal(logger.chat.info('MESSAGE_RECEIVED', { count: 2 }), true);
  await assert.rejects(logger.flush(), { code: 'LOG_FLUSH_FAILED' });
  assert.deepEqual(await fs.readFile(active), original);
  assert.deepEqual(await fs.readFile(active + '.preserved'), original);
  await assert.rejects(logger.close(), { code: 'LOG_FLUSH_FAILED' });
});

test('verification rejects backwards or invalid event timestamps even when manifest hash matches', async t => {
  const f = await fixture(t);
  for (const timestamp of ['2026-12-06T23:59:59.000Z', '2026-02-31T00:00:00.000Z']) {
    const data = Buffer.from([f.rows[0], { ...f.rows[1], timestamp }].map(JSON.stringify).join('\n') + '\n');
    const file = await f.file('timestamp.jsonl', data);
    const metadata = { ...f.meta, uncompressedBytes: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') };
    await assert.rejects(verifySegment(file, metadata), /SEGMENT_IDENTITY_MISMATCH/);
  }
});
