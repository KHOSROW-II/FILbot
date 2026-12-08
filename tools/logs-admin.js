#!/usr/bin/env node
'use strict';
const path = require('node:path');
const { safeDirectoryPath, discover, configuredMaxFiles } = require('../src/diagnostics/log-timeline');
const { FILES } = require('../src/diagnostics/structured-logger');
const { readEffectiveMetadata, createArchiver } = require('../src/diagnostics/segment-archiver');
const { verifySegment, describeActive } = require('../src/diagnostics/segment-integrity');
const { readRecovery, verifyRecovered } = require('../src/diagnostics/segment-tail-recovery');
const { recoverActive, recoverSealed } = require('../src/diagnostics/segment-recovery');
const { loggingConfig } = require('../src/diagnostics/logging-config');
const { inventory } = require('../src/diagnostics/log-storage-budget');
const { cleanupPlan } = require('../src/diagnostics/log-cleanup-plan');
const { createStorageCoordinator } = require('../src/diagnostics/storage-coordinator');
function parse(args) {
  const opts = { root: loggingConfig().directory, apply: false, dryRun: false, help: false }; let seenRoot = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--help') opts.help = true;
    else if (args[i] === '--json') {} // JSON is always used
    else if (args[i] === '--apply' && !opts.apply && !opts.dryRun) opts.apply = true;
    else if (args[i] === '--dry-run' && !opts.dryRun && !opts.apply) opts.dryRun = true;
    else if (args[i] === '--root' && !seenRoot && args[i+1] && !args[i+1].startsWith('--')) { opts.root = path.resolve(args[++i]); seenRoot = true; }
    else throw Error('Unknown or incomplete argument: ' + args[i]);
  }
  return opts;
}
async function main(command, args = process.argv.slice(2)) {
  const options = parse(args);
  if (!['verify', 'recover', 'cleanup'].includes(command)) throw Error('Invalid command');
  if (options.help) { process.stdout.write(`Usage: npm run logs:${command} -- [--root DIRECTORY] [--json]${command !== 'verify' ? ' [--dry-run | --apply]' : ''}\n` + (command === 'recover' ? 'Without --apply, reports only. Apply uses the existing conservative startup recovery.\n' : command === 'cleanup' ? 'Dry run by default; --apply cannot delete safely and exits nonzero.\n' : 'Verifies supported managed active, recovered, sealed and archived files without modifying files.\n')); return 0; }
  if (command === 'verify' && (options.apply || options.dryRun)) throw Error('--apply and --dry-run are not valid for verify');
  const root = path.resolve(options.root);
  if (!await safeDirectoryPath(root)) { process.stdout.write(JSON.stringify({ command, root, missing: true, modified: false }) + '\n'); return options.apply ? 2 : 0; }
  if (command === 'cleanup') {
    const config = loggingConfig(), usage = await inventory(root, { maxBytes: config.maxTotalBytes || null, reserveBytes: config.reservedFreeBytes });
    const plan = await cleanupPlan(root, { retentionDays: config.retentionDays, quotaPressure: (usage.overageBytes || 0) > 0 || (usage.availableBytes !== null && usage.availableBytes < usage.reserveBytes) });
    process.stdout.write(JSON.stringify({ command, applied: false, deletionSupported: false, usage, plan }) + '\n');
    return usage.complete && !options.apply ? 0 : 2;
  }
  if (command === 'verify') {
    const files = await discover(root, false, configuredMaxFiles(), { selectRepresentations: false });
    const discovered = new Set(files);
    let verified = 0, verifiedActive = 0, verifiedRecovered = 0, failed = 0, unmanaged = 0;
    for (const file of files) {
      const basename = path.basename(file);
      const sealed = /^([a-zA-Z]+)-v1-\d{13}-([a-f0-9]{32})\.jsonl(?:\.gz)?$/u.exec(basename);
      const active = /^([a-zA-Z]+)-([a-f0-9]{32})-([a-f0-9]{32})\.jsonl$/u.exec(basename);
      const recovered = /^([a-zA-Z]+)-recovered-([a-f0-9]{32})-([a-f0-9]{32})\.jsonl$/u.exec(basename);
      if (!sealed && !active && !recovered) { unmanaged++; continue; }
      try {
        if (sealed) {
          const meta = await readEffectiveMetadata(file + '.meta.json');
          if (!Object.hasOwn(FILES, sealed[1]) || path.relative(root, path.dirname(file)) !== path.join('archive', FILES[sealed[1]]) ||
              meta.segmentId !== sealed[2] || meta.subsystem !== FILES[sealed[1]].replaceAll('/', '.') ||
              (file.endsWith('.gz') ? meta.state !== 'ARCHIVED' : !['SEALED', 'RECOVERED'].includes(meta.state))) throw Error('SEGMENT_IDENTITY_MISMATCH');
          await verifySegment(file, meta, { compressed: file.endsWith('.gz') }); verified++;
        } else if (active) {
          if (!Object.hasOwn(FILES, active[1]) || path.relative(root, path.dirname(file)) !== FILES[active[1]]) throw Error('SEGMENT_PATH_MISMATCH');
          await describeActive(file, { applicationId: active[2], segmentId: active[3], subsystem: FILES[active[1]].replaceAll('/', '.'), sealedAt: new Date().toISOString() }); verifiedActive++;
        } else {
          if (!Object.hasOwn(FILES, recovered[1]) || path.relative(root, path.dirname(file)) !== path.join('archive', FILES[recovered[1]])) throw Error('SEGMENT_PATH_MISMATCH');
          const descriptor = await readRecovery(file + '.recovery.json');
          const original = path.resolve(root, descriptor.source || '');
          if (!original.startsWith(root + path.sep) || !discovered.has(original)) throw Error('RECOVERY_SOURCE_MISSING');
          await verifyRecovered(file, original, recovered[3], recovered[2]); verifiedRecovered++;
        }
      } catch (_) { failed++; }
    }
    process.stdout.write(JSON.stringify({ command, verified, verifiedActive, verifiedRecovered, failed, unmanaged, scope: 'supported managed active, recovered, sealed and gzip files; not a snapshot', modified: false }) + '\n'); return failed ? 2 : 0;
  }
  const config = loggingConfig();
  if (options.apply && (config.maxTotalBytes || config.reservedFreeBytes)) throw Error('Configured log budget cannot be enforced safely; recovery apply refused');
  const owners = path.join(root, '.owners');
  if (!options.apply || !await safeDirectoryPath(owners)) {
    const usage = await inventory(root); process.stdout.write(JSON.stringify({ command, applied: false, ownerDirectoryPresent: await safeDirectoryPath(owners), usage }) + '\n'); return options.apply ? 2 : 0;
  }
  // This serializes explicit admin recovery against other participating admin
  // recoveries only. Logger startup and archive jobs are not yet participants;
  // the pre-existing per-segment claims remain essential and are not replaced.
  const coordinator = createStorageCoordinator(root);
  let acquired = false;
  try {
    await coordinator.ready; await coordinator.acquire('admin_recovery', 'recovery'); acquired = true;
    const status = { recovered: 0, activeOwners: 0, failed: 0, backlog: 0, quarantined: 0, inspectionRequired: 0 };
    const archiver = createArchiver();
    try {
      await recoverActive({ directory: root, files: FILES, ownerDirectory: owners, archiver, status });
      await recoverSealed({ directory: root, files: FILES, ownerDirectory: owners, archiver, status });
    } finally { await archiver.flush(); }
    process.stdout.write(JSON.stringify({ command, applied: true, status, compression: archiver.status(), coordination: 'admin-recovery-only' }) + '\n'); return status.failed || status.backlog || status.inspectionRequired || archiver.status().failed ? 2 : 0;
  } finally {
    try { if (acquired) await coordinator.releaseLease('admin_recovery'); }
    finally { await coordinator.close(); }
  }
}
if (require.main === module) main(process.argv[2], process.argv.slice(3)).then(code => { process.exitCode = code; }, e => { process.stderr.write('logs: ' + String(e.message).replace(/[\x00-\x1f\x7f-\x9f]/gu, ' ') + '\n'); process.exitCode = 2; });
module.exports = { main, parse };
