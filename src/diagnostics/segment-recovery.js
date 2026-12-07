'use strict';
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { ownerState, readOwner, linuxIdentity, openRecoveryClaim } = require('./log-ownership');
const { recoverTail, resumeTail, hashFile } = require('./segment-tail-recovery');
const { readMetadata, syncDirectory, sameMetadata } = require('./segment-archiver');
const { describeActive, verifySegment, MAX_LINE_BYTES } = require('./segment-integrity');
const { safeDirectoryPath } = require('./log-timeline');
const { publishJson, publishBytes, readPublishedFile } = require('./atomic-publication');

async function makeSafeDirectory(dir) {
  const root = path.parse(dir).root; let current = root;
  for (const part of dir.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try { await fsp.mkdir(current, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const st = await fsp.lstat(current); if (!st.isDirectory() || st.isSymbolicLink()) throw Error('UNSAFE_ARCHIVE_DIR');
  }
  const st = await fsp.lstat(dir); if (st.mode & 0o077) throw Error('UNSAFE_ARCHIVE_DIR');
}

async function quarantineFile(directory, file, metadata, reasonCode, status) {
  // Copy instead of unlinking the original: Node cannot condition unlink on a
  // checked inode. A conflicting or changed source remains for inspection.
  const fingerprint = await hashFile(file);
  const folder = path.join(directory, 'quarantine'); await makeSafeDirectory(folder);
  const stem = metadata.segmentId + '-' + fingerprint.sha256, target = path.join(folder, stem + '.data'), reason = path.join(folder, stem + '.reason.json');
  let source, dest;
  try {
    source = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const st = await source.stat(); if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) || st.size !== fingerprint.bytes) throw Error('UNSAFE_TEMPORARY_FILE');
    try {
      dest = await fsp.open(target, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      const buffer = Buffer.alloc(65536); let position = 0;
      while (position < st.size) { const { bytesRead } = await source.read(buffer, 0, Math.min(buffer.length, st.size - position), position); if (!bytesRead) throw Error('SOURCE_CHANGED'); await dest.writeFile(buffer.subarray(0, bytesRead)); position += bytesRead; }
      await dest.sync(); await dest.close(); dest = null; await syncDirectory(folder);
    } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const preserved = await hashFile(target), current = await hashFile(file);
    if (preserved.sha256 !== fingerprint.sha256 || preserved.bytes !== fingerprint.bytes || current.sha256 !== fingerprint.sha256 || current.bytes !== fingerprint.bytes) throw Error('QUARANTINE_CONFLICT');
    await publishJson(reason, { version: 1, algorithmVersion: 'copy-preserve-v1', reason: reasonCode, segmentId: metadata.segmentId, applicationId: metadata.applicationId, sha256: fingerprint.sha256, bytes: fingerprint.bytes });
    status.quarantined++;
  } finally { if (dest) await dest.close(); if (source) await source.close(); }
}
async function resumeTemporary(directory, raw, metadata, status) {
  const folder = path.dirname(raw), base = path.basename(raw) + '.gz.', archive = raw + '.gz';
  const candidates = (await fsp.readdir(folder)).filter(name => name.startsWith(base) && /^[a-f0-9]{32}\.tmp$/u.test(name.slice(base.length)));
  for (const name of candidates) {
    const stage = path.join(folder, name), staged = await fsp.lstat(stage);
    if (!staged.isFile() || staged.isSymbolicLink() || (staged.mode & 0o077) || ![1, 2].includes(staged.nlink)) { status.inspectionRequired++; continue; }
    let archiveStat = null; try { archiveStat = await fsp.lstat(archive); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (staged.nlink === 2) {
      if (!archiveStat || !archiveStat.isFile() || archiveStat.ino !== staged.ino || archiveStat.dev !== staged.dev || archiveStat.nlink !== 2) { status.inspectionRequired++; continue; }
      await verifySegment(stage, metadata, { compressed: true, expectedLinks: 2 });
      const after = await fsp.lstat(stage); if (after.ino !== staged.ino || after.dev !== staged.dev || after.nlink !== 2) throw Error('TEMPORARY_REPLACED');
      await fsp.unlink(stage); await syncDirectory(folder); continue;
    }
    try { await verifySegment(stage, metadata, { compressed: true }); }
    catch (_) { await quarantineFile(directory, stage, metadata, 'CORRUPT_TEMPORARY_ARCHIVE', status); continue; }
    if (!archiveStat) {
      await fsp.link(stage, archive); await syncDirectory(folder);
      await fsp.unlink(stage); await syncDirectory(folder);
    } else {
      // A second verified temporary file may have been left by an interrupted
      // retry. Preserve it rather than guessing which operation owned it.
      status.inspectionRequired++;
    }
  }
}

async function preserveInvalidMetadata(directory, file, segmentId, reason, status) {
  const bytes = await readPublishedFile(file);
  const checksum = crypto.createHash('sha256').update(bytes).digest('hex');
  const folder = path.join(directory, 'quarantine', 'metadata'); await makeSafeDirectory(folder);
  const stem = segmentId + '-' + checksum, data = path.join(folder, stem + '.data'), report = path.join(folder, stem + '.reason.json');
  const originalPath = path.relative(directory, file), operationId = crypto.createHash('sha256').update(originalPath + ':' + checksum).digest('hex').slice(0, 32);
  await publishBytes(data, bytes);
  try {
    const previous = JSON.parse(await readPublishedFile(report));
    if (previous.originalSha256 !== checksum || previous.originalPath !== originalPath || previous.operationId !== operationId) throw Error('QUARANTINE_CONFLICT');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await publishJson(report, { version: 1, algorithmVersion: 'sidecar-preservation-v1', operationId, segmentId, originalPath, originalSha256: checksum, byteCount: bytes.length, reason, detectedAt: new Date().toISOString(), reconstructionSucceeded: false, authoritativeRepresentation: null });
  }
  status.quarantined++;
}

// A v1 sidecar's original seal time is not present in event records. Publish a
// distinct reconstructed manifest with an explicit unknown seal time instead
// of fabricating it or overwriting an invalid sidecar. The source is retained.
async function reconstructMissingSealed({ raw, segmentId, subsystem, ownerDirectory, status, faultHook }) {
  const alternative = raw + '.meta.json.reconstructed.json';
  try {
    const old = await readMetadata(alternative);
    if (old.state !== 'RECOVERED' || old.segmentId !== segmentId || old.subsystem !== subsystem) throw Error('RECONSTRUCTED_METADATA_CONFLICT');
    await verifySegment(raw, old); status.inspectionRequired++; return;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  // Do not guess between an archive and a raw source with absent metadata.
  try { await fsp.lstat(raw + '.gz'); throw Error('RECONSTRUCTION_AMBIGUOUS_ARCHIVE'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const source = await fsp.open(raw, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let claim;
  try {
    const st = await source.stat();
    if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077)) throw Error('UNSAFE_SEGMENT_FILE');
    const buffer = Buffer.alloc(MAX_LINE_BYTES + 1), read = await source.read(buffer, 0, buffer.length, 0), newline = buffer.subarray(0, read.bytesRead).indexOf(10);
    if (newline <= 0 || newline > MAX_LINE_BYTES) throw Error('INSUFFICIENT_RECORD_EVIDENCE');
    let first; try { first = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, newline))); } catch (_) { throw Error('INSUFFICIENT_RECORD_EVIDENCE'); }
    if (!first || first.segmentId !== segmentId || first.subsystem !== subsystem || !/^[a-f0-9]{32}$/u.test(first.applicationId || '')) throw Error('INSUFFICIENT_RECORD_EVIDENCE');
    const applicationId = first.applicationId, ownerFile = path.join(ownerDirectory, applicationId + '.owner');
    const owner = await readOwner(ownerFile, applicationId);
    if (await ownerState(owner.owner, applicationId, ownerDirectory) !== 'stale') throw Error('RECONSTRUCTION_OWNER_UNCERTAIN');
    const identity = await linuxIdentity(process.pid); if (!identity || identity.missing) throw Error('RECOVERY_PROCESS_IDENTITY_UNKNOWN');
    const claimPath = path.join(ownerDirectory, `${applicationId}-${segmentId}.metadata-claim`);
    try { claim = await fsp.open(claimPath, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600); }
    catch (error) { if (error.code === 'EEXIST') throw Error('RECONSTRUCTION_CLAIM_EXISTS'); throw error; }
    const token = crypto.randomBytes(16).toString('hex');
    await claim.writeFile(JSON.stringify({ version: 1, applicationId, segmentId, token, pid: process.pid, hostname: require('node:os').hostname(), boot: identity.boot, startTicks: identity.startTicks, sourceDevice: st.dev, sourceInode: st.ino, sourceBytes: st.size, algorithmVersion: 'sealed-jsonl-v1' }) + '\n');
    await claim.sync(); await syncDirectory(ownerDirectory); faultHook('reconstruct_claimed');
    const described = await describeActive(raw, { segmentId, applicationId, subsystem, sealedAt: new Date().toISOString() });
    const current = await fsp.lstat(raw), after = await source.stat(), ownerAgain = await readOwner(ownerFile, applicationId), cs = await claim.stat(), cp = await fsp.lstat(claimPath);
    if (current.dev !== st.dev || current.ino !== st.ino || after.dev !== st.dev || after.ino !== st.ino || after.size !== st.size || after.mtimeMs !== st.mtimeMs || after.ctimeMs !== st.ctimeMs || cs.dev !== cp.dev || cs.ino !== cp.ino || cs.nlink !== 1 || ownerAgain.dev !== owner.dev || ownerAgain.ino !== owner.ino || ownerAgain.owner.token !== owner.owner.token || await ownerState(ownerAgain.owner, applicationId, ownerDirectory) !== 'stale') throw Error('RECONSTRUCTION_OWNERSHIP_CHANGED');
    const operationId = crypto.createHash('sha256').update('sealed-jsonl-v1:' + applicationId + ':' + segmentId + ':' + described.sha256).digest('hex').slice(0, 32);
    const metadata = { ...described, sealedAt: null, state: 'RECOVERED', reconstruction: { version: 1, algorithmVersion: 'sealed-jsonl-v1', operationId, lastTimestamp: described.lastTimestamp, originalSealTime: 'unknown' } };
    await verifySegment(raw, metadata); faultHook('reconstruct_validated');
    await publishJson(alternative, metadata, { faultHook, point: 'reconstruct_metadata' });
    await verifySegment(raw, await readMetadata(alternative));
    status.reconstructed = (status.reconstructed || 0) + 1;
    status.inspectionRequired++;
    // A completed claim is retained: path-based unlink cannot be conditional on inode.
  } finally { if (claim) await claim.close(); await source.close(); }
}

// Conservative recovery: only files with authenticated local owner metadata
// and an immutable manifest can be queued. Ambiguous cases are reported and
// retained intact. Legacy directories and files are never touched.
async function recoverSealed({ directory, files, ownerDirectory, archiver, status, faultHook = () => {} }) {
  for (const [name, relative] of Object.entries(files)) {
    const folder = path.join(directory, 'archive', relative);
    try { if (!await safeDirectoryPath(folder)) continue; }
    catch (_) { status.inspectionRequired++; continue; }
    const expression = new RegExp('^' + name + '-v1-\\d{13}-([a-f0-9]{32})\\.jsonl$', 'u');
    for (const entry of await fsp.readdir(folder, { withFileTypes: true })) {
      const match = expression.exec(entry.name);
      if (!match) continue;
      if (!entry.isFile() || entry.isSymbolicLink()) { status.inspectionRequired++; continue; }
      const raw = path.join(folder, entry.name); let metadata, owner, observed;
      try {
        metadata = await readMetadata(raw + '.meta.json');
        if (metadata.segmentId !== match[1] || metadata.subsystem !== relative.replaceAll('/', '.') || metadata.state !== 'SEALED') throw Error('BAD_METADATA');
        observed = await readOwner(path.join(ownerDirectory, metadata.applicationId + '.owner'), metadata.applicationId); owner = observed.owner;
      } catch (error) {
        if (error.code === 'ENOENT') {
          try { await reconstructMissingSealed({ raw, segmentId: match[1], subsystem: relative.replaceAll('/', '.'), ownerDirectory, status, faultHook }); }
          catch (_) { status.inspectionRequired++; }
        } else {
          status.inspectionRequired++;
          try { await preserveInvalidMetadata(directory, raw + '.meta.json', match[1], 'INVALID_OR_UNSUPPORTED_METADATA', status); } catch (_) {}
        }
        continue;
      }
      const state = await ownerState(owner, metadata.applicationId, ownerDirectory);
      if (state === 'active') { status.activeOwners++; continue; }
      if (state !== 'stale') { status.inspectionRequired++; continue; }
      const claim = path.join(ownerDirectory, metadata.applicationId + '.recovery'); let lock;
      try { lock = await fsp.open(claim, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600); }
      catch (error) { if (error.code === 'EEXIST') { status.inspectionRequired++; continue; } throw error; }
      let lockStat;
      try {
        lockStat = await lock.stat();
        await lock.writeFile(JSON.stringify({ version: 1, owner: process.pid }) + '\n'); await lock.sync();
        const current = await readOwner(path.join(ownerDirectory, metadata.applicationId + '.owner'), metadata.applicationId);
        if (current.dev !== observed.dev || current.ino !== observed.ino || current.owner.token !== owner.token || await ownerState(current.owner, metadata.applicationId, ownerDirectory) !== 'stale') { status.inspectionRequired++; continue; }
        try { await verifySegment(raw, metadata); }
        catch (_) {
          status.inspectionRequired++;
          try { await preserveInvalidMetadata(directory, raw + '.meta.json', match[1], 'METADATA_OR_SOURCE_INTEGRITY_MISMATCH', status); } catch (_) {}
          continue;
        }
        await resumeTemporary(directory, raw, metadata, status);
        // A corrupt archive must not prevent the intact sealed source from
        // being recovered. Preserve the bad bytes and a fixed reason first.
        const archive = raw + '.gz'; let archiveExists = false;
        try { await fsp.lstat(archive); archiveExists = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (archiveExists) {
          try { await verifySegment(archive, metadata, { compressed: true }); }
          catch (_) {
            await verifySegment(raw, metadata);
            await quarantineFile(directory, archive, metadata, 'CORRUPT_ARCHIVE', status);
            status.inspectionRequired++; continue;
          }
          try {
            const archiveMeta = await readMetadata(archive + '.meta.json');
            if (!sameMetadata(archiveMeta, metadata)) throw Error('ARCHIVE_METADATA_CONFLICT');
            status.retainedDuplicates = (status.retainedDuplicates || 0) + 1;
            continue;
          } catch (error) { if (error.code !== 'ENOENT') { status.inspectionRequired++; continue; } }
        }
        const job = archiver.enqueue({ source: raw, archive: raw + '.gz', metadata, retainSource: true }, () => { status.failed++; });
        if (!job) { status.backlog++; continue; }
        const success = await job; if (success) status.recovered++;
        // Delete only our own claim, never a replacement installed by another process.
        const currentLock = await fsp.lstat(claim);
        if (currentLock.dev !== lockStat.dev || currentLock.ino !== lockStat.ino || !currentLock.isFile() || currentLock.nlink !== 1) { status.inspectionRequired++; continue; }
      } finally {
        await lock.close();
        // Recheck before unlink; any uncertainty is preserved for inspection.
        try { const st = await fsp.lstat(claim); if (lockStat && st.isFile() && st.nlink === 1 && st.dev === lockStat.dev && st.ino === lockStat.ino) await fsp.unlink(claim); else status.inspectionRequired++; }
        catch (_) { status.inspectionRequired++; }
      }
    }
    // Sidecars can be left before a seal is published or after external
    // replacement. Do not quietly discard them or mistake them for legacy.
    const orphanPattern = new RegExp('^' + name + '-v1-\\d{13}-[a-f0-9]{32}\\.jsonl\\.meta\\.json$', 'u');
    for (const entry of await fsp.readdir(folder, { withFileTypes: true })) {
      if (!orphanPattern.test(entry.name)) continue;
      const metadataPath = path.join(folder, entry.name), raw = metadataPath.slice(0, -'.meta.json'.length);
      let exists = false;
      for (const candidate of [raw, raw + '.gz']) {
        try { await fsp.lstat(candidate); exists = true; break; } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      if (exists) continue;
      try {
        const metadata = await readMetadata(metadataPath);
        try {
          const retired = await readMetadata(raw + '.retired.json');
          if (retired.state === 'RETIRED' && sameMetadata(retired, metadata)) continue;
        } catch (_) {}
        const observed = await readOwner(path.join(ownerDirectory, metadata.applicationId + '.owner'), metadata.applicationId);
        if (await ownerState(observed.owner, metadata.applicationId, ownerDirectory) === 'active') continue;
      } catch (_) {}
      status.inspectionRequired++;
    }
  }
}
async function recoverActive({ directory, files, ownerDirectory, archiver, status, faultHook = () => {} }) {
  for (const [name, relative] of Object.entries(files)) {
    const folder = path.join(directory, relative);
    try { if (!await safeDirectoryPath(folder)) continue; }
    catch (_) { status.inspectionRequired++; continue; }
    const expression = new RegExp('^' + name + '-([a-f0-9]{32})-([a-f0-9]{32})\\.jsonl$', 'u');
    for (const entry of await fsp.readdir(folder, { withFileTypes: true })) {
      const match = expression.exec(entry.name); if (!match) continue;
      if (!entry.isFile() || entry.isSymbolicLink()) { status.inspectionRequired++; continue; }
      const applicationId = match[1], segmentId = match[2], file = path.join(folder, entry.name);
      let observed;
      try { observed = await readOwner(path.join(ownerDirectory, applicationId + '.owner'), applicationId); }
      catch (_) { status.inspectionRequired++; continue; }
      const state = await ownerState(observed.owner, applicationId, ownerDirectory);
      if (state === 'active') { status.activeOwners++; continue; }
      if (state !== 'stale') { status.inspectionRequired++; continue; }
      const claim = path.join(ownerDirectory, applicationId + '.recovery'); let lock, lockStat;
      try { lock = await fsp.open(claim, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600); }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        let oldClaim;
        try {
          oldClaim = await openRecoveryClaim(claim, applicationId, segmentId);
          if (await ownerState({ ...oldClaim.claim, version: 1 }, applicationId) !== 'stale') throw Error('RECOVERY_CLAIM_NOT_STALE');
          const archiveDir = path.join(directory, 'archive', relative); await makeSafeDirectory(archiveDir);
          const resumed = await resumeTail({ directory, source: file, archiveDir, name, applicationId, segmentId, subsystem: relative.replaceAll('/', '.'), ownerDirectory, originalOwner: observed, oldClaim, faultHook });
          if (!resumed.already) status.recovered++;
        } catch (_) {}
        finally { if (oldClaim) await oldClaim.handle.close(); }
        status.inspectionRequired++; continue;
      }
      try {
        lockStat = await lock.stat(); const identity = await linuxIdentity(process.pid);
        if (!identity || identity.missing) throw Error('RECOVERY_PROCESS_IDENTITY_UNKNOWN');
        const claimant = { version: 2, owner: process.pid, pid: process.pid, hostname: require('node:os').hostname(), boot: identity.boot, startTicks: identity.startTicks, token: crypto.randomBytes(16).toString('hex'), applicationId, segmentId };
        const claimBytes = Buffer.from(JSON.stringify(claimant) + '\n');
        await lock.writeFile(claimBytes); await lock.sync(); await syncDirectory(ownerDirectory);
        const current = await readOwner(path.join(ownerDirectory, applicationId + '.owner'), applicationId);
        if (current.dev !== observed.dev || current.ino !== observed.ino || current.owner.token !== observed.owner.token || await ownerState(current.owner, applicationId, ownerDirectory) !== 'stale') { status.inspectionRequired++; continue; }
        const archiveDir = path.join(directory, 'archive', relative);
        await makeSafeDirectory(archiveDir);
        const activeStat = await fsp.lstat(file);
        if (activeStat.nlink === 2) {
          // A crash between link publication and unlink leaves the exact same
          // inode at both names. Require one matching manifest and inode before
          // finishing that interrupted seal.
          const candidates = (await fsp.readdir(archiveDir)).filter(n => new RegExp('^' + name + '-v1-\\d{13}-' + segmentId + '\\.jsonl$', 'u').test(n));
          if (candidates.length !== 1) throw Error('AMBIGUOUS_LINKED_SEGMENT');
          const linked = path.join(archiveDir, candidates[0]), linkedStat = await fsp.lstat(linked);
          if (!linkedStat.isFile() || linkedStat.nlink !== 2 || linkedStat.dev !== activeStat.dev || linkedStat.ino !== activeStat.ino) throw Error('AMBIGUOUS_LINKED_SEGMENT');
          const meta = await readMetadata(linked + '.meta.json');
          if (meta.applicationId !== applicationId || meta.segmentId !== segmentId || meta.subsystem !== relative.replaceAll('/', '.')) throw Error('SEGMENT_IDENTITY_MISMATCH');
          await verifySegment(linked, meta, { expectedLinks: 2 });
          const currentActive = await fsp.lstat(file);
          if (currentActive.dev !== activeStat.dev || currentActive.ino !== activeStat.ino || currentActive.nlink !== 2) throw Error('SEGMENT_REPLACED');
          await fsp.unlink(file); await syncDirectory(folder);
          const job = archiver.enqueue({ source: linked, archive: linked + '.gz', metadata: meta, retainSource: true }, () => { status.failed++; });
          if (!job) status.backlog++; else if (await job) status.recovered++;
          continue;
        }
        let metadata;
        try { metadata = await describeActive(file, { segmentId, applicationId, subsystem: relative.replaceAll('/', '.'), sealedAt: new Date().toISOString() }); }
        catch (error) {
          if (!['SEGMENT_PARTIAL_LINE', 'SEGMENT_LINE_TOO_LONG'].includes(error.message)) throw error;
          const assertOwnership = async () => {
            const held = await lock.stat(), currentClaim = await fsp.lstat(claim);
            if (!currentClaim.isFile() || currentClaim.nlink !== 1 || held.dev !== currentClaim.dev || held.ino !== currentClaim.ino || held.size !== claimBytes.length) throw Error('RECOVERY_CLAIM_REPLACED');
            const contents = Buffer.alloc(claimBytes.length); const read = await lock.read(contents, 0, contents.length, 0);
            if (read.bytesRead !== contents.length || !contents.equals(claimBytes)) throw Error('RECOVERY_CLAIM_REPLACED');
            const currentOwner = await readOwner(path.join(ownerDirectory, applicationId + '.owner'), applicationId);
            if (currentOwner.dev !== observed.dev || currentOwner.ino !== observed.ino || currentOwner.owner.token !== observed.owner.token || await ownerState(currentOwner.owner, applicationId, ownerDirectory) !== 'stale') throw Error('RECOVERY_OWNER_CHANGED');
          };
          const result = await recoverTail({ directory, source: file, archiveDir, name, applicationId, segmentId, subsystem: relative.replaceAll('/', '.'), owner: observed.owner, claimant, assertOwnership, faultHook });
          if (!result.already) { status.recovered++; status.quarantined++; }
          // The incomplete event is not recovered, and the original remains for inspection.
          status.inspectionRequired++;
          continue;
        }
        const raw = path.join(archiveDir, `${name}-v1-${Date.now()}-${segmentId}.jsonl`);
        await publishJson(raw + '.meta.json', { ...metadata, recoveryVersion: 1, recoveryAlgorithm: 'complete-active-v1' }, { faultHook, point: 'active_recovery_metadata' });
        await fsp.link(file, raw); await syncDirectory(archiveDir);
        await fsp.unlink(file); await syncDirectory(folder);
        const job = archiver.enqueue({ source: raw, archive: raw + '.gz', metadata, retainSource: true }, () => { status.failed++; });
        if (!job) status.backlog++; else if (await job) status.recovered++;
      } catch (_) { status.inspectionRequired++; }
      finally {
        await lock.close();
        try { const st = await fsp.lstat(claim); if (lockStat && st.isFile() && st.nlink === 1 && st.dev === lockStat.dev && st.ino === lockStat.ino) await fsp.unlink(claim); else status.inspectionRequired++; }
        catch (_) { status.inspectionRequired++; }
      }
    }
  }
}
module.exports = { recoverSealed, recoverActive };
