#!/usr/bin/env node
'use strict';
// Offline inventory only: live queue and error state belongs to the running bot.
const nativeFs = require('node:fs');
const fs = nativeFs.promises;
const { createGunzip } = require('node:zlib');
const path = require('node:path');
const { discover, configuredMaxFiles, boundedLines, safeDirectoryPath } = require('../src/diagnostics/log-timeline');
const { loggingConfig } = require('../src/diagnostics/logging-config');
const { readMetadata, readEffectiveMetadata } = require('../src/diagnostics/segment-archiver');
const { verifySegment } = require('../src/diagnostics/segment-integrity');
const { ownerState } = require('../src/diagnostics/log-ownership');
const { inventory } = require('../src/diagnostics/log-storage-budget');
const os = require('node:os');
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
// Inventory private recovery artifacts without printing their contents.
async function smallJson(file, max = 8192) {
  const h = await fs.open(file, nativeFs.constants.O_RDONLY | nativeFs.constants.O_NOFOLLOW);
  try { const st = await h.stat(); if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) || st.size > max) throw Error('unsafe'); return JSON.parse(await h.readFile('utf8')); }
  finally { await h.close(); }
}
async function recoveryInventory(root, files) {
  const out = { recoveredSegments: 0, incompleteTails: 0, quarantinedTails: 0, missingMetadata: 0, reconstructedMetadata: 0, invalidMetadata: 0, quarantinedMetadata: 0, interruptedRecoveryJournals: 0,
    activeClaims: 0, staleClaims: 0, foreignClaims: 0, ambiguousClaims: 0, metadataClaims: 0, completedMetadataClaims: 0, interruptedMetadataClaims: 0, resumeClaims: 0, quarantinedArchives: 0, duplicateRepresentations: 0, recoveryRequired: 0,
    preservedOriginalBytes: 0, quarantineBytes: 0, unresolvedDurabilityFailures: null };
  const groups = new Map();
  for (const file of files) {
    const basename = path.basename(file), match = /^([a-zA-Z]+)-(?:recovered-[a-f0-9]{32}|[a-f0-9]{32}|(?:v1-)?\d{13})-([a-f0-9]{32})\.jsonl(?:\.gz)?$/u.exec(basename);
    if (match) { const key = match[1] + ':' + match[2]; groups.set(key, (groups.get(key) || 0) + 1); }
    const recovered = /-recovered-[a-f0-9]{32}-[a-f0-9]{32}\.jsonl$/u.test(basename);
    if (recovered) out.recoveredSegments++;
    if (recovered || /^[a-zA-Z]+-v1-\d{13}-[a-f0-9]{32}\.jsonl(?:\.gz)?$/u.test(basename)) {
      try { await readMetadata(file + '.meta.json'); } catch (e) { if (e.code === 'ENOENT') { out.missingMetadata++; try { if ((await readEffectiveMetadata(file + '.meta.json')).state === 'RECOVERED') out.reconstructedMetadata++; } catch (_) {} } else out.invalidMetadata++; }
    }
    if (!file.endsWith('.gz')) { const inspection = await inspect(file); out.incompleteTails += inspection.partial; }
  }
  out.duplicateRepresentations = [...groups.values()].filter(n => n > 1).length;
  const owners = path.join(root, '.owners');
  if (await safeDirectoryPath(owners)) {
    for (const entry of await fs.readdir(owners, { withFileTypes: true })) {
      if (entry.name.endsWith('.metadata-claim')) {
        out.metadataClaims++;
        try {
          const claim = await smallJson(path.join(owners, entry.name));
          const matching = files.filter(file => path.basename(file).endsWith('-' + claim.segmentId + '.jsonl'));
          let complete = false;
          for (const file of matching) { try { const meta = await readEffectiveMetadata(file + '.meta.json'); if (meta.state === 'RECOVERED' && meta.applicationId === claim.applicationId) { await verifySegment(file, meta); complete = true; } } catch (_) {} }
          if (complete) out.completedMetadataClaims++; else out.interruptedMetadataClaims++;
        } catch (_) { out.interruptedMetadataClaims++; }
        continue;
      }
      if (entry.name.endsWith('.recovery.resume')) { out.resumeClaims++; continue; }
      if (!entry.name.endsWith('.recovery')) continue;
      try {
        const claim = await smallJson(path.join(owners, entry.name));
        if (typeof claim.hostname === 'string' && claim.hostname !== os.hostname()) { out.foreignClaims++; continue; }
        const normalized = { ...claim, version: 1 }, state = await ownerState(normalized, claim.applicationId);
        if (state === 'active') out.activeClaims++; else if (state === 'stale') out.staleClaims++; else out.ambiguousClaims++;
      } catch (_) { out.ambiguousClaims++; }
    }
  }
  const quarantine = path.join(root, 'quarantine');
  if (await safeDirectoryPath(quarantine)) {
    for (const entry of await fs.readdir(quarantine, { withFileTypes: true })) {
      const folder = path.join(quarantine, entry.name);
      if (entry.isFile() && entry.name.endsWith('.data')) { const st = await fs.lstat(folder); out.quarantinedArchives++; out.quarantineBytes += st.size; continue; }
      if (entry.name === 'metadata' && entry.isDirectory()) {
        for (const child of await fs.readdir(folder, { withFileTypes: true })) if (child.isFile() && child.name.endsWith('.data')) { const st = await fs.lstat(path.join(folder, child.name)); out.quarantinedMetadata++; out.quarantineBytes += st.size; }
        continue;
      }
      if (!entry.isDirectory() || entry.isSymbolicLink() || !await safeDirectoryPath(folder)) continue;
      for (const child of await fs.readdir(folder, { withFileTypes: true })) {
        if (!child.isFile() || child.isSymbolicLink()) continue;
        const st = await fs.lstat(path.join(folder, child.name));
        if (child.name.endsWith('.data')) out.quarantineBytes += st.size;
        if (child.name === 'original.data') out.preservedOriginalBytes += st.size;
        if (child.name === 'tail.data') out.quarantinedTails++;
      }
      try {
        const journal = path.join(folder, 'journal.jsonl'), h = await fs.open(journal, nativeFs.constants.O_RDONLY | nativeFs.constants.O_NOFOLLOW);
        let text; try { const st = await h.stat(); if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) || st.size > 131072) throw Error('unsafe'); text = await h.readFile('utf8'); } finally { await h.close(); }
        const steps = text.trim().split('\n').map(JSON.parse);
        if (!text.endsWith('\n') || steps.at(-1).state !== 'COMPLETED') out.interruptedRecoveryJournals++;
      } catch (_) { out.interruptedRecoveryJournals++; }
    }
  }
  out.recoveryRequired = out.incompleteTails + out.missingMetadata + out.invalidMetadata + out.interruptedRecoveryJournals + out.interruptedMetadataClaims + out.activeClaims + out.staleClaims + out.foreignClaims + out.ambiguousClaims;
  return out;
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
      try { const meta = await readEffectiveMetadata(file + '.meta.json'); await verifySegment(file, meta, { compressed: file.endsWith('.gz') }); }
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
  result.storageBudget = await inventory(root, { maxBytes: config.maxTotalBytes || null, reserveBytes: config.reservedFreeBytes });
  result.recovery = await recoveryInventory(root, files);
  result.limits = { maxFiles: configuredMaxFiles(), retentionDays: config.retentionDays, maxFileBytes: config.maxFileBytes, maxFileEvents: config.maxFileEvents };
  result.legacyContentsInspected = legacy;
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
if (require.main === module) main().catch(error => { process.stderr.write('logs:status: ' + String(error.message).replace(/[\x00-\x1f\x7f-\x9f]/gu, ' ') + '\n'); process.exitCode = 1; });
module.exports = { main };
