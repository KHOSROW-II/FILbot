#!/usr/bin/env node
'use strict';
// Offline disk inventory only. Runtime queue/drop/error counters belong to the
// live process and cannot honestly be inferred by this separate CLI.
const fs = require('node:fs/promises');
const { discover } = require('../src/diagnostics/log-timeline');
async function main(args = process.argv.slice(2)) {
  if (args.includes('--help')) { process.stdout.write('Usage: npm run logs:status -- [--root DIRECTORY] [--include-legacy]\nReports on-disk files; live queue and failure state are not available offline.\n'); return; }
  let root = process.env.FILBOT_LOG_ROOT || './logs', legacy = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--include-legacy') legacy = true;
    else if (args[i] === '--root' && args[i + 1] && !args[i + 1].startsWith('--')) root = args[++i];
    else throw Error('Unknown or incomplete argument: ' + args[i]);
  }
  const files = await discover(root, legacy); const result = { activeFiles: 0, archivedFiles: 0, activeBytes: 0, archiveBytes: 0 };
  for (const file of files) { const st = await fs.lstat(file); if (!st.isFile() || st.isSymbolicLink()) continue; const archive = file.endsWith('.gz'); result[archive ? 'archivedFiles' : 'activeFiles']++; result[archive ? 'archiveBytes' : 'activeBytes'] += st.size; }
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
if (require.main === module) main().catch(error => { process.stderr.write('logs:status: ' + String(error.message).replace(/[\x00-\x1f\x7f-\x9f]/gu, ' ') + '\n'); process.exitCode = 1; });
module.exports = { main };
