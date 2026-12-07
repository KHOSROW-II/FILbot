#!/usr/bin/env node
'use strict';
// Offline inventory only: live queue and error state belongs to the running bot.
const nativeFs = require('node:fs');
const fs = nativeFs.promises;
const { createGunzip } = require('node:zlib');
const path = require('node:path');
const { discover, configuredMaxFiles, boundedLines, safeDirectoryPath } = require('../src/diagnostics/log-timeline');
const { loggingConfig } = require('../src/diagnostics/logging-config');
const { readMetadata } = require('../src/diagnostics/segment-archiver');
const { verifySegment } = require('../src/diagnostics/segment-integrity');
// Stream content without ever retaining a complete archive or arbitrary line.
async function inspect(file) {
  let handle, source, decoded;
  const stats = { malformed: 0, partial: 0 };
  try {
    if (!await safeDirectoryPath(path.dirname(file))) throw Error('source disappeared');
    handle = await fs.open(file, nativeFs.constants.O_RDONLY | nativeFs.constants.O_NOFOLLOW);
    const st = await handle.stat(); if (!st.isFile() || st.nlink !== 1) throw Error('unsafe source');
    source = handle.createReadStream({ autoClose: false, highWaterMark: 16384 });
    decoded = file.endsWith('.gz') ? source.pipe(createGunzip()) : source;
    if (decoded !== source) source.on('error', error => decoded.destroy(error));
    for await (const line of boundedLines(decoded, stats)) {
      if (!line.trim()) continue;
      try { const row = JSON.parse(line); if (!row || typeof row !== 'object' || Array.isArray(row)) stats.malformed++; }
      catch (_) { stats.malformed++; }
    }
    return { ...stats, corrupt: false };
  } catch (_) { return { ...stats, corrupt: true }; }
  finally { if (decoded && decoded !== source) decoded.destroy(); if (source) source.destroy(); if (handle) await handle.close(); }
}
async function main(args = process.argv.slice(2)) {
  if (args.includes('--help')) { process.stdout.write('Usage: npm run logs:status -- [--root DIRECTORY] [--include-legacy]\nReports on-disk files; live queue and failure state are available in the local dashboard.\n'); return; }
  const config = loggingConfig(); let root = config.directory, legacy = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--include-legacy') legacy = true;
    else if (args[i] === '--root' && args[i + 1] && !args[i + 1].startsWith('--')) root = args[++i];
    else throw Error('Unknown or incomplete argument: ' + args[i]);
  }
  root = path.resolve(root);
  const files = await discover(root, true, configuredMaxFiles(), { selectRepresentations: false });
  const result = { activeFiles: 0, archivedFiles: 0, activeBytes: 0, archiveBytes: 0, totalBytes: 0,
    oldestArchive: null, newestArchive: null, expiredArchives: 0, legacyFiles: 0, legacyBytes: 0,
    malformedLines: 0, incompleteLines: 0, corruptFiles: 0, sealedFiles: 0, sealedBytes: 0, subsystems: {} };
  for (const file of files) {
    const st = await fs.lstat(file); if (!st.isFile() || st.isSymbolicLink()) continue;
    const parts = path.relative(root, file).split(path.sep), isLegacy = parts.length === 1;
    if (isLegacy) { result.legacyFiles++; result.legacyBytes += st.size; if (!legacy) continue; }
    const inspection = await inspect(file); result.malformedLines += inspection.malformed;
    result.incompleteLines += inspection.partial;
    let corrupt = inspection.corrupt;
    if (/^[a-zA-Z]+-v1-\d{13}-[a-f0-9]{32}\.jsonl(?:\.gz)?$/u.test(path.basename(file))) {
      try { const meta = await readMetadata(file + '.meta.json'); await verifySegment(file, meta, { compressed: file.endsWith('.gz') }); }
      catch (_) { corrupt = true; }
    }
    if (corrupt) result.corruptFiles++;
    const archive = file.endsWith('.gz');
    if (parts[0] === 'archive' && !archive) { result.sealedFiles++; result.sealedBytes += st.size; }
    if (parts[0] === 'archive') parts.shift();
    const subsystem = parts.length > 1 ? parts.slice(0, -1).join('.') : 'legacy';
    const bucket = result.subsystems[subsystem] ||= { activeFiles: 0, archivedFiles: 0, activeBytes: 0, archiveBytes: 0 };
    for (const dest of [result, bucket]) { dest[archive ? 'archivedFiles' : 'activeFiles']++; dest[archive ? 'archiveBytes' : 'activeBytes'] += st.size; }
    if (archive) {
      const date = new Date(st.mtimeMs).toISOString();
      if (!result.oldestArchive || date < result.oldestArchive) result.oldestArchive = date;
      if (!result.newestArchive || date > result.newestArchive) result.newestArchive = date;
      const managed = /^[A-Za-z]+-(?:v1-)?(\d{13})-[a-f0-9]{32}\.jsonl\.gz$/u.exec(path.basename(file));
      if (managed && Number(managed[1]) < Date.now() - config.retentionDays * 86400000) result.expiredArchives++;
    }
  }
  result.totalBytes = result.activeBytes + result.archiveBytes;
  result.limits = { maxFiles: configuredMaxFiles(), retentionDays: config.retentionDays, maxFileBytes: config.maxFileBytes, maxFileEvents: config.maxFileEvents };
  result.legacyContentsInspected = legacy;
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
if (require.main === module) main().catch(error => { process.stderr.write('logs:status: ' + String(error.message).replace(/[\x00-\x1f\x7f-\x9f]/gu, ' ') + '\n'); process.exitCode = 1; });
module.exports = { main };
