'use strict';
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { ownerState, readOwner, linuxIdentity } = require('./log-ownership');
const { recoverTail } = require('./segment-tail-recovery');
const { readMetadata, syncDirectory, sameMetadata } = require('./segment-archiver');
const { describeActive, verifySegment } = require('./segment-integrity');
const { safeDirectoryPath } = require('./log-timeline');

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
  const before = await fsp.lstat(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || (before.mode & 0o077)) throw Error('UNSAFE_TEMPORARY_FILE');
  const folder = path.join(directory, 'quarantine'); await makeSafeDirectory(folder);
  const stem = metadata.segmentId + '-' + crypto.randomBytes(16).toString('hex');
  const target = path.join(folder, stem + '.data'), reason = path.join(folder, stem + '.reason.json');
  const h = await fsp.open(reason, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { await h.writeFile(JSON.stringify({ reason: reasonCode, segmentId: metadata.segmentId, applicationId: metadata.applicationId }) + '\n'); await h.sync(); } finally { await h.close(); }
  await syncDirectory(folder); await fsp.link(file, target); await syncDirectory(folder);
  const current = await fsp.lstat(file);
  if (current.dev !== before.dev || current.ino !== before.ino || current.nlink !== 2) throw Error('TEMPORARY_REPLACED');
  await fsp.unlink(file); await syncDirectory(path.dirname(file)); status.quarantined++;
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

// Conservative recovery: only files with authenticated local owner metadata
// and an immutable manifest can be queued. Ambiguous cases are reported and
// retained intact. Legacy directories and files are never touched.
async function recoverSealed({ directory, files, ownerDirectory, archiver, status }) {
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
      } catch (_) { status.inspectionRequired++; continue; }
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
          }
        }
        const job = archiver.enqueue({ source: raw, archive: raw + '.gz', metadata }, () => { status.failed++; });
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
      catch (error) { if (error.code === 'EEXIST') { status.inspectionRequired++; continue; } throw error; }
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
          const job = archiver.enqueue({ source: linked, archive: linked + '.gz', metadata: meta }, () => { status.failed++; });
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
        const metadataHandle = await fsp.open(raw + '.meta.json', fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
        try { await metadataHandle.writeFile(JSON.stringify(metadata) + '\n'); await metadataHandle.sync(); } finally { await metadataHandle.close(); }
        await syncDirectory(archiveDir);
        await fsp.link(file, raw); await syncDirectory(archiveDir);
        await fsp.unlink(file); await syncDirectory(folder);
        const job = archiver.enqueue({ source: raw, archive: raw + '.gz', metadata }, () => { status.failed++; });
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
