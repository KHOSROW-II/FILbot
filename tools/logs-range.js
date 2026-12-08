#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { finished } = require('node:stream/promises');
const { LEVELS, ID, configuredMaxFiles, parseInstant, discover, timeline } = require('../src/diagnostics/log-timeline');
const { safeExport } = require('../src/diagnostics/log-export');
const HELP = `Usage: npm run logs:range -- [options]
  --root DIRECTORY        Log root (default FILBOT_LOG_ROOT or ./logs)
  --from ISO             Inclusive start, explicit offset or --timezone
  --to ISO               Exclusive end, explicit offset or --timezone
  --timezone ZONE        IANA zone for local timestamps; ambiguous times rejected
  --subsystem LIST       Comma-separated subsystem names
  --level LEVEL          Exact severity
  --min-level LEVEL      Minimum severity
  --session ID           Filter by 32-hex session ID
  --trace ID             Filter by 32-hex trace ID
  --operation ID         Filter by 32-hex operation ID
  --event NAME           Exact event name
  --limit N              Stop after N matched records
  --context              Include allowlisted context in human output
  --include-legacy       Read legacy session and movement logs
  --unsafe-raw           Explicitly output original stored fields (may contain secrets)
  --format human|jsonl   Output format (default human)
  --output FILE          Write a new file rather than stdout; never overwrite
  --help                 Show this help
Times use [from, to). Sources are read only; gzip files are streamed.
Each source must be timestamp-ordered; out-of-order sources fail explicitly.
`;
function parseArgs(args) {
  const result = { root: process.env.FILBOT_LOG_ROOT || process.env.FILBOT_STRUCTURED_LOG_DIR || './logs', format: 'human', includeLegacy: false, context: false }, raw = {};
  const values = new Set(['root', 'from', 'to', 'timezone', 'subsystem', 'level', 'min-level', 'session', 'trace', 'operation', 'event', 'limit', 'format', 'output']);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help') { result.help = true; continue; }
    if (arg === '--context') { result.context = true; continue; }
    if (arg === '--include-legacy') { result.includeLegacy = true; continue; }
    if (arg === '--unsafe-raw') { result.unsafeRaw = true; continue; }
    if (!arg.startsWith('--') || !values.has(arg.slice(2)) || i + 1 >= args.length || args[i + 1].startsWith('--')) throw Error('Unknown or incomplete argument: ' + arg);
    const key = arg.slice(2); if (Object.hasOwn(raw, key)) throw Error('Duplicate option: ' + arg); raw[key] = args[++i];
  }
  if (raw.root) result.root = raw.root;
  if (raw.from) result.from = parseInstant(raw.from, raw.timezone);
  if (raw.to) result.to = parseInstant(raw.to, raw.timezone);
  if (result.from !== undefined && result.to !== undefined && result.from >= result.to) throw Error('--from must be earlier than --to');
  if (raw.timezone && !raw.from && !raw.to) { try { new Intl.DateTimeFormat('en', { timeZone: raw.timezone }); } catch (_) { throw Error('Invalid IANA timezone'); } }
  if (raw.subsystem) {
    const names = raw.subsystem.split(',');
    if (names.some(name => !/^[a-z][a-z0-9.-]{0,79}$/u.test(name))) throw Error('Invalid subsystem');
    result.subsystems = new Set(names);
  }
  for (const [arg, key] of [['level', 'level'], ['min-level', 'minLevel']]) if (raw[arg]) { if (!Object.hasOwn(LEVELS, raw[arg])) throw Error('Invalid severity: ' + raw[arg]); result[key] = raw[arg]; }
  if (result.level && result.minLevel) throw Error('Choose --level or --min-level');
  for (const key of ['session', 'trace', 'operation']) if (raw[key]) { if (!ID.test(raw[key])) throw Error('Invalid ' + key + ' ID'); result[key] = raw[key]; }
  if (raw.event) { if (!/^[A-Z][A-Z0-9_]{1,79}$/u.test(raw.event)) throw Error('Invalid event'); result.event = raw.event; }
  if (raw.limit) { if (!/^[1-9]\d{0,6}$/u.test(raw.limit) || Number(raw.limit) > 1000000) throw Error('--limit must be between 1 and 1000000'); result.limit = Number(raw.limit); }
  if (raw.format) { if (!['human', 'jsonl'].includes(raw.format)) throw Error('Invalid output format'); result.format = raw.format; }
  if (raw.output) { result.output = raw.output; if (!raw.format && raw.output.endsWith('.jsonl')) result.format = 'jsonl'; }
  return result;
}
function terminalSafe(value) { return String(value).replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/gu, ' '); }
async function write(stream, value) { if (!stream.write(value)) await once(stream, 'drain'); }
async function main(args = process.argv.slice(2)) {
  const options = parseArgs(args);
  if (options.help) { process.stdout.write(HELP); return; }
  const files = await discover(options.root, options.includeLegacy, configuredMaxFiles());
  let output = process.stdout, outputDone = null, outputError = null;
  if (options.output) {
    const root = path.resolve(options.root), dest = path.resolve(options.output);
    const realRoot = await fs.promises.realpath(root).catch(error => { if (error.code === 'ENOENT') return root; throw error; });
    const realDestination = path.join(await fs.promises.realpath(path.dirname(dest)), path.basename(dest));
    if (dest === root || dest.startsWith(root + path.sep) || realDestination === realRoot || realDestination.startsWith(realRoot + path.sep)) throw Error('Output must not be inside the log root');
    output = fs.createWriteStream(dest, { flags: fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, mode: 0o600 });
    output.on('error', error => { outputError = error; });
    outputDone = finished(output); outputDone.catch(() => {});
    await once(output, 'open');
  }
  const stats = { files: files.length, matched: 0, malformed: 0, partial: 0, archives: 0 };
  try {
    for await (const row of timeline(files, options, stats)) {
      const exported = options.unsafeRaw ? row : safeExport(row);
      const line = options.format === 'jsonl' ? JSON.stringify(exported) : `${terminalSafe(exported.timestamp)} [${terminalSafe(exported.level)}] [${terminalSafe(exported.subsystem)}] ${terminalSafe(exported.event)}${options.context ? ' ' + terminalSafe(JSON.stringify(exported.context || {})) : ''}`;
      if (outputError) throw outputError;
      await write(output, line + '\n');
    }
    if (output !== process.stdout) { if (outputError) throw outputError; output.end(); await outputDone; }
  } finally { if (output !== process.stdout && !output.destroyed) output.destroy(); }
  const interval = `[${options.from === undefined ? '-infinity' : new Date(options.from).toISOString()}, ${options.to === undefined ? '+infinity' : new Date(options.to).toISOString()})`;
  process.stderr.write(`Scanned ${stats.files} files (${stats.archives} archives), matched ${stats.matched}, malformed ${stats.malformed}, incomplete lines ${stats.partial}; range ${interval}.\n`);
}
if (require.main === module) main().catch(error => { process.stderr.write('logs:range: ' + terminalSafe(error.message) + '\n'); process.exitCode = 1; });
module.exports = { parseArgs, main };
