'use strict';
// Read-only planner. No path unlink: Node cannot condition deletion on inode.
const fs = require('node:fs/promises');
const path = require('node:path');
const { discover, configuredMaxFiles, safeDirectoryPath } = require('./log-timeline');
const { readEffectiveMetadata, sameMetadata } = require('./segment-archiver');
const { verifySegment } = require('./segment-integrity');
const { readOwner, ownerState } = require('./log-ownership');
async function exists(file) { try { await fs.lstat(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } }
async function cleanupPlan(root, { retentionDays, now = Date.now(), quotaPressure = false } = {}) {
  if (!Number.isSafeInteger(retentionDays) || retentionDays < 1 || !Number.isFinite(now)) throw TypeError('Invalid cleanup policy');
  const files = await discover(root, false, configuredMaxFiles(), { selectRepresentations: false });
  const candidates = [];
  for (const file of files) {
    const match = /^([A-Za-z]+)-v1-(\d{13})-([a-f0-9]{32})\.jsonl\.gz$/u.exec(path.basename(file));
    if (match && path.relative(root, file).split(path.sep)[0] === 'archive') candidates.push({ file, name: match[1], stamp: Number(match[2]), id: match[3] });
  }
  candidates.sort((a, b) => a.stamp - b.stamp || a.id.localeCompare(b.id) || a.file.localeCompare(b.file));
  const decisions = [];
  for (const item of candidates) {
    const decision = { segmentId: item.id, timestamp: item.stamp, expired: item.stamp < now - retentionDays * 86400000, quotaPressure: !!quotaPressure, verified: false, duplicateVerified: false, owner: 'unknown', action: 'retain', reason: '' };
    try {
      const meta = await readEffectiveMetadata(item.file + '.meta.json');
      if (meta.segmentId !== item.id || meta.state !== 'ARCHIVED' || meta.subsystem !== path.relative(path.join(root, 'archive'), path.dirname(item.file)).split(path.sep).join('.')) throw Error('IDENTITY_MISMATCH');
      await verifySegment(item.file, meta, { compressed: true }); decision.verified = true;
      const owners = path.join(root, '.owners');
      if (!await safeDirectoryPath(owners)) throw Error('OWNER_UNAVAILABLE');
      const owner = await readOwner(path.join(owners, meta.applicationId + '.owner'), meta.applicationId);
      decision.owner = await ownerState(owner.owner, meta.applicationId, owners);
      if (decision.owner !== 'stale') throw Error('OWNER_NOT_STALE');
      for (const claim of [meta.applicationId + '.recovery', meta.applicationId + '.recovery.resume', `${meta.applicationId}-${item.id}.metadata-claim`]) if (await exists(path.join(owners, claim))) throw Error('RECOVERY_CLAIM_PRESENT');
      if (await exists(path.join(root, 'quarantine', `${meta.applicationId}-${item.id}`))) throw Error('RECOVERY_ARTIFACT_PRESENT');
      if (!decision.expired && !quotaPressure) throw Error('RETENTION_NOT_EXPIRED');
      const raw = item.file.slice(0, -3);
      if (!await exists(raw)) throw Error('ONLY_VERIFIED_COPY');
      const rawMeta = await readEffectiveMetadata(raw + '.meta.json');
      if (!sameMetadata(meta, rawMeta)) throw Error('DUPLICATE_IDENTITY_MISMATCH');
      await verifySegment(raw, rawMeta); decision.duplicateVerified = true;
      // A path-based check then unlink can target a replacement. Always retain.
      decision.reason = 'INODE_CONDITIONAL_UNLINK_UNAVAILABLE';
    } catch (error) {
      const code = error.message || '';
      decision.reason = /^[A-Z][A-Z0-9_]{1,79}$/u.test(code) ? code : 'VALIDATION_FAILED';
    }
    decisions.push(decision);
  }
  return { policy: 'preserve', orderedBy: 'archive timestamp, segment id, path', scannedManagedArchives: candidates.length, decisions, deletionSupported: false };
}
module.exports = { cleanupPlan };
