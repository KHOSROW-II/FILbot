'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { once } = require('node:events');
const { FILES, LEVELS } = require('../src/diagnostics/structured-logger');
const { safeExport } = require('../src/diagnostics/log-export');

const MAX_FILES = 512;
const MAX_LINE_BYTES = 256 * 1024;
const MAX_TAIL_SCAN_BYTES = 4 * 1024 * 1024;
const READ_CHUNK_BYTES = 64 * 1024;
const ID = /^[a-f0-9]{32}$/u;
const EVENT = /^[A-Z][A-Z0-9_]{1,79}$/u;

function sleep(ms, signal) {
  return new Promise(resolve => {
    if (signal && signal.aborted) { resolve(); return; }
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', done);
      resolve();
    }
    if (signal) signal.addEventListener('abort', done, { once: true });
  });
}

async function safeDirectoryPath(directory) {
  const absolute = path.resolve(directory);
  const root = path.parse(absolute).root;
  let current = root;
  for (const part of absolute.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    let st;
    try { st = await fsp.lstat(current); }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    if (st.isSymbolicLink() || !st.isDirectory()) throw Error('Unsafe log directory: ' + current);
  }
  return true;
}

async function discoverActive(root, maxFiles = MAX_FILES) {
  if (!Number.isInteger(maxFiles) || maxFiles < 1 || maxFiles > 4096) throw TypeError('Invalid follow file limit');
  if (!await safeDirectoryPath(root)) return [];
  const found = [];
  for (const [name, relative] of Object.entries(FILES)) {
    const directory = path.join(root, relative);
    if (!await safeDirectoryPath(directory)) continue;
    const expression = new RegExp('^' + name + '-[a-f0-9]{32}-[a-f0-9]{32}\\.jsonl$', 'u');
    const entries = await fsp.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || entry.isSymbolicLink() || !expression.test(entry.name)) continue;
      const file = path.join(directory, entry.name);
      const st = await fsp.lstat(file);
      if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || (st.mode & 0o077) !== 0 || st.size > 100 * 1024 * 1024) continue;
      found.push({ name, subsystem: relative.replaceAll('/', '.'), file });
      if (found.length > maxFiles) throw Error('Too many active log files (limit ' + maxFiles + ')');
    }
  }
  found.sort((a, b) => a.subsystem.localeCompare(b.subsystem) || a.file.localeCompare(b.file));
  return found;
}

async function tailOffset(handle, size, lines) {
  if (lines === null) return 0;
  if (lines === 0) return size;
  let cursor = size;
  let scanned = 0;
  let found = 0;
  let skipFinalNewline = false;
  if (size > 0) {
    const last = Buffer.alloc(1);
    const result = await handle.read(last, 0, 1, size - 1);
    skipFinalNewline = result.bytesRead === 1 && last[0] === 10;
  }
  while (cursor > 0 && scanned < MAX_TAIL_SCAN_BYTES) {
    const length = Math.min(READ_CHUNK_BYTES, cursor, MAX_TAIL_SCAN_BYTES - scanned);
    cursor -= length;
    const buffer = Buffer.allocUnsafe(length);
    const result = await handle.read(buffer, 0, length, cursor);
    if (!result.bytesRead) break;
    scanned += result.bytesRead;
    for (let index = result.bytesRead - 1; index >= 0; index--) {
      if (buffer[index] !== 10) continue;
      if (skipFinalNewline) { skipFinalNewline = false; continue; }
      found += 1;
      if (found === lines) return cursor + index + 1;
    }
  }
  if (cursor > 0 && found < lines) throw Error('FOLLOW_TAIL_SCAN_LIMIT: use --tail 0 or reduce --tail');
  return 0;
}

async function openState(descriptor, tail) {
  const handle = await fsp.open(descriptor.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) !== 0 || st.size > 100 * 1024 * 1024) throw Error('Unsafe active log file');
    const position = await tailOffset(handle, st.size, tail);
    return {
      ...descriptor, handle, dev: st.dev, ino: st.ino, position,
      pending: Buffer.alloc(0), discarding: false
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

function matches(record, filters = {}) {
  if (filters.subsystems && filters.subsystems.size) {
    const matched = [...filters.subsystems].some(value =>
      record.subsystem === value || record.subsystem.startsWith(value + '.'));
    if (!matched) return false;
  }
  if (filters.minLevel && LEVELS[record.level] < LEVELS[filters.minLevel]) return false;
  if (filters.session && record.sessionId !== filters.session) return false;
  if (filters.trace && record.traceId !== filters.trace) return false;
  if (filters.operation && record.operationId !== filters.operation) return false;
  if (filters.event && record.event !== filters.event) return false;
  return true;
}

async function readState(state, stats, filters, onRecord) {
  const st = await state.handle.stat();
  if (st.size < state.position) {
    state.position = st.size;
    state.pending = Buffer.alloc(0);
    state.discarding = false;
    stats.truncatedFiles += 1;
  }
  const end = st.size;
  while (state.position < end) {
    const length = Math.min(READ_CHUNK_BYTES, end - state.position);
    const chunk = Buffer.allocUnsafe(length);
    const result = await state.handle.read(chunk, 0, length, state.position);
    if (!result.bytesRead) break;
    state.position += result.bytesRead;
    const data = state.pending.length
      ? Buffer.concat([state.pending, chunk.subarray(0, result.bytesRead)])
      : chunk.subarray(0, result.bytesRead);
    let start = 0;
    for (let index = 0; index < data.length; index++) {
      if (data[index] !== 10) continue;
      const line = data.subarray(start, index);
      if (state.discarding) {
        stats.oversizedLines += 1;
        state.discarding = false;
      } else if (line.length > MAX_LINE_BYTES) {
        stats.oversizedLines += 1;
      } else if (line.length) {
        stats.lines += 1;
        let record;
        try { record = JSON.parse(line.toString('utf8').replace(/\r$/u, '')); }
        catch (_) { stats.malformedLines += 1; record = null; }
        if (record && typeof record === 'object' && !Array.isArray(record) &&
          typeof record.timestamp === 'string' && Object.hasOwn(LEVELS, record.level) &&
          typeof record.subsystem === 'string' && EVENT.test(record.event || '')) {
          if (matches(record, filters)) {
            stats.matched += 1;
            await onRecord(record);
          }
        } else if (record !== null) {
          stats.malformedLines += 1;
        }
      }
      start = index + 1;
    }
    const remainder = data.subarray(start);
    if (state.discarding) {
      state.pending = Buffer.alloc(0);
    } else if (remainder.length > MAX_LINE_BYTES) {
      state.pending = Buffer.alloc(0);
      state.discarding = true;
    } else {
      state.pending = Buffer.from(remainder);
    }
  }
}

async function runFollow(options = {}) {
  const root = path.resolve(options.root || './logs');
  const intervalMs = options.intervalMs ?? 250;
  const tail = options.tail ?? 10;
  const signal = options.signal;
  const filters = options.filters || {};
  const onRecord = options.onRecord || (async () => {});
  const stats = { files: 0, lines: 0, matched: 0, malformedLines: 0, oversizedLines: 0, unsafeFiles: 0, truncatedFiles: 0 };
  if (!Number.isInteger(intervalMs) || intervalMs < 50 || intervalMs > 5000) throw TypeError('Invalid follow interval');
  if (!Number.isInteger(tail) || tail < 0 || tail > 10000) throw TypeError('Invalid tail count');
  if (typeof onRecord !== 'function') throw TypeError('Invalid follow callback');

  const states = new Map();
  let firstScan = true;
  async function cycle() {
    const descriptors = await discoverActive(root);
    const present = new Set(descriptors.map(item => item.file));
    for (const descriptor of descriptors) {
      let state = states.get(descriptor.file);
      if (state) {
        const observed = await fsp.lstat(descriptor.file);
        if (!observed.isFile() || observed.isSymbolicLink() || observed.dev !== state.dev || observed.ino !== state.ino) {
          await readState(state, stats, filters, onRecord);
          await state.handle.close();
          states.delete(descriptor.file);
          state = null;
        }
      }
      if (!state) {
        try {
          state = await openState(descriptor, firstScan ? tail : null);
          states.set(descriptor.file, state);
        } catch (error) {
          if (error.code === 'ELOOP' || error.code === 'EACCES' || error.code === 'EPERM') { stats.unsafeFiles += 1; continue; }
          throw error;
        }
      }
    }
    stats.files = states.size;
    for (const [file, state] of [...states]) {
      await readState(state, stats, filters, onRecord);
      if (!present.has(file)) {
        await state.handle.close();
        states.delete(file);
      }
    }
    firstScan = false;
  }

  try {
    await cycle();
    while (!options.once && !(signal && signal.aborted)) {
      await sleep(intervalMs, signal);
      if (signal && signal.aborted) break;
      await cycle();
    }
    return stats;
  } finally {
    await Promise.all([...states.values()].map(state => state.handle.close().catch(() => {})));
  }
}

function parseArgs(argv = process.argv.slice(2), env = process.env) {
  const options = {
    root: env.FILBOT_LOG_ROOT || env.FILBOT_STRUCTURED_LOG_DIR || './logs',
    intervalMs: 250, tail: 10, once: false, format: 'text', context: false,
    filters: { minLevel: 'INFO' }
  };
  const idOptions = new Set(['--session', '--trace', '--operation']);
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg === '--once') { options.once = true; continue; }
    if (arg === '--context') { options.context = true; continue; }
    if (arg === '--unsafe-raw') { options.unsafeRaw = true; continue; }
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw Error('Missing value for ' + arg);
    if (arg === '--root') options.root = value;
    else if (arg === '--interval') options.intervalMs = Number(value);
    else if (arg === '--tail') options.tail = Number(value);
    else if (arg === '--format') options.format = value;
    else if (arg === '--subsystem') {
      const values = value.split(',').map(item => item.trim()).filter(Boolean);
      if (!values.length) throw Error('Invalid --subsystem');
      options.filters.subsystems = new Set(values);
    } else if (arg === '--min-level') options.filters.minLevel = value;
    else if (arg === '--event') options.filters.event = value;
    else if (idOptions.has(arg)) {
      if (!ID.test(value)) throw Error('Invalid identifier for ' + arg);
      options.filters[{ '--session': 'session', '--trace': 'trace', '--operation': 'operation' }[arg]] = value;
    } else throw Error('Unknown option: ' + arg);
    index++;
  }
  if (!Object.hasOwn(LEVELS, options.filters.minLevel)) throw Error('Invalid --min-level');
  if (options.filters.event && !EVENT.test(options.filters.event)) throw Error('Invalid --event');
  if (!['text', 'jsonl'].includes(options.format)) throw Error('Invalid --format');
  if (!Number.isInteger(options.intervalMs) || options.intervalMs < 50 || options.intervalMs > 5000) throw Error('--interval must be 50–5000 milliseconds');
  if (!Number.isInteger(options.tail) || options.tail < 0 || options.tail > 10000) throw Error('--tail must be 0–10000');
  return options;
}

function renderRecord(record, options) {
  if (!options.unsafeRaw) record = safeExport(record);
  if (options.format === 'jsonl') return JSON.stringify(record);
  const base = record.timestamp + ' ' + record.level.padEnd(5) + ' ' + record.subsystem + ' ' + record.event;
  return options.context && record.context && Object.keys(record.context).length
    ? base + ' ' + JSON.stringify(record.context)
    : base;
}

async function main(argv = process.argv.slice(2), streams = {}) {
  const stdout = streams.stdout || process.stdout;
  const stderr = streams.stderr || process.stderr;
  let options;
  try { options = parseArgs(argv); }
  catch (error) { stderr.write('logs:follow: ' + error.message + '\n'); return 2; }
  if (options.help) {
    stdout.write('Usage: npm run logs:follow -- [--root DIR] [--subsystem LIST] [--min-level LEVEL] [--session ID] [--trace ID] [--operation ID] [--event NAME] [--tail N] [--interval MS] [--format text|jsonl] [--context] [--once]\n');
    stdout.write('Follows active structured JSONL files across subsystems. Default: last 10 records per active file, then live updates.\n');
    return 0;
  }
  const controller = streams.signal ? null : new AbortController();
  const signal = streams.signal || controller.signal;
  const stop = () => { if (controller) controller.abort(); };
  if (!streams.signal) {
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }
  try {
    const stats = await runFollow({
      root: options.root, intervalMs: options.intervalMs, tail: options.tail,
      filters: options.filters, signal, once: options.once,
      onRecord: async record => {
        const line = renderRecord(record, options) + '\n';
        if (!stdout.write(line)) await once(stdout, 'drain');
      }
    });
    if (options.once || stats.matched || stats.malformedLines || stats.oversizedLines) {
      stderr.write('[logs:follow] files=' + stats.files + ' matched=' + stats.matched +
        ' malformed=' + stats.malformedLines + ' oversized=' + stats.oversizedLines +
        ' unsafe=' + stats.unsafeFiles + ' truncated=' + stats.truncatedFiles + '\n');
    }
    return 0;
  } finally {
    if (!streams.signal) {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
  }
}

if (require.main === module) {
  main().then(code => { process.exitCode = code; }, error => {
    process.stderr.write('logs:follow: ' + String(error.message).replace(/[\x00-\x1f\x7f-\x9f]/gu, ' ') + '\n');
    process.exitCode = 1;
  });
}

module.exports = { discoverActive, tailOffset, matches, runFollow, parseArgs, renderRecord, main };
