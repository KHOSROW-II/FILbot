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
  assert.equal(rows.filter(row => row.context.count === 7).length, 1); assert.equal(stats.partial, 0);
  const q = path.join(f.root, 'quarantine', path.basename(active).slice('chat-'.length, -'.jsonl'.length));
  assert.deepEqual(await fs.readFile(path.join(q, 'original.data')), before);
  assert.equal(await fs.readFile(path.join(q, 'tail.data'), 'utf8'), '{"partial":');
  const reason = JSON.parse(await fs.readFile(path.join(q, 'reason.json'), 'utf8'));
  assert.equal(reason.reason, 'INCOMPLETE_TRAILING_RECORD');
  assert.equal(reason.originalSha256, crypto.createHash('sha256').update(before).digest('hex'));
  const repeat = createStructuredLogger({ directory: f.root }); await repeat.close();
  const rows2 = []; for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) rows2.push(row);
  assert.equal(rows2.filter(row => row.context.count === 7).length, 1);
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
  assert.equal(logger.status().subsystems.chat.durability.recent[0].state, 'sync_uncertain');
  fail = false; await logger.flush(); assert.equal(syncs, 2);
  assert.equal(logger.status().subsystems.chat.durability.recent[0].state, 'synchronized');
  assert.equal(logger.status().subsystems.chat.durability.degraded, true);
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

test('tail recovery preserves original and tail bytes across incomplete suffix forms', { skip: process.platform !== 'linux', timeout: 20000 }, async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const { discover, timeline } = require('../src/diagnostics/log-timeline');
  const tails = [Buffer.from('{"x":'), Buffer.from('{"valid":true}'), Buffer.from([0xe2, 0x82]), Buffer.from([0xff, 0x80, 0x7b]), Buffer.alloc(400000, 65)];
  for (const tail of tails) {
    const f = await fixture(t), writer = createStructuredLogger({ directory: f.root });
    writer.chat.info('MESSAGE_RECEIVED', { count: 123 }); await writer.flush(); const active = writer.status().subsystems.chat.file; await writer.close();
    await fs.appendFile(active, tail); const original = await fs.readFile(active);
    const restart = createStructuredLogger({ directory: f.root }); await restart.close();
    const folder = path.join(f.root, 'quarantine', path.basename(active).slice(5, -6));
    assert.deepEqual(await fs.readFile(active), original); assert.deepEqual(await fs.readFile(path.join(folder, 'original.data')), original);
    assert.deepEqual(await fs.readFile(path.join(folder, 'tail.data')), tail);
    const reason = JSON.parse(await fs.readFile(path.join(folder, 'reason.json'), 'utf8'));
    assert.equal(reason.tailSha256, crypto.createHash('sha256').update(tail).digest('hex'));
    const rows = []; for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) rows.push(row);
    assert.equal(rows.filter(row => row.context.count === 123).length, 1);
  }
});

test('SIGKILL at partial recovery journal transitions resumes or verifies safely on restart', { skip: process.platform !== 'linux', timeout: 30000 }, async t => {
  const { spawnSync } = require('node:child_process');
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const { discover, timeline } = require('../src/diagnostics/log-timeline');
  const loggerFile = path.resolve('src/diagnostics/structured-logger');
  for (const state of ['claimed', 'source_preserved', 'tail_isolated', 'representation_created', 'metadata_published', 'verified', 'completed']) {
    const f = await fixture(t), writer = createStructuredLogger({ directory: f.root });
    writer.chat.info('MESSAGE_RECEIVED', { count: 88 }); await writer.flush(); const active = writer.status().subsystems.chat.file; await writer.close();
    await fs.appendFile(active, '{"unfinished":'); const original = await fs.readFile(active);
    const script = `const {createStructuredLogger}=require(${JSON.stringify(loggerFile)}); const l=createStructuredLogger({directory:process.argv[1],faultHook:p=>{if(p==='recovery_'+process.argv[2])process.kill(process.pid,'SIGKILL')}});l.close().then(()=>process.exit(4),()=>process.exit(5));`;
    const child = spawnSync(process.execPath, ['-e', script, f.root, state], { timeout: 10000 });
    assert.equal(child.signal, 'SIGKILL', `${state}: ${child.stderr}`);
    const q = path.join(f.root, 'quarantine', path.basename(active).slice(5, -6));
    const steps = (await fs.readFile(path.join(q, 'journal.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(steps.at(-1).state, state.toUpperCase()); assert.deepEqual(await fs.readFile(active), original);
    if (state !== 'claimed') assert.deepEqual(await fs.readFile(path.join(q, 'original.data')), original);
    const restart = createStructuredLogger({ directory: f.root }); await restart.close();
    assert.ok(restart.status().recovery.inspectionRequired > 0); assert.deepEqual(await fs.readFile(active), original);
    assert.deepEqual(await fs.readFile(path.join(q, 'original.data')), original);
    assert.equal(await fs.readFile(path.join(q, 'tail.data'), 'utf8'), '{"unfinished":');
    for (let repeat = 0; repeat < 2; repeat++) {
      const rows = []; for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) rows.push(row);
      assert.equal(rows.filter(row => row.context.count === 88).length, 1);
      const again = createStructuredLogger({ directory: f.root }); await again.close();
    }
  }
});

test('durability counters remain degraded after lost accepted events and a later successful flush', async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const f = await fixture(t), logger = createStructuredLogger({ directory: f.root, maxEvents: 1 });
  assert.equal(logger.chat.info('MESSAGE_RECEIVED', { count: 1 }), true);
  assert.equal(logger.chat.info('MESSAGE_RECEIVED', { count: 2 }), true);
  assert.equal(logger.chat.error('MESSAGE_FAILED', { count: 3 }), true);
  await assert.rejects(logger.flush(), { code: 'LOG_FLUSH_FAILED' });
  await logger.flush(); const d = logger.status().subsystems.chat.durability;
  assert.equal(d.accepted, 3); assert.equal(d.written, 2); assert.equal(d.synchronized, 2);
  assert.equal(d.lostOrUncertain, 1); assert.equal(d.degraded, true); assert.equal(d.volatile, 0);
  assert.deepEqual(d.recent.map(item => item.state), ['synchronized', 'dropped', 'synchronized']);
  await logger.close();
});

test('invalid complete managed records are preserved and timeline fails rather than hiding the gap', { skip: process.platform !== 'linux' }, async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const { discover } = require('../src/diagnostics/log-timeline');
  for (const kind of ['malformed', 'sequence', 'timestamp', 'identity', 'schema']) {
    const f = await fixture(t), writer = createStructuredLogger({ directory: f.root });
    writer.chat.info('MESSAGE_RECEIVED', { count: 1 }); writer.chat.info('MESSAGE_RECEIVED', { count: 2 });
    await writer.flush(); const active = writer.status().subsystems.chat.file; await writer.close();
    const lines = (await fs.readFile(active, 'utf8')).trimEnd().split('\n'), first = JSON.parse(lines[0]), second = JSON.parse(lines[1]);
    if (kind === 'malformed') lines.splice(1, 0, '{invalid');
    if (kind === 'sequence') lines[1] = JSON.stringify({ ...second, sequence: first.sequence });
    if (kind === 'timestamp') lines[1] = JSON.stringify({ ...second, timestamp: '2000-01-01T00:00:00.000Z' });
    if (kind === 'identity') lines[1] = JSON.stringify({ ...second, segmentId: 'a'.repeat(32) });
    if (kind === 'schema') lines[1] = JSON.stringify({ ...second, level: 'INVALID' });
    const corrupt = Buffer.from(lines.join('\n') + '\n{"partial":'); await fs.writeFile(active, corrupt);
    const restart = createStructuredLogger({ directory: f.root }); await restart.close();
    assert.ok(restart.status().recovery.inspectionRequired > 0, kind);
    assert.deepEqual(await fs.readFile(active), corrupt); await assert.rejects(discover(f.root), /SEGMENT_(INVALID_RECORD|IDENTITY_MISMATCH)/);
  }
});

test('replacement of an active recovery claim is preserved and prevents recovered publication', { skip: process.platform !== 'linux', timeout: 10000 }, async t => {
  const { spawnSync } = require('node:child_process');
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const f = await fixture(t), writer = createStructuredLogger({ directory: f.root });
  writer.chat.info('MESSAGE_RECEIVED', { count: 4 }); await writer.flush(); const active = writer.status().subsystems.chat.file; await writer.close();
  await fs.appendFile(active, '{"tail":'); const original = await fs.readFile(active);
  const claim = path.join(f.root, '.owners', writer.applicationId + '.recovery'), loggerFile = path.resolve('src/diagnostics/structured-logger');
  const script = `const fs=require('node:fs');const {createStructuredLogger}=require(${JSON.stringify(loggerFile)});const l=createStructuredLogger({directory:process.argv[1],faultHook:p=>{if(p==='recovery_tail_isolated'){fs.renameSync(process.argv[2],process.argv[2]+'.saved');fs.writeFileSync(process.argv[2],'unrelated',{mode:0o600});}}});l.close().then(()=>process.exit(0),()=>process.exit(1));`;
  const child = spawnSync(process.execPath, ['-e', script, f.root, claim], { timeout: 10000 });
  assert.equal(child.status, 0, String(child.stderr));
  assert.equal(await fs.readFile(claim, 'utf8'), 'unrelated'); assert.deepEqual(await fs.readFile(active), original);
  const archiveDir = path.join(f.root, 'archive', 'minecraft', 'chat');
  assert.equal((await fs.readdir(archiveDir)).filter(n => n.includes('-recovered-')).length, 0);
});

test('invalid and missing sealed metadata remain untouched and require inspection', { skip: process.platform !== 'linux' }, async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  for (const kind of ['missing', 'empty', 'invalid-json', 'future-version', 'missing-fields', 'segment-id', 'application-id', 'sequence-range', 'event-count', 'byte-count', 'sha256', 'timestamp']) {
    const f = await fixture(t);
    const writer = createStructuredLogger({ directory: f.root, maxFileEvents: 1, faultHook: p => { if (p === 'before_archive_publication') throw Error('stop'); } });
    writer.chat.info('MESSAGE_RECEIVED', { count: 1 }); await writer.flush(); writer.chat.info('MESSAGE_RECEIVED', { count: 2 }); await writer.flush(); await writer.close();
    const dir = path.join(f.root, 'archive', 'minecraft', 'chat');
    const raw = path.join(dir, (await fs.readdir(dir)).find(n => /^chat-v1-.*\.jsonl$/u.test(n))), sidecar = raw + '.meta.json';
    const bytes = await fs.readFile(raw), valid = JSON.parse(await fs.readFile(sidecar, 'utf8'));
    const broken = { ...valid };
    if (kind === 'future-version') broken.formatVersion = 999;
    if (kind === 'missing-fields') delete broken.sha256;
    if (kind === 'segment-id') broken.segmentId = 'a'.repeat(32);
    if (kind === 'application-id') broken.applicationId = 'a'.repeat(32);
    if (kind === 'sequence-range') broken.firstSequence = broken.lastSequence + 1;
    if (kind === 'event-count') broken.eventCount++;
    if (kind === 'byte-count') broken.uncompressedBytes++;
    if (kind === 'sha256') broken.sha256 = '0'.repeat(64);
    if (kind === 'timestamp') broken.createdAt = '2000-01-01T00:00:00.000Z';
    if (kind === 'missing') await fs.unlink(sidecar);
    else await fs.writeFile(sidecar, kind === 'invalid-json' ? '{' : kind === 'empty' ? '' : JSON.stringify(broken));
    const before = kind === 'missing' ? null : await fs.readFile(sidecar);
    const restart = createStructuredLogger({ directory: f.root }); await restart.close();
    assert.equal(restart.status().recovery.state, 'inspection_required', kind); assert.deepEqual(await fs.readFile(raw), bytes);
    if (before) assert.deepEqual(await fs.readFile(sidecar), before); else await assert.rejects(fs.stat(sidecar), { code: 'ENOENT' });
  }
});

test('offline inventory counts preserved recovery bytes and does not claim live durability knowledge', { skip: process.platform !== 'linux' }, async t => {
  const { spawnSync } = require('node:child_process'); const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const f = await fixture(t), writer = createStructuredLogger({ directory: f.root });
  writer.chat.info('MESSAGE_RECEIVED', { count: 5 }); await writer.flush(); const active = writer.status().subsystems.chat.file; await writer.close();
  await fs.appendFile(active, '{"tail":'); const original = await fs.readFile(active);
  const restart = createStructuredLogger({ directory: f.root }); await restart.close();
  const child = spawnSync(process.execPath, [path.resolve('tools/logs-status.js'), '--root', f.root], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr); const result = JSON.parse(child.stdout).recovery;
  assert.equal(result.recoveredSegments, 1); assert.equal(result.quarantinedTails, 1); assert.equal(result.incompleteTails, 1);
  assert.equal(result.preservedOriginalBytes, original.length); assert.ok(result.quarantineBytes > original.length);
  assert.equal(result.duplicateRepresentations, 1); assert.equal(result.unresolvedDurabilityFailures, null);
});

test('SIGKILL after queue acceptance does not imply durability; SIGTERM close drains and syncs', { skip: process.platform !== 'linux', timeout: 15000 }, async t => {
  const { spawn, spawnSync } = require('node:child_process'); const { once } = require('node:events');
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const { discover, timeline } = require('../src/diagnostics/log-timeline');
  const loggerFile = path.resolve('src/diagnostics/structured-logger'), killed = await fixture(t);
  const killScript = `const fs=require('node:fs');const {createStructuredLogger}=require(${JSON.stringify(loggerFile)});const l=createStructuredLogger({directory:process.argv[1]});l.chat.info('MESSAGE_RECEIVED',{count:91});fs.writeSync(1,JSON.stringify(l.status().subsystems.chat.durability)+'\\n');process.kill(process.pid,'SIGKILL');`;
  const killedChild = spawnSync(process.execPath, ['-e', killScript, killed.root], { encoding: 'utf8', timeout: 5000 });
  assert.equal(killedChild.signal, 'SIGKILL'); const beforeKill = JSON.parse(killedChild.stdout);
  assert.equal(beforeKill.accepted, 1); assert.equal(beforeKill.volatile, 1); assert.equal(beforeKill.synchronized, 0);
  assert.equal(beforeKill.recent[0].state, 'accepted_volatile');
  const afterKill = createStructuredLogger({ directory: killed.root }); await afterKill.close();
  const killedRows = []; for await (const row of timeline(await discover(killed.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) killedRows.push(row);
  assert.equal(killedRows.filter(row => row.context.count === 91).length, 0);
  const term = await fixture(t);
  const termScript = `const fs=require('node:fs');const {createStructuredLogger}=require(${JSON.stringify(loggerFile)});const l=createStructuredLogger({directory:process.argv[1]});process.on('SIGTERM',()=>l.close().then(()=>process.exit(0),()=>process.exit(2)));l.chat.info('MESSAGE_RECEIVED',{count:92});fs.writeSync(1,'READY\\n');setInterval(()=>{},1000);`;
  const child = spawn(process.execPath, ['-e', termScript, term.root], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  await once(child.stdout, 'data'); child.kill('SIGTERM'); const [code, signal] = await once(child, 'exit');
  assert.equal(code, 0); assert.equal(signal, null);
  const afterTerm = createStructuredLogger({ directory: term.root }); await afterTerm.close();
  const termRows = []; for await (const row of timeline(await discover(term.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) termRows.push(row);
  assert.equal(termRows.filter(row => row.context.count === 92).length, 1);
});

test('tampered quarantined tail prevents authoritative recovered timeline selection', { skip: process.platform !== 'linux' }, async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger'); const { discover } = require('../src/diagnostics/log-timeline');
  const f = await fixture(t), writer = createStructuredLogger({ directory: f.root });
  writer.chat.info('MESSAGE_RECEIVED', { count: 6 }); await writer.flush(); const active = writer.status().subsystems.chat.file; await writer.close();
  await fs.appendFile(active, '{"partial":'); const original = await fs.readFile(active);
  const restart = createStructuredLogger({ directory: f.root }); await restart.close();
  const tail = path.join(f.root, 'quarantine', path.basename(active).slice(5, -6), 'tail.data');
  await fs.writeFile(tail, 'tampered'); await assert.rejects(discover(f.root), /RECOVERY_QUARANTINE_CHANGED/);
  assert.deepEqual(await fs.readFile(active), original);
});

test('independent recovery process never steals live, reused-PID, foreign or malformed claims', { skip: process.platform !== 'linux', timeout: 15000 }, async t => {
  const { spawnSync } = require('node:child_process'); const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const { linuxIdentity } = require('../src/diagnostics/log-ownership'); const identity = await linuxIdentity(process.pid);
  const loggerFile = path.resolve('src/diagnostics/structured-logger'), statusFile = path.resolve('tools/logs-status.js');
  for (const kind of ['live', 'reused-pid', 'foreign', 'malformed']) {
    const f = await fixture(t), writer = createStructuredLogger({ directory: f.root });
    writer.chat.info('MESSAGE_RECEIVED', { count: 14 }); await writer.flush(); const active = writer.status().subsystems.chat.file; await writer.close();
    await fs.appendFile(active, '{"tail":'); const original = await fs.readFile(active);
    const claim = path.join(f.root, '.owners', writer.applicationId + '.recovery');
    const contents = kind === 'malformed' ? '{' : JSON.stringify({ version: 2, applicationId: writer.applicationId, segmentId: 'a'.repeat(32), token: 'b'.repeat(32), hostname: kind === 'foreign' ? 'different-host-for-test' : os.hostname(), pid: process.pid, boot: identity.boot, startTicks: kind === 'reused-pid' ? '0' : identity.startTicks });
    await fs.writeFile(claim, contents, { mode: 0o600 });
    const script = `const {createStructuredLogger}=require(${JSON.stringify(loggerFile)});const l=createStructuredLogger({directory:process.argv[1]});l.close().then(()=>console.log(JSON.stringify(l.status().recovery)),()=>process.exit(2));`;
    const child = spawnSync(process.execPath, ['-e', script, f.root], { encoding: 'utf8', timeout: 5000 });
    assert.equal(child.status, 0, child.stderr); assert.ok(JSON.parse(child.stdout).inspectionRequired > 0, kind);
    assert.equal(await fs.readFile(claim, 'utf8'), contents); assert.deepEqual(await fs.readFile(active), original);
    const report = spawnSync(process.execPath, [statusFile, '--root', f.root], { encoding: 'utf8' }); assert.equal(report.status, 0, report.stderr);
    const counts = JSON.parse(report.stdout).recovery, field = { live: 'activeClaims', 'reused-pid': 'staleClaims', foreign: 'foreignClaims', malformed: 'ambiguousClaims' }[kind];
    assert.equal(counts[field], 1, kind);
  }
});

test('concurrent recovery processes publish one recovered representation and one timeline event', { skip: process.platform !== 'linux', timeout: 15000 }, async t => {
  const { spawn } = require('node:child_process'); const { once } = require('node:events');
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger'); const { discover, timeline } = require('../src/diagnostics/log-timeline');
  const f = await fixture(t), writer = createStructuredLogger({ directory: f.root });
  writer.chat.info('MESSAGE_RECEIVED', { count: 35 }); await writer.flush(); const active = writer.status().subsystems.chat.file; await writer.close();
  await fs.appendFile(active, '{"incomplete":'); const original = await fs.readFile(active);
  const loggerFile = path.resolve('src/diagnostics/structured-logger');
  const script = `const {createStructuredLogger}=require(${JSON.stringify(loggerFile)});const l=createStructuredLogger({directory:process.argv[1],faultHook:p=>{if(p==='recovery_claimed')Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,350)}});l.close().then(()=>process.exit(0),()=>process.exit(1));`;
  const children = [0, 1].map(() => spawn(process.execPath, ['-e', script, f.root], { stdio: 'ignore' }));
  const exits = await Promise.all(children.map(child => once(child, 'exit'))); assert.ok(exits.every(([code]) => code === 0));
  assert.deepEqual(await fs.readFile(active), original);
  const folder = path.join(f.root, 'archive', 'minecraft', 'chat');
  assert.equal((await fs.readdir(folder)).filter(name => /-recovered-.*\.jsonl$/u.test(name)).length, 1);
  const rows = []; for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) rows.push(row);
  assert.equal(rows.filter(row => row.context.count === 35).length, 1);
});

test('owner record replacement during recovery prevents publication without removing replacement', { skip: process.platform !== 'linux', timeout: 10000 }, async t => {
  const { spawnSync } = require('node:child_process'); const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const f = await fixture(t), writer = createStructuredLogger({ directory: f.root });
  writer.chat.info('MESSAGE_RECEIVED', { count: 36 }); await writer.flush(); const active = writer.status().subsystems.chat.file; await writer.close();
  await fs.appendFile(active, '{"tail":'); const original = await fs.readFile(active);
  const owner = path.join(f.root, '.owners', writer.applicationId + '.owner'), loggerFile = path.resolve('src/diagnostics/structured-logger');
  const script = `const fs=require('node:fs');const {createStructuredLogger}=require(${JSON.stringify(loggerFile)});const l=createStructuredLogger({directory:process.argv[1],faultHook:p=>{if(p==='recovery_tail_isolated'){fs.renameSync(process.argv[2],process.argv[2]+'.saved');fs.writeFileSync(process.argv[2],'replacement',{mode:0o600});}}});l.close().then(()=>process.exit(0),()=>process.exit(1));`;
  const child = spawnSync(process.execPath, ['-e', script, f.root, owner], { timeout: 10000 }); assert.equal(child.status, 0, String(child.stderr));
  assert.equal(await fs.readFile(owner, 'utf8'), 'replacement'); assert.deepEqual(await fs.readFile(active), original);
  assert.equal((await fs.readdir(path.join(f.root, 'archive', 'minecraft', 'chat'))).filter(n => n.includes('-recovered-')).length, 0);
});

test('atomic metadata publication survives process kills at every publication boundary without overwrite', { skip: process.platform !== 'linux', timeout: 15000 }, async t => {
  const { spawnSync } = require('node:child_process');
  const { publishJson, readPublishedFile } = require('../src/diagnostics/atomic-publication');
  const modulePath = path.resolve('src/diagnostics/atomic-publication');
  for (const point of ['stage_created', 'stage_written', 'stage_synced', 'linked', 'directory_synced', 'verified']) {
    const f = await fixture(t), final = path.join(f.root, 'result.meta.json');
    const script = `const {publishJson}=require(${JSON.stringify(modulePath)});publishJson(process.argv[1],{version:1,algorithmVersion:'test-v1',id:7},{point:'atomic',faultHook:p=>{if(p==='atomic_'+process.argv[2])process.kill(process.pid,'SIGKILL')}}).then(()=>process.exit(3),()=>process.exit(4));`;
    const child = spawnSync(process.execPath, ['-e', script, final, point], { timeout: 5000 });
    assert.equal(child.signal, 'SIGKILL', point);
    const exists = await fs.stat(final).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
    assert.equal(exists, ['linked', 'directory_synced', 'verified'].includes(point), point);
    if (exists) assert.deepEqual(JSON.parse(await readPublishedFile(final)), { version: 1, algorithmVersion: 'test-v1', id: 7 });
    await publishJson(final, { version: 1, algorithmVersion: 'test-v1', id: 7 });
    const before = await readPublishedFile(final);
    await assert.rejects(publishJson(final, { version: 2, algorithmVersion: 'future', id: 8 }), /PUBLICATION_CONFLICT/);
    assert.deepEqual(await readPublishedFile(final), before);
  }
});

test('atomic metadata reader rejects unexpected hard links and symlink destinations', async t => {
  const { publishJson, readPublishedFile } = require('../src/diagnostics/atomic-publication');
  const f = await fixture(t), other = await f.file('other.json', '{"version":1}'), linked = path.join(f.root, 'linked.json');
  await fs.link(other, linked); await assert.rejects(readPublishedFile(linked), /UNSAFE_PUBLISHED_FILE/);
  const symlink = path.join(f.root, 'symlink.json'); await fs.symlink(other, symlink);
  await assert.rejects(publishJson(symlink, { version: 1 })); assert.equal(await fs.readFile(other, 'utf8'), '{"version":1}');
});

test('missing sealed metadata is reconstructed from verified records without inventing seal time', { skip: process.platform !== 'linux' }, async t => {
  const { createOwner, closeOwner } = require('../src/diagnostics/log-ownership');
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const { readEffectiveMetadata } = require('../src/diagnostics/segment-archiver');
  const { discover, timeline } = require('../src/diagnostics/log-timeline');
  const { spawnSync } = require('node:child_process'); const f = await fixture(t), owners = path.join(f.root, '.owners');
  await fs.mkdir(owners, { mode: 0o700 }); const owner = await createOwner(owners, f.meta.applicationId); await closeOwner(owner); await owner.handle.close();
  const folder = path.join(f.root, 'archive', 'minecraft', 'chat'); await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  const raw = path.join(folder, `chat-v1-1800000000000-${f.meta.segmentId}.jsonl`); await fs.writeFile(raw, f.data, { mode: 0o600 });
  const restart = createStructuredLogger({ directory: f.root }); await restart.close();
  assert.equal(restart.status().recovery.reconstructed, 1); assert.deepEqual(await fs.readFile(raw), f.data);
  await assert.rejects(fs.stat(raw + '.meta.json'), { code: 'ENOENT' });
  const reconstructed = await readEffectiveMetadata(raw + '.meta.json');
  assert.equal(reconstructed.state, 'RECOVERED'); assert.equal(reconstructed.sealedAt, null);
  assert.equal(reconstructed.reconstruction.originalSealTime, 'unknown'); assert.equal(reconstructed.sha256, f.meta.sha256);
  assert.equal(reconstructed.reconstruction.lastTimestamp, f.rows.at(-1).timestamp);
  for (let n = 0; n < 2; n++) {
    const rows = []; for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) rows.push(row);
    assert.deepEqual(rows.map(row => row.sequence), [1, 2]);
    const repeat = createStructuredLogger({ directory: f.root }); await repeat.close();
  }
  const status = spawnSync(process.execPath, [path.resolve('tools/logs-status.js'), '--root', f.root], { encoding: 'utf8' });
  assert.equal(status.status, 0, status.stderr); assert.equal(JSON.parse(status.stdout).recovery.reconstructedMetadata, 1);
});

test('missing sealed metadata with insufficient record identity is left unresolved', { skip: process.platform !== 'linux' }, async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger'); const f = await fixture(t);
  const folder = path.join(f.root, 'archive', 'minecraft', 'chat'); await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  const raw = path.join(folder, `chat-v1-1800000000000-${f.meta.segmentId}.jsonl`);
  const damaged = Buffer.from('{"timestamp":"2026-12-07T00:00:00.000Z"}\n'); await fs.writeFile(raw, damaged, { mode: 0o600 });
  const restart = createStructuredLogger({ directory: f.root }); await restart.close();
  assert.ok(restart.status().recovery.inspectionRequired > 0); assert.deepEqual(await fs.readFile(raw), damaged);
  await assert.rejects(fs.stat(raw + '.meta.json.reconstructed.json'), { code: 'ENOENT' });
});

test('invalid sealed sidecar is copied with checksum and reason without changing original bytes', { skip: process.platform !== 'linux' }, async t => {
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const { createOwner, closeOwner } = require('../src/diagnostics/log-ownership'); const f = await fixture(t), owners = path.join(f.root, '.owners');
  await fs.mkdir(owners, { mode: 0o700 }); const owner = await createOwner(owners, f.meta.applicationId); await closeOwner(owner); await owner.handle.close();
  const folder = path.join(f.root, 'archive', 'minecraft', 'chat'); await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  const raw = path.join(folder, `chat-v1-1800000000000-${f.meta.segmentId}.jsonl`), sidecar = raw + '.meta.json';
  await fs.writeFile(raw, f.data, { mode: 0o600 }); const bad = Buffer.from('{"formatVersion":999,"unknown":"preserve"}'); await fs.writeFile(sidecar, bad, { mode: 0o600 });
  const restart = createStructuredLogger({ directory: f.root }); await restart.close();
  assert.deepEqual(await fs.readFile(sidecar), bad); assert.deepEqual(await fs.readFile(raw), f.data);
  const q = path.join(f.root, 'quarantine', 'metadata'), hash = crypto.createHash('sha256').update(bad).digest('hex');
  const stem = f.meta.segmentId + '-' + hash, report = JSON.parse(await fs.readFile(path.join(q, stem + '.reason.json'), 'utf8'));
  assert.deepEqual(await fs.readFile(path.join(q, stem + '.data')), bad); assert.equal(report.originalSha256, hash);
  assert.equal(report.reason, 'INVALID_OR_UNSUPPORTED_METADATA'); assert.equal(report.reconstructionSucceeded, false);
  const repeat = createStructuredLogger({ directory: f.root }); await repeat.close();
  assert.equal((await fs.readdir(q)).filter(name => name.endsWith('.reason.json')).length, 1);
});

test('production tail recovery resumes after SIGKILL at atomic metadata publication boundaries', { skip: process.platform !== 'linux', timeout: 30000 }, async t => {
  const { spawnSync } = require('node:child_process');
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger'); const { discover, timeline } = require('../src/diagnostics/log-timeline');
  const modulePath = path.resolve('src/diagnostics/structured-logger');
  for (const kind of ['reason', 'metadata', 'descriptor']) for (const boundary of ['stage_created', 'stage_written', 'stage_synced', 'linked', 'directory_synced', 'verified']) {
    const f = await fixture(t), writer = createStructuredLogger({ directory: f.root });
    writer.chat.info('MESSAGE_RECEIVED', { count: 57 }); await writer.flush(); const source = writer.status().subsystems.chat.file; await writer.close();
    await fs.appendFile(source, '{"unfinished":'); const original = await fs.readFile(source);
    const point = `recovery_${kind}_${boundary}`;
    const script = `const {createStructuredLogger}=require(${JSON.stringify(modulePath)});const l=createStructuredLogger({directory:process.argv[1],faultHook:p=>{if(p===process.argv[2])process.kill(process.pid,'SIGKILL')}});l.close().then(()=>process.exit(4),()=>process.exit(5));`;
    const child = spawnSync(process.execPath, ['-e', script, f.root, point], { timeout: 8000 }); assert.equal(child.signal, 'SIGKILL', point);
    const restart = createStructuredLogger({ directory: f.root }); await restart.close(); assert.deepEqual(await fs.readFile(source), original);
    const q = path.join(f.root, 'quarantine', path.basename(source).slice(5, -6));
    assert.deepEqual(await fs.readFile(path.join(q, 'original.data')), original); assert.equal(await fs.readFile(path.join(q, 'tail.data'), 'utf8'), '{"unfinished":');
    for (let pass = 0; pass < 2; pass++) {
      const rows = []; for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) rows.push(row);
      assert.deepEqual(rows.filter(row => row.event === 'MESSAGE_RECEIVED').map(row => row.context.count), [57], point);
    }
  }
});

test('interrupted sealed metadata reconstruction retains source and either verifies publication or requires inspection', { skip: process.platform !== 'linux', timeout: 20000 }, async t => {
  const { spawnSync } = require('node:child_process'); const { createOwner, closeOwner } = require('../src/diagnostics/log-ownership');
  const { createStructuredLogger } = require('../src/diagnostics/structured-logger'); const { discover, timeline } = require('../src/diagnostics/log-timeline');
  const modulePath = path.resolve('src/diagnostics/structured-logger');
  for (const point of ['reconstruct_claimed', 'reconstruct_validated', 'reconstruct_metadata_stage_synced', 'reconstruct_metadata_linked', 'reconstruct_metadata_directory_synced']) {
    const f = await fixture(t), owners = path.join(f.root, '.owners'); await fs.mkdir(owners, { mode: 0o700 });
    const owner = await createOwner(owners, f.meta.applicationId); await closeOwner(owner); await owner.handle.close();
    const folder = path.join(f.root, 'archive', 'minecraft', 'chat'); await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    const raw = path.join(folder, `chat-v1-1800000000000-${f.meta.segmentId}.jsonl`); await fs.writeFile(raw, f.data, { mode: 0o600 });
    const script = `const {createStructuredLogger}=require(${JSON.stringify(modulePath)});const l=createStructuredLogger({directory:process.argv[1],faultHook:p=>{if(p===process.argv[2])process.kill(process.pid,'SIGKILL')}});l.close().then(()=>process.exit(4),()=>process.exit(5));`;
    const child = spawnSync(process.execPath, ['-e', script, f.root, point], { timeout: 8000 }); assert.equal(child.signal, 'SIGKILL', point);
    const restart = createStructuredLogger({ directory: f.root }); await restart.close(); assert.ok(restart.status().recovery.inspectionRequired > 0); assert.deepEqual(await fs.readFile(raw), f.data);
    if (['reconstruct_metadata_linked', 'reconstruct_metadata_directory_synced'].includes(point)) {
      const rows = []; for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) rows.push(row);
      assert.deepEqual(rows.map(row => row.sequence), [1, 2]);
    } else await assert.rejects(discover(f.root));
  }
});

test('recovery archival retains the verified raw source and timeline selects the archive once', { skip: process.platform !== 'linux' }, async t => {
  const { createOwner, closeOwner } = require('../src/diagnostics/log-ownership'); const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const { discover, timeline } = require('../src/diagnostics/log-timeline'); const f = await fixture(t), owners = path.join(f.root, '.owners');
  await fs.mkdir(owners, { mode: 0o700 }); const owner = await createOwner(owners, f.meta.applicationId); await closeOwner(owner); await owner.handle.close();
  const folder = path.join(f.root, 'archive', 'minecraft', 'chat'); await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  const raw = path.join(folder, `chat-v1-1800000000000-${f.meta.segmentId}.jsonl`); await fs.writeFile(raw, f.data, { mode: 0o600 });
  await fs.writeFile(raw + '.meta.json', JSON.stringify(f.meta) + '\n', { mode: 0o600 });
  const restart = createStructuredLogger({ directory: f.root }); await restart.close();
  assert.deepEqual(await fs.readFile(raw), f.data); assert.deepEqual(zlib.gunzipSync(await fs.readFile(raw + '.gz')), f.data);
  const rows = []; for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) rows.push(row);
  assert.deepEqual(rows.map(row => row.sequence), [1, 2]);
});

test('SIGKILL during resumed recovery preserves source and never publishes duplicate events', { skip: process.platform !== 'linux', timeout: 20000 }, async t => {
  const { spawnSync } = require('node:child_process'); const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const { discover, timeline } = require('../src/diagnostics/log-timeline'); const modulePath = path.resolve('src/diagnostics/structured-logger');
  for (const point of ['resume_claimed', 'resume_resume_source_verified', 'resume_resume_tail_verified', 'resume_resume_representation_verified', 'resume_resume_metadata_verified', 'resume_completed']) {
    const f = await fixture(t), writer = createStructuredLogger({ directory: f.root });
    writer.chat.info('MESSAGE_RECEIVED', { count: 67 }); await writer.flush(); const source = writer.status().subsystems.chat.file; await writer.close();
    await fs.appendFile(source, '{"tail":'); const original = await fs.readFile(source);
    const script = `const {createStructuredLogger}=require(${JSON.stringify(modulePath)});const l=createStructuredLogger({directory:process.argv[1],faultHook:p=>{if(p===process.argv[2])process.kill(process.pid,'SIGKILL')}});l.close().then(()=>process.exit(4),()=>process.exit(5));`;
    const first = spawnSync(process.execPath, ['-e', script, f.root, 'recovery_claimed'], { timeout: 8000 }); assert.equal(first.signal, 'SIGKILL');
    const resumed = spawnSync(process.execPath, ['-e', script, f.root, point], { timeout: 8000 }); assert.equal(resumed.signal, 'SIGKILL', point);
    const again = createStructuredLogger({ directory: f.root }); await again.close(); assert.ok(again.status().recovery.inspectionRequired > 0); assert.deepEqual(await fs.readFile(source), original);
    try {
      const rows = []; for await (const row of timeline(await discover(f.root), {}, { matched: 0, partial: 0, malformed: 0, archives: 0 })) rows.push(row);
      assert.equal(rows.filter(row => row.context.count === 67).length, 1, point);
    } catch (error) { assert.match(error.message, /ENOENT|Unverified|recovered|RECOVERY|SEGMENT/u, point); }
  }
});

test('replacement of retained takeover claim stops resumed recovery without deleting replacement', { skip: process.platform !== 'linux', timeout: 10000 }, async t => {
  const { spawnSync } = require('node:child_process'); const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
  const f = await fixture(t), writer = createStructuredLogger({ directory: f.root });
  writer.chat.info('MESSAGE_RECEIVED', { count: 79 }); await writer.flush(); const source = writer.status().subsystems.chat.file; await writer.close();
  await fs.appendFile(source, '{"tail":'); const original = await fs.readFile(source);
  const modulePath = path.resolve('src/diagnostics/structured-logger'), takeover = path.join(f.root, '.owners', writer.applicationId + '.recovery.resume');
  const kill = `const {createStructuredLogger}=require(${JSON.stringify(modulePath)});const l=createStructuredLogger({directory:process.argv[1],faultHook:p=>{if(p==='recovery_claimed')process.kill(process.pid,'SIGKILL')}});l.close();`;
  assert.equal(spawnSync(process.execPath, ['-e', kill, f.root], { timeout: 8000 }).signal, 'SIGKILL');
  const replace = `const fs=require('node:fs');const {createStructuredLogger}=require(${JSON.stringify(modulePath)});const l=createStructuredLogger({directory:process.argv[1],faultHook:p=>{if(p==='resume_resume_source_verified'){fs.renameSync(process.argv[2],process.argv[2]+'.saved');fs.writeFileSync(process.argv[2],'do not remove',{mode:0o600})}}});l.close().then(()=>process.exit(0),()=>process.exit(1));`;
  const resumed = spawnSync(process.execPath, ['-e', replace, f.root, takeover], { timeout: 8000 }); assert.equal(resumed.status, 0, String(resumed.stderr));
  assert.equal(await fs.readFile(takeover, 'utf8'), 'do not remove'); assert.deepEqual(await fs.readFile(source), original);
  const folder = path.join(f.root, 'archive', 'minecraft', 'chat');
  assert.equal((await fs.readdir(folder)).filter(name => name.endsWith('.recovery.json')).length, 0);
});

test('reconstructed metadata rejects an incorrect final timestamp even with a matching segment hash', async t => {
  const f = await fixture(t), raw = await f.file('sealed.jsonl', f.data);
  const metadata = { ...f.meta, state: 'RECOVERED', sealedAt: null, reconstruction: { version: 1, algorithmVersion: 'sealed-jsonl-v1', originalSealTime: 'unknown', lastTimestamp: '2026-12-08T00:00:00.000Z' } };
  await assert.rejects(verifySegment(raw, metadata), /SEGMENT_INTEGRITY_MISMATCH/);
  assert.deepEqual(await fs.readFile(raw), f.data);
});
