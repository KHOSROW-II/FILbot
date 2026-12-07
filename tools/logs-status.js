#!/usr/bin/env node
'use strict';
// Offline inventory only: live queue and error state belongs to the running bot.
const fs = require('node:fs/promises');
const path = require('node:path');
const { discover, configuredMaxFiles } = require('../src/diagnostics/log-timeline');
const { loggingConfig } = require('../src/diagnostics/logging-config');
async function main(args = process.argv.slice(2)) {
  if (args.includes('--help')) { process.stdout.write('Usage: npm run logs:status -- [--root DIRECTORY] [--include-legacy]\nReports on-disk files; live queue and failure state are available in the local dashboard.\n'); return; }
  const config = loggingConfig(); let root = config.directory, legacy = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--include-legacy') legacy = true;
    else if (args[i] === '--root' && args[i + 1] && !args[i + 1].startsWith('--')) root = args[++i];
    else throw Error('Unknown or incomplete argument: ' + args[i]);
  }
  root = path.resolve(root);
  const files = await discover(root, legacy, configuredMaxFiles());
  const result = { activeFiles: 0, archivedFiles: 0, activeBytes: 0, archiveBytes: 0, totalBytes: 0,
    oldestArchive: null, newestArchive: null, expiredArchives: 0, subsystems: {} };
  for (const file of files) {
    const st = await fs.lstat(file); if (!st.isFile() || st.isSymbolicLink()) continue;
    const archive = file.endsWith('.gz'), parts = path.relative(root, file).split(path.sep);
    if (parts[0] === 'archive') parts.shift();
    const subsystem = parts.length > 1 ? parts.slice(0, -1).join('.') : 'legacy';
    const bucket = result.subsystems[subsystem] ||= { activeFiles: 0, archivedFiles: 0, activeBytes: 0, archiveBytes: 0 };
    for (const dest of [result, bucket]) { dest[archive ? 'archivedFiles' : 'activeFiles']++; dest[archive ? 'archiveBytes' : 'activeBytes'] += st.size; }
    if (archive) {
      const date = new Date(st.mtimeMs).toISOString();
      if (!result.oldestArchive || date < result.oldestArchive) result.oldestArchive = date;
      if (!result.newestArchive || date > result.newestArchive) result.newestArchive = date;
      const managed = /^[A-Za-z]+-(\d{13})-[a-f0-9]{32}\.jsonl\.gz$/u.exec(path.basename(file));
      if (managed && Number(managed[1]) < Date.now() - config.retentionDays * 86400000) result.expiredArchives++;
    }
  }
  result.totalBytes = result.activeBytes + result.archiveBytes;
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
if (require.main === module) main().catch(error => { process.stderr.write('logs:status: ' + String(error.message).replace(/[\x00-\x1f\x7f-\x9f]/gu, ' ') + '\n'); process.exitCode = 1; });
module.exports = { main };
