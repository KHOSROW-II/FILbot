'use strict';

// Read-only incident timeline for current structured logs and the legacy
// session/movement formats. Each input must be ordered by timestamp; refusing
// disorder is safer than producing a silently incorrect incident timeline.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const zlib = require('node:zlib');
const { StringDecoder } = require('node:string_decoder');
const { once } = require('node:events');
const { finished } = require('node:stream/promises');
const os = require('node:os');

const LEVELS = Object.freeze({ TRACE: 0, DEBUG: 1, INFO: 2, WARN: 3, ERROR: 4, FATAL: 5 });
const ALIASES = Object.freeze({ system: 'application.system', errors: 'application.errors', performance: 'application.performance',
  connection: 'minecraft.connection', chat: 'minecraft.chat', gameplay: 'gameplay.actions', movement: 'gameplay.movement',
  pathfinding: 'gameplay.pathfinding', ai: 'ai.requests', memory: 'storage.memory', database: 'storage.database',
  mirror: 'storage.json-mirror', recovery: 'storage.recovery', dashboard: 'administration.dashboard', security: 'security' });
const DIRECTORIES = new Set(['application', 'minecraft', 'ai', 'gameplay', 'storage', 'administration', 'security', 'archive', 'structured']);
const MAX_FILES = 16384;
const MAX_OPEN_FILES = 32;
const MAX_LINE = 256 * 1024;
const MAX_DEPTH = 8;
const ID = /^[a-f0-9]{32}$/u;
const ISO = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d)(?:\.(\d{1,3}))?)?(Z|[+-]\d\d:\d\d)?$/u;

function parseInstant(value, timezone) {
  if (typeof value !== 'string') throw Error('Timestamp must be an ISO 8601 value');
  const m = ISO.exec(value);
  if (!m) throw Error('Invalid timestamp: use ISO 8601 with an offset');
  const [, y, mo, d, h, mi, sec = '00', fraction = '0', zone] = m;
  const fields = [y, mo, d, h, mi, sec].map(Number), ms = Number(fraction.padEnd(3, '0'));
  const utc = Date.UTC(fields[0], fields[1] - 1, fields[2], fields[3], fields[4], fields[5], ms);
  const check = new Date(utc);
  if (fields[0] < 100 || check.getUTCFullYear() !== fields[0] || check.getUTCMonth() + 1 !== fields[1] || check.getUTCDate() !== fields[2] ||
      check.getUTCHours() !== fields[3] || check.getUTCMinutes() !== fields[4] || check.getUTCSeconds() !== fields[5]) throw Error('Invalid calendar timestamp');
  if (zone) {
    if (zone === 'Z') return utc;
    const zh = Number(zone.slice(1, 3)), zm = Number(zone.slice(4, 6));
    if (zh > 14 || zm > 59 || (zh === 14 && zm !== 0)) throw Error('Invalid timezone offset');
    return utc - (zone[0] === '+' ? 1 : -1) * (zh * 60 + zm) * 60000;
  }
  if (!timezone) throw Error('Local timestamps require --timezone');
  let fmt;
  try { fmt = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }); }
  catch (_) { throw Error('Invalid IANA timezone'); }
  const matches = [];
  // Offsets are considered at minute precision, covering contemporary civil
  // timezones. Ambiguous or nonexistent wall times are explicitly rejected.
  for (let offset = -14 * 60; offset <= 14 * 60; offset++) {
    const instant = utc - offset * 60000;
    const parts = Object.fromEntries(fmt.formatToParts(new Date(instant)).map(p => [p.type, p.value]));
    if (Number(parts.year) === fields[0] && Number(parts.month) === fields[1] && Number(parts.day) === fields[2] &&
        Number(parts.hour) === fields[3] && Number(parts.minute) === fields[4] && Number(parts.second) === fields[5]) matches.push(instant);
  }
  if (matches.length !== 1) throw Error(matches.length ? 'Ambiguous local time: provide an explicit offset' : 'Nonexistent local time or unsupported historical offset');
  return matches[0];
}

// Never intentionally traverse a symlink in a supplied root. This is a
// best-effort path check; Node does not expose openat-style directory handles.
async function safeDirectoryPath(dir) {
  const absolute = path.resolve(dir), root = path.parse(absolute).root;
  let current = root;
  for (const part of absolute.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    let st;
    try { st = await fsp.lstat(current); }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    if (st.isSymbolicLink() || !st.isDirectory()) throw Error('Unsafe log directory');
  }
  return true;
}

async function discover(root, includeLegacy = false, maxFiles = MAX_FILES, { selectRepresentations = true } = {}) {
  if (!Number.isInteger(maxFiles) || maxFiles < 1 || maxFiles > 100000) throw Error('Invalid maximum log file count');
  const result = [];
  if (!await safeDirectoryPath(root)) return result;
  async function walk(dir, depth) {
    if (depth > MAX_DEPTH) throw Error('Log directory nesting limit exceeded');
    if (!await safeDirectoryPath(dir)) return;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (e) { if (e.code === 'ENOENT' && depth === 0) return; throw e; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (depth === 0 && entry.isDirectory() && !DIRECTORIES.has(entry.name)) continue;
      const filename = path.join(dir, entry.name);
      if (entry.isDirectory()) { await walk(filename, depth + 1); continue; }
      if (!entry.isFile() || !/\.jsonl(?:\.gz)?$/u.test(entry.name)) continue;
      if (depth === 0 && (!includeLegacy || !/^(?:session|movement)-.+\.jsonl$/u.test(entry.name))) continue;
      if (result.length >= maxFiles) throw Error(`Too many log files (limit ${maxFiles}); raise FILBOT_LOG_MAX_ARCHIVE_FILES or narrow the log root`);
      result.push(filename);
    }
  }
  await walk(path.resolve(root), 0);
  if (!selectRepresentations) return result;
  // Multiple physical representations of one managed segment are possible
  // during publication or after a crash. Verify identities and hashes before
  // selecting exactly one; if neither is provably safe, fail visibly.
  const groups = new Map();
  const pattern = /^([a-zA-Z]+)-(?:recovered-[a-f0-9]{32}|[a-f0-9]{32}|(?:v1-)?\d{13})-([a-f0-9]{32})\.jsonl(?:\.gz)?$/u;
  for (const file of result) {
    const match = pattern.exec(path.basename(file)); if (!match) continue;
    const key = match[1] + ':' + match[2];
    if (!groups.has(key)) groups.set(key, []); groups.get(key).push(file);
  }
  const skip = new Set(), linked = new Set();
  for (const [key, files] of groups) {
    if (files.length < 2) continue;
    const { verifySegment } = require('./segment-integrity');
    const { readEffectiveMetadata: readMetadata, sameMetadata } = require('./segment-archiver');
    const recoveredFiles = files.filter(file => /-recovered-[a-f0-9]{32}-[a-f0-9]{32}\.jsonl$/u.test(path.basename(file)));
    if (recoveredFiles.length) {
      const activeFiles = files.filter(file => /^[a-zA-Z]+-[a-f0-9]{32}-[a-f0-9]{32}\.jsonl$/u.test(path.basename(file)));
      if (files.length !== 2 || recoveredFiles.length !== 1 || activeFiles.length !== 1) throw Error('Ambiguous recovered segment: ' + key);
      const match = /-recovered-([a-f0-9]{32})-([a-f0-9]{32})\.jsonl$/u.exec(recoveredFiles[0]);
      const { verifyRecovered } = require('./segment-tail-recovery');
      const descriptor = await verifyRecovered(recoveredFiles[0], activeFiles[0], match[2], match[1]);
      if (descriptor.source !== path.relative(path.resolve(root), activeFiles[0])) throw Error('RECOVERY_SOURCE_MISMATCH');
      process.stderr.write('[logs] recovered segment has an incomplete quarantined tail: ' + key + '\n');
      skip.add(activeFiles[0]); continue;
    }
    if (files.length === 2 && files.every(file => !file.endsWith('.gz'))) {
      const stats = await Promise.all(files.map(file => fsp.lstat(file)));
      if (stats.every(st => st.isFile() && st.nlink === 2) && stats[0].dev === stats[1].dev && stats[0].ino === stats[1].ino) {
        const sealed = files.find(file => path.basename(file).includes('-v1-'));
        if (!sealed) throw Error('Unverified duplicate segment: ' + key);
        const meta = await readMetadata(sealed + '.meta.json');
        if (meta.segmentId !== key.split(':')[1]) throw Error('SEGMENT_IDENTITY_MISMATCH');
        await verifySegment(sealed, meta, { expectedLinks: 2 });
        linked.add(sealed); for (const file of files) if (file !== sealed) skip.add(file);
        continue;
      }
    }
    let chosen = null, canonical = null;
    for (const file of files) {
      try {
        const meta = await readMetadata(file + '.meta.json');
        if (meta.segmentId !== key.split(':')[1]) continue;
        await verifySegment(file, meta, { compressed: file.endsWith('.gz') });
        if (canonical && !sameMetadata(canonical, meta)) throw Error('AMBIGUOUS_SEGMENT');
        canonical = meta;
        if (!chosen || file.endsWith('.gz')) chosen = file;
      } catch (error) { if (error.message === 'AMBIGUOUS_SEGMENT') throw error; }
    }
    // A matching active file may lack a sidecar during a link-based seal. Do
    // not omit it unless its own bytes have also been verified.
    if (!chosen || !canonical) throw Error('Unverified duplicate segment: ' + key);
    for (const file of files) {
      if (file === chosen) continue;
      try { await verifySegment(file, canonical, { compressed: file.endsWith('.gz') }); }
      catch (error) {
        // An invalid archive may be ignored only when the valid raw source is
        // selected. Preserve both and let status report the bad archive.
        if (file.endsWith('.gz') && !chosen.endsWith('.gz')) {
          process.stderr.write('[logs] corrupt or unverified archive preserved; reading verified raw segment ' + key + '\n');
          skip.add(file); continue;
        }
        throw Error('Unverified duplicate segment: ' + key);
      }
      skip.add(file);
    }
  }
  for (const file of result) {
    if (!skip.has(file) && /-recovered-[a-f0-9]{32}-[a-f0-9]{32}\.jsonl$/u.test(path.basename(file))) {
      const match = /-recovered-([a-f0-9]{32})-([a-f0-9]{32})\.jsonl$/u.exec(file);
      const { readRecovery, verifyRecovered } = require('./segment-tail-recovery');
      const descriptor = await readRecovery(file + '.recovery.json');
      const original = path.resolve(root, descriptor.source || '');
      if (!original.startsWith(path.resolve(root) + path.sep) || !result.includes(original)) throw Error('RECOVERY_SOURCE_MISSING');
      await verifyRecovered(file, original, match[2], match[1]);
    }
    const active = /^([a-zA-Z]+)-([a-f0-9]{32})-([a-f0-9]{32})\.jsonl$/u.exec(path.basename(file));
    if (!skip.has(file) && active) {
      const { describeActive } = require('./segment-integrity');
      // Complete invalid managed records are never silently skipped. A trailing
      // incomplete line remains reported by the normal reader until recovered.
      const subsystem = path.relative(path.resolve(root), path.dirname(file)).split(path.sep).join('.');
      try { await describeActive(file, { applicationId: active[2], segmentId: active[3], subsystem, sealedAt: new Date().toISOString() }); }
      catch (error) { if (!['SEGMENT_PARTIAL_LINE', 'EMPTY_SEGMENT'].includes(error.message)) throw error; }
    }
    if (skip.has(file) || !/^[a-zA-Z]+-v1-\d{13}-[a-f0-9]{32}\.jsonl(?:\.gz)?$/u.test(path.basename(file))) continue;
    const { readEffectiveMetadata: readMetadata } = require('./segment-archiver');
    const { verifySegment } = require('./segment-integrity');
    const metadata = await readMetadata(file + '.meta.json');
    const filenameId = /-([a-f0-9]{32})\.jsonl(?:\.gz)?$/u.exec(file)[1];
    if (metadata.segmentId !== filenameId) throw Error('SEGMENT_IDENTITY_MISMATCH');
    await verifySegment(file, metadata, { compressed: file.endsWith('.gz'), expectedLinks: linked.has(file) ? 2 : 1 });
  }
  return result.filter(file => !skip.has(file));
}

// Never retain an unbounded line, even if a corrupt file has no newline.
async function *boundedLines(stream, stats) {
  const decoder = new StringDecoder('utf8'); let pending = '', oversized = false;
  function *consume(text) {
    let start = 0;
    for (;;) {
      const end = text.indexOf('\n', start), tail = end < 0 ? text.slice(start) : text.slice(start, end);
      if (!oversized) {
        if (pending.length + tail.length > MAX_LINE) { pending = ''; oversized = true; }
        else pending += tail;
      }
      if (end < 0) break;
      if (oversized) { stats.malformed++; oversized = false; } else yield pending.replace(/\r$/u, '');
      pending = ''; start = end + 1;
    }
  }
  for await (const chunk of stream) yield *consume(decoder.write(chunk));
  yield *consume(decoder.end());
  if (pending || oversized) stats.partial++;
}

function normalize(raw, file, includeLegacy) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.timestamp !== 'string') return null;
  let time; try { time = parseInstant(raw.timestamp); } catch (_) { return null; }
  if (typeof raw.event === 'string' && typeof raw.subsystem === 'string' && typeof raw.level === 'string' && Object.hasOwn(LEVELS, raw.level)) {
    const subsystem = ALIASES[raw.subsystem] || raw.subsystem;
    if (!/^[a-z][a-z0-9.-]{0,79}$/u.test(subsystem) || !/^[A-Z][A-Z0-9_]{1,79}$/u.test(raw.event)) return null;
    return { ...raw, subsystem, _time: time };
  }
  if (!includeLegacy) return null;
  const basename = path.basename(file);
  if (/^session-.+\.jsonl$/u.test(basename) && typeof raw.kind === 'string') {
    const subsystem = raw.kind === 'inbound' || raw.kind === 'outbound' ? 'minecraft.packets' : raw.kind === 'movement' || raw.kind === 'follow' ? 'gameplay.movement' : 'application.sessions';
    return { timestamp: raw.timestamp, level: 'INFO', subsystem, event: ('LEGACY_' + raw.kind).toUpperCase().replace(/[^A-Z0-9_]/gu, '_').slice(0, 80), sequence: raw.sequence, context: raw, _time: time };
  }
  if (/^movement-.+\.jsonl$/u.test(basename) && typeof raw.type === 'string') {
    return { timestamp: raw.timestamp, level: 'INFO', subsystem: 'gameplay.movement', event: ('LEGACY_' + raw.type).toUpperCase().replace(/[^A-Z0-9_]/gu, '_').slice(0, 80), sequence: raw.sequence, context: raw.detail, _time: time };
  }
  return null;
}

async function *records(file, stats, includeLegacy) {
  let handle, source, decoded;
  try {
    if (!await safeDirectoryPath(path.dirname(file))) throw Error('Log source directory disappeared');
    handle = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const st = await handle.stat(); if (!st.isFile()) throw Error('Log source is not a regular file');
    source = handle.createReadStream({ autoClose: false, highWaterMark: 16 * 1024 });
    if (file.endsWith('.gz')) { stats.archives++; decoded = source.pipe(zlib.createGunzip()); source.on('error', error => decoded.destroy(error)); }
    else decoded = source;
    let prior = -Infinity;
    for await (const line of boundedLines(decoded, stats)) {
      if (!line.trim()) continue;
      let record; try { record = normalize(JSON.parse(line), file, includeLegacy); } catch (_) {}
      if (!record) { stats.malformed++; continue; }
      if (record._time < prior) throw Error('Log file timestamps are not ordered: ' + file);
      prior = record._time;
      yield record;
    }
  } finally { if (decoded && decoded !== source) decoded.destroy(); if (source) source.destroy(); if (handle) await handle.close(); }
}

function matches(record, options) {
  return (options.from === undefined || record._time >= options.from) && (options.to === undefined || record._time < options.to) &&
    (!options.subsystems || options.subsystems.has(record.subsystem)) && (!options.level || record.level === options.level) &&
    (!options.minLevel || LEVELS[record.level] >= LEVELS[options.minLevel]) && (!options.session || record.sessionId === options.session) &&
    (!options.trace || record.traceId === options.trace) && (!options.operation || record.operationId === options.operation) &&
    (!options.event || record.event === options.event);
}

async function *mergeBatch(files, options, stats) {
  if (files.length > MAX_OPEN_FILES) throw Error('Too many files in merge batch');
  const readers = files.map(file => records(file, stats, options.includeLegacy)[Symbol.asyncIterator]());
  const heap = [];
  const compare = (a, b) => a.value._time - b.value._time ||
    String(a.value.applicationId || '').localeCompare(String(b.value.applicationId || '')) ||
    ((Number.isSafeInteger(a.value.sequence) ? a.value.sequence : 0) - (Number.isSafeInteger(b.value.sequence) ? b.value.sequence : 0)) || a.index - b.index;
  function push(item) { heap.push(item); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (compare(heap[p], item) <= 0) break; heap[i] = heap[p]; i = p; } heap[i] = item; }
  function pop() { const root = heap[0], last = heap.pop(); if (heap.length) { let i = 0; while (2 * i + 1 < heap.length) { let c = 2 * i + 1; if (c + 1 < heap.length && compare(heap[c + 1], heap[c]) < 0) c++; if (compare(last, heap[c]) <= 0) break; heap[i] = heap[c]; i = c; } heap[i] = last; } return root; }
  try {
    for (let i = 0; i < readers.length; i++) { const next = await readers[i].next(); if (!next.done) push({ index: i, value: next.value }); }
    while (heap.length) {
      const current = pop();
      if (matches(current.value, options)) { stats.matched++; const { _time, ...record } = current.value; yield record; if (options.limit && stats.matched >= options.limit) break; }
      const next = await readers[current.index].next(); if (!next.done) push({ index: current.index, value: next.value });
    }
  } finally { await Promise.all(readers.map(reader => reader.return().catch(() => {}))); }
}
// External merge batches cap open descriptors and memory regardless of history
// length. Intermediate files are owner-only in a temporary directory outside
// the source tree, and are removed on completion or failure.
async function *timeline(files, options, stats) {
  if (files.length <= MAX_OPEN_FILES) { yield *mergeBatch(files, options, stats); return; }
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'filbot-timeline-merge-'));
  let current = files, pass = 0;
  try {
    while (current.length > MAX_OPEN_FILES) {
      const next = [];
      for (let start = 0; start < current.length; start += MAX_OPEN_FILES) {
        const target = path.join(temp, `${pass}-${next.length}.jsonl`);
        const out = fs.createWriteStream(target, { flags: fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, mode: 0o600 });
        let error = null; out.on('error', e => { error = e; });
        const done = finished(out); done.catch(() => {});
        const local = { matched: 0, malformed: 0, partial: 0, archives: 0 };
        try {
          for await (const row of mergeBatch(current.slice(start, start + MAX_OPEN_FILES), { includeLegacy: pass === 0 && options.includeLegacy }, local)) {
            if (error) throw error;
            if (!out.write(JSON.stringify(row) + '\n')) await once(out, 'drain');
          }
          out.end(); await done;
        } finally { if (!out.destroyed) out.destroy(); }
        if (pass === 0) { stats.malformed += local.malformed; stats.partial += local.partial; stats.archives += local.archives; }
        next.push(target);
      }
      if (pass > 0) for (const file of current) await fsp.unlink(file);
      current = next; pass++;
    }
    yield *mergeBatch(current, { ...options, includeLegacy: false }, stats);
  } finally { await fsp.rm(temp, { recursive: true, force: true }); }
}
function configuredMaxFiles(env = process.env) {
  const value = env.FILBOT_LOG_MAX_ARCHIVE_FILES;
  if (value === undefined || value === '') return MAX_FILES;
  if (!/^[1-9]\d{0,5}$/u.test(value) || Number(value) > 100000) throw Error('Invalid FILBOT_LOG_MAX_ARCHIVE_FILES');
  return Number(value);
}
module.exports = { LEVELS, ID, MAX_FILES, MAX_OPEN_FILES, configuredMaxFiles, parseInstant, discover, timeline, boundedLines, safeDirectoryPath };
