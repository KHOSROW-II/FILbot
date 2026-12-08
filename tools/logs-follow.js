#!/usr/bin/env node
'use strict';
// Poll active structured files by inode and offset. Never reads gzip archives.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { once } = require('node:events');
const { FILES, LEVELS } = require('../src/diagnostics/structured-logger');
const { safeExport } = require('../src/diagnostics/log-export');
const { parseInstant } = require('../src/diagnostics/log-timeline');
const { TextDecoder } = require('node:util');
const managed = require('./logs-follow-managed');
const MAX_LINE = 256 * 1024, MAX_TRACKED = 1024, READ_LIMIT = 256 * 1024;
const ID = /^[a-f0-9]{32}$/u;
const HELP = `Usage: npm run logs:follow -- [options]
  --root DIR              Log root (FILBOT_LOG_ROOT, FILBOT_STRUCTURED_LOG_DIR, ./logs)
  --subsystem NAMES       Comma-separated subsystem names or aliases
  --level LEVEL           Minimum severity (TRACE, DEBUG, INFO, WARN, ERROR, FATAL)
  --session ID            32-character hex session ID
  --trace ID              32-character hex trace ID
  --since ISO             Include records from this instant (explicit offset)
  --until ISO             Exclude records at or after this instant
  --event NAME            Exact event name
  --json | --pretty       JSONL or human-readable output (default pretty)
  --unsafe-raw            Explicitly output original stored JSON fields
  --poll-interval MS      Polling interval, 50–10000 (default 250)
  --help                  Show help
Without --since, existing files start at their current end; newly discovered files start at the beginning.
JSON output uses allowlisted context by default; event names and IDs may still be sensitive. Archived files are not followed.
`;
function parsePrivateArgs(args, env = process.env) {
  const opts = { root: env.FILBOT_LOG_ROOT || env.FILBOT_STRUCTURED_LOG_DIR || './logs', interval: 250, format: 'pretty' }, seen = new Set();
  const valued = new Set(['root','subsystem','level','session','trace','since','until','event','poll-interval']);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]; if (arg === '--help' || arg === '-h') { opts.help = true; continue; }
    if (arg === '--unsafe-raw') { if (seen.has('unsafe-raw')) throw Error('Duplicate option: --unsafe-raw'); seen.add('unsafe-raw'); opts.unsafeRaw = true; continue; }
    if (arg === '--json' || arg === '--pretty') { if (seen.has('format')) throw Error('Choose only one output format'); seen.add('format'); opts.format = arg.slice(2); continue; }
    if (!arg.startsWith('--') || !valued.has(arg.slice(2)) || i + 1 >= args.length || args[i + 1].startsWith('--')) throw Error('Unknown option or incomplete argument: ' + arg);
    const key = arg.slice(2); if (seen.has(key)) throw Error('Duplicate option: ' + arg); seen.add(key); const value = args[++i];
    if (key === 'root') { if (!value || value.length > 4096 || /[\x00-\x1f\x7f]/u.test(value)) throw Error('Invalid root'); opts.root = value; }
    else if (key === 'poll-interval') { if (!/^\d+$/u.test(value) || Number(value) < 50 || Number(value) > 10000) throw Error('Invalid poll interval'); opts.interval = Number(value); }
    else if (key === 'level') { opts.level = value.toUpperCase(); if (!Object.hasOwn(LEVELS, opts.level)) throw Error('Invalid level'); }
    else if (key === 'session' || key === 'trace') { if (!ID.test(value)) throw Error('Invalid identifier: Invalid ' + key + ' ID'); opts[key] = value; }
    else if (key === 'since' || key === 'until') opts[key] = parseInstant(value);
    else if (key === 'event') { if (!/^[A-Z][A-Z0-9_]{1,79}$/u.test(value)) throw Error('Invalid event'); opts.event = value; }
    else if (key === 'subsystem') { const values = value.split(','); if (values.some(v => !/^[a-z][a-z0-9.-]{0,79}$/u.test(v))) throw Error('Invalid subsystem'); opts.subsystems = new Set(values.map(v => FILES[v] ? FILES[v].replaceAll('/', '.') : v)); }
  }
  if (opts.since !== undefined && opts.until !== undefined && opts.since >= opts.until) throw Error('--since must precede --until');
  opts.root = path.resolve(opts.root); return opts;
}
function parseArgs(args, env = process.env) {
  if (args.some(arg => ['--once','--format','--interval','--tail','--min-level','--operation','--context'].includes(arg))) return managed.parseArgs(args, env);
  return parsePrivateArgs(args, env);
}
function terminalSafe(value) { return String(value).replace(/[\x00-\x1f\x7f-\x9f]/gu, ' '); }
function match(row, opts) {
  if (!row || typeof row !== 'object' || Array.isArray(row) || !Object.hasOwn(LEVELS, row.level) || typeof row.event !== 'string' || !/^[A-Z][A-Z0-9_]{1,79}$/u.test(row.event) || typeof row.subsystem !== 'string' || !/^[a-z][a-z0-9.-]{0,79}$/u.test(row.subsystem)) return false;
  let time; try { time = parseInstant(row.timestamp); } catch (_) { return false; }
  return (!opts.subsystems || opts.subsystems.has(row.subsystem)) && (!opts.level || LEVELS[row.level] >= LEVELS[opts.level]) && (!opts.session || row.sessionId === opts.session) && (!opts.trace || row.traceId === opts.trace) && (!opts.event || row.event === opts.event) && (opts.since === undefined || time >= opts.since) && (opts.until === undefined || time < opts.until);
}
async function safeDirectory(dir) {
  const root = path.parse(dir).root; let current = root;
  for (const part of dir.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part); let st;
    try { st = await fsp.lstat(current); } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
    if (!st.isDirectory() || st.isSymbolicLink()) throw Error('Unsafe log directory');
  }
  return true;
}
async function follow(options, { output = process.stdout, diagnostic = process.stderr, signal } = {}) {
  const tracked = new Map(); let firstScan = true;
  const directories = Object.entries(FILES).filter(([, dir]) => !options.subsystems || options.subsystems.has(dir.replaceAll('/', '.')));
  const report = msg => { try { diagnostic.write('[logs:follow] ' + terminalSafe(msg) + '\n'); } catch (_) {} };
  async function send(row) {
    const exported = options.unsafeRaw ? row : safeExport(row);
    const line = options.format === 'json' ? JSON.stringify(exported) : `${terminalSafe(exported.timestamp)} [${terminalSafe(exported.level)}] [${terminalSafe(exported.subsystem)}] ${terminalSafe(exported.event)}`;
    if (!output.write(line + '\n')) await once(output, 'drain', signal ? { signal } : undefined);
  }
  async function consume(state) {
    let stat = await state.handle.stat(); if (!stat.isFile()) throw Error('source is not a regular file');
    let changed = stat.size < state.offset;
    if (!changed && state.checkpoint && state.checkpoint.length) {
      const current = Buffer.alloc(state.checkpoint.length), read = await state.handle.read(current, 0, current.length, state.offset - current.length);
      changed = read.bytesRead !== current.length || !current.equals(state.checkpoint);
    }
    if (changed) { report('file truncated or rewritten; resuming from beginning: ' + state.name); state.offset = 0; state.pending = Buffer.alloc(0); state.discard = false; state.checkpoint = null; }
    let budget = READ_LIMIT; const buffer = Buffer.allocUnsafe(16384);
    while (budget > 0 && state.offset < stat.size && !(signal && signal.aborted)) {
      const length = Math.min(buffer.length, budget, stat.size - state.offset), { bytesRead } = await state.handle.read(buffer, 0, length, state.offset);
      if (!bytesRead) break; state.offset += bytesRead; budget -= bytesRead;
      let start = 0;
      while (start < bytesRead) {
        const end = buffer.indexOf(10, start), newline = end >= 0 && end < bytesRead, last = newline ? end : bytesRead, chunk = buffer.subarray(start, last);
        if (!state.discard) {
          if (state.pending.length + chunk.length > MAX_LINE) { state.pending = Buffer.alloc(0); state.discard = true; report('oversized record skipped: ' + state.name); }
          else state.pending = Buffer.concat([state.pending, chunk]);
        }
        if (newline) {
          if (!state.discard) {
            let row; try { row = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(state.pending)); }
            catch (_) { report('malformed record skipped: ' + state.name); }
            if (row && match(row, options)) await send(row);
          }
          state.pending = Buffer.alloc(0); state.discard = false; start = last + 1;
        } else break;
      }
    }
    if (state.offset) {
      const length = Math.min(64, state.offset), checkpoint = Buffer.alloc(length);
      const result = await state.handle.read(checkpoint, 0, length, state.offset - length);
      state.checkpoint = result.bytesRead === length ? checkpoint : null;
    }
  }
  try {
    while (!(signal && signal.aborted)) {
      for (const state of tracked.values()) state.present = false;
      for (const [name, relative] of directories) {
        const dir = path.join(options.root, relative);
        try {
          if (!await safeDirectory(dir)) continue;
          const entries = await fsp.opendir(dir); let scanned = 0;
          for await (const entry of entries) {
            if (++scanned > 16384) throw Error('directory entry limit exceeded');
            if (!entry.isFile() || entry.isSymbolicLink() || !new RegExp('^' + name + '-[a-f0-9]{32}(?:-[a-f0-9]{32})?\\.jsonl$', 'u').test(entry.name)) continue;
            const file = path.join(dir, entry.name); let handle;
            try {
              handle = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); const st = await handle.stat();
              if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077)) throw Error('unsafe source');
              const key = `${st.dev}:${st.ino}`;
              if (tracked.has(key)) { tracked.get(key).present = true; await handle.close(); continue; }
              if (tracked.size >= MAX_TRACKED) { await handle.close(); throw Error('active file limit exceeded'); }
              const initialEnd = firstScan && options.since === undefined ? st.size : 0;
              let discard = false; if (initialEnd) { const byte = Buffer.alloc(1); const r = await handle.read(byte, 0, 1, initialEnd - 1); discard = r.bytesRead === 1 && byte[0] !== 10; }
              let checkpoint = null;
              if (initialEnd) { checkpoint = Buffer.alloc(Math.min(64, initialEnd)); const read = await handle.read(checkpoint, 0, checkpoint.length, initialEnd - checkpoint.length); if (read.bytesRead !== checkpoint.length) checkpoint = null; }
              tracked.set(key, { handle, name: entry.name, offset: initialEnd, pending: Buffer.alloc(0), discard, checkpoint, present: true }); handle = null;
            } catch (error) { if (handle) await handle.close(); report('cannot open ' + entry.name + ': ' + (error.code || error.message)); }
          }
        } catch (error) { report('cannot inspect ' + relative + ': ' + (error.code || error.message)); }
      }
      firstScan = false;
      for (const [key, state] of tracked) {
        try {
          await consume(state);
          if (!state.present && state.offset >= (await state.handle.stat()).size) { if (state.pending.length || state.discard) report('partial trailing record not emitted: ' + state.name); await state.handle.close(); tracked.delete(key); }
        } catch (error) { if (signal && signal.aborted) break; report('cannot read ' + state.name + ': ' + (error.code || error.message)); await state.handle.close().catch(() => {}); tracked.delete(key); }
      }
      if (signal && signal.aborted) break;
      await new Promise(resolve => { const timer = setTimeout(done, options.interval); function done() { clearTimeout(timer); if (signal) signal.removeEventListener('abort', done); resolve(); } if (signal) signal.addEventListener('abort', done, { once: true }); });
    }
  } finally { await Promise.all([...tracked.values()].map(state => state.handle.close().catch(() => {}))); }
}
async function main(args = process.argv.slice(2)) {
  if (args.some(arg => ['--once','--format','--interval','--tail','--min-level','--operation','--context'].includes(arg))) return managed.main(args);
  let opts; try { opts = parseArgs(args); } catch (e) { process.stderr.write('logs:follow: ' + e.message + '\n'); return 2; }
  if (opts.help) { process.stdout.write(HELP); return 0; }
  const controller = new AbortController(), stop = () => controller.abort();
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  try { await follow(opts, { signal: controller.signal }); return 0; }
  catch (e) { if (controller.signal.aborted) return 0; process.stderr.write('logs:follow: ' + terminalSafe(e.message) + '\n'); return 1; }
  finally { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); }
}
if (require.main === module) main().then(code => { process.exitCode = code; });
module.exports = { ...managed, parseArgs, match, follow, main };
