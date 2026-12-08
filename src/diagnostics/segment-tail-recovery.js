'use strict';

// Partial-tail recovery never removes or alters the source. Artifacts and the
// append-only journal are exclusively created; an interrupted operation is
// retained for inspection rather than automatically claiming its old lock.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { describeActive, verifySegment, MAX_SEGMENT_BYTES } = require('./segment-integrity');
const { readMetadata, syncDirectory } = require('./segment-archiver');
const { safeDirectoryPath } = require('./log-timeline');
const { linuxIdentity, ownerState, readOwner } = require('./log-ownership');
const { publishJson, readPublishedFile } = require('./atomic-publication');

const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW;
async function openNew(file) { return fsp.open(file, flags, 0o600); }
async function hashFile(file) {
  if (!await safeDirectoryPath(path.dirname(file))) throw Error('UNSAFE_SOURCE_DIRECTORY');
  const h = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); let stream;
  try {
    const before = await h.stat();
    if (!before.isFile() || before.nlink !== 1 || (before.mode & 0o077) || before.size > MAX_SEGMENT_BYTES) throw Error('UNSAFE_SOURCE');
    const hash = crypto.createHash('sha256'); let bytes = 0;
    stream = h.createReadStream({ autoClose: false, highWaterMark: 65536 });
    for await (const chunk of stream) { bytes += chunk.length; if (bytes > MAX_SEGMENT_BYTES) throw Error('SEGMENT_SIZE_MISMATCH'); hash.update(chunk); }
    const after = await h.stat();
    if (after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || bytes !== before.size) throw Error('SOURCE_CHANGED');
    return { sha256: hash.digest('hex'), bytes };
  } finally { if (stream) stream.destroy(); await h.close(); }
}
async function copyRange(source, destination, start, length) {
  const out = await openNew(destination), buffer = Buffer.alloc(65536), hash = crypto.createHash('sha256');
  try {
    let position = start, remaining = length;
    while (remaining) {
      const { bytesRead } = await source.read(buffer, 0, Math.min(buffer.length, remaining), position);
      if (!bytesRead) throw Error('SOURCE_CHANGED');
      const piece = buffer.subarray(0, bytesRead); hash.update(piece); await out.writeFile(piece);
      position += bytesRead; remaining -= bytesRead;
    }
    await out.sync();
  } finally { await out.close(); }
  await syncDirectory(path.dirname(destination));
  return hash.digest('hex');
}
async function readRecovery(file) {
  const data = JSON.parse(await readPublishedFile(file));
  if (data.version !== 1 || data.algorithm !== 'verified-newline-prefix-v1' || !/^[a-f0-9]{32}$/u.test(data.recoveryId || '') || !/^[a-f0-9]{32}$/u.test(data.applicationId || '') || !/^[a-f0-9]{32}$/u.test(data.segmentId || '') || !/^[a-f0-9]{64}$/u.test(data.originalSha256 || '') || !/^[a-f0-9]{64}$/u.test(data.recoveredSha256 || '') || !/^[a-f0-9]{64}$/u.test(data.tailSha256 || '') || !Number.isSafeInteger(data.originalBytes) || !Number.isSafeInteger(data.tailBytes) || data.tailBytes <= 0 || data.tailBytes >= data.originalBytes) throw Error('INVALID_RECOVERY_METADATA');
  if (!/^[a-f0-9]{32}$/u.test(data.operationId || '') || typeof data.source !== 'string' || !data.source || data.source.length > 4096 || path.isAbsolute(data.source) || data.source.split(path.sep).some(part => !part || part === '.' || part === '..') ||
      !Number.isSafeInteger(data.firstSequence) || data.firstSequence < 1 || !Number.isSafeInteger(data.lastSequence) || data.lastSequence < data.firstSequence || !Number.isSafeInteger(data.eventCount) || data.eventCount < 1 ||
      typeof data.createdAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(data.createdAt) || !Number.isFinite(Date.parse(data.createdAt)) || new Date(data.createdAt).toISOString() !== data.createdAt) throw Error('INVALID_RECOVERY_METADATA');
  return data;
}
async function verifyRecovered(recovered, source, segmentId, applicationId) {
  const descriptor = await readRecovery(recovered + '.recovery.json');
  const meta = await readMetadata(recovered + '.meta.json');
  if (descriptor.segmentId !== segmentId || descriptor.applicationId !== applicationId || meta.segmentId !== segmentId || meta.applicationId !== applicationId || descriptor.recoveredSha256 !== meta.sha256 || descriptor.originalBytes !== descriptor.tailBytes + meta.uncompressedBytes || descriptor.firstSequence !== meta.firstSequence || descriptor.lastSequence !== meta.lastSequence || descriptor.eventCount !== meta.eventCount) throw Error('RECOVERY_IDENTITY_MISMATCH');
  await verifySegment(recovered, meta);
  if (typeof descriptor.source !== 'string' || path.isAbsolute(descriptor.source) || descriptor.source.split(path.sep).some(part => !part || part === '.' || part === '..')) throw Error('RECOVERY_SOURCE_MISMATCH');
  const root = path.resolve(source, ...descriptor.source.split(path.sep).map(() => '..'));
  if (path.resolve(root, descriptor.source) !== source) throw Error('RECOVERY_SOURCE_MISMATCH');
  const original = await hashFile(source);
  if (original.sha256 !== descriptor.originalSha256 || original.bytes !== descriptor.originalBytes) throw Error('RECOVERY_SOURCE_CHANGED');
  const quarantine = path.join(root, 'quarantine', `${applicationId}-${segmentId}`);
  const preserved = await hashFile(path.join(quarantine, 'original.data'));
  const tail = await hashFile(path.join(quarantine, 'tail.data'));
  if (preserved.sha256 !== descriptor.originalSha256 || preserved.bytes !== descriptor.originalBytes || tail.sha256 !== descriptor.tailSha256 || tail.bytes !== descriptor.tailBytes) throw Error('RECOVERY_QUARANTINE_CHANGED');
  return descriptor;
}
async function recoverTail({ directory, source, archiveDir, name, applicationId, segmentId, subsystem, owner, claimant, assertOwnership, faultHook = () => {} }) {
  const recovered = path.join(archiveDir, `${name}-recovered-${applicationId}-${segmentId}.jsonl`);
  try { await verifyRecovered(recovered, source, segmentId, applicationId); return { already: true }; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const quarantine = path.join(directory, 'quarantine');
  try { await fsp.mkdir(quarantine, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  const qstat = await fsp.lstat(quarantine);
  if (!qstat.isDirectory() || qstat.isSymbolicLink() || (qstat.mode & 0o077) || !await safeDirectoryPath(quarantine)) throw Error('UNSAFE_QUARANTINE');
  const operation = path.join(quarantine, `${applicationId}-${segmentId}`);
  // Existing artifacts are never overwritten or silently cleaned up.
  await fsp.mkdir(operation, { mode: 0o700 }); await syncDirectory(quarantine);
  const recoveryId = crypto.randomBytes(16).toString('hex'), operationId = crypto.randomBytes(16).toString('hex');
  const journal = await openNew(path.join(operation, 'journal.jsonl'));
  let input;
  const step = async (state, extra = {}) => {
    await journal.writeFile(JSON.stringify({ version: 1, recoveryId, operationId, applicationId, segmentId, ownerToken: owner.token, claimantToken: claimant.token, boot: claimant.boot, startTicks: claimant.startTicks, algorithm: 'verified-newline-prefix-v1', state, time: new Date().toISOString(), ...extra }) + '\n');
    await journal.sync(); await syncDirectory(operation); faultHook('recovery_' + state.toLowerCase());
  };
  try {
    input = await fsp.open(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const st = await input.stat();
    if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) || st.size > MAX_SEGMENT_BYTES) throw Error('UNSAFE_SOURCE');
    await step('CLAIMED', { sourceDevice: st.dev, sourceInode: st.ino, sourceBytes: st.size, destination: path.basename(recovered), host: require('node:os').hostname(), pid: process.pid });
    await assertOwnership();
    const original = path.join(operation, 'original.data');
    const originalSha256 = await copyRange(input, original, 0, st.size);
    const after = await input.stat(), current = await fsp.lstat(source);
    if (after.dev !== st.dev || after.ino !== st.ino || after.size !== st.size || after.mtimeMs !== st.mtimeMs || after.ctimeMs !== st.ctimeMs || current.dev !== st.dev || current.ino !== st.ino) throw Error('SOURCE_CHANGED');
    await step('SOURCE_PRESERVED', { originalSha256 });
    // Locate the final newline using fixed-size reads; no partial record is interpreted.
    const buffer = Buffer.alloc(65536); let offset = 0, prefix = 0;
    while (offset < st.size) {
      const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, st.size - offset), offset);
      if (!bytesRead) throw Error('SOURCE_CHANGED');
      const last = buffer.subarray(0, bytesRead).lastIndexOf(10); if (last !== -1) prefix = offset + last + 1;
      offset += bytesRead;
    }
    if (!prefix || prefix === st.size) throw Error('NO_RECOVERABLE_PREFIX');
    const tailBytes = st.size - prefix, tailSha256 = await copyRange(input, path.join(operation, 'tail.data'), prefix, tailBytes);
    await publishJson(path.join(operation, 'reason.json'), { version: 1, algorithmVersion: 'verified-newline-prefix-v1', reason: 'INCOMPLETE_TRAILING_RECORD', recoveryId, applicationId, segmentId, originalBytes: st.size, originalSha256, tailBytes, tailSha256 }, { faultHook, point: 'recovery_reason' });
    await step('TAIL_ISOLATED', { tailBytes, tailSha256 });
    await assertOwnership();
    const recoveredSha256 = await copyRange(input, recovered, 0, prefix);
    await step('REPRESENTATION_CREATED', { recoveredSha256, recoveredBytes: prefix });
    const metadata = await describeActive(recovered, { segmentId, applicationId, subsystem, sealedAt: new Date().toISOString() });
    if (metadata.sha256 !== recoveredSha256) throw Error('RECOVERED_HASH_MISMATCH');
    await verifySegment(recovered, metadata);
    await assertOwnership();
    // Both files are exclusively created. The descriptor is the commit marker;
    // an interrupted write is never accepted as an authoritative recovery.
    await publishJson(recovered + '.meta.json', { ...metadata, recoveryVersion: 1, recoveryAlgorithm: 'verified-newline-prefix-v1' }, { faultHook, point: 'recovery_metadata' });
    await step('METADATA_PUBLISHED');
    const descriptor = { version: 1, algorithm: 'verified-newline-prefix-v1', recoveryId, operationId, applicationId, segmentId, source: path.relative(directory, source), originalSha256, originalBytes: st.size, recoveredSha256, tailSha256, tailBytes, firstSequence: metadata.firstSequence, lastSequence: metadata.lastSequence, eventCount: metadata.eventCount, createdAt: new Date().toISOString() };
    await publishJson(recovered + '.recovery.json', descriptor, { faultHook, point: 'recovery_descriptor' });
    await verifyRecovered(recovered, source, segmentId, applicationId);
    await step('VERIFIED'); await step('COMPLETED');
    return { already: false };
  } catch (error) {
    const reason = /^[A-Z][A-Z0-9_]{1,79}$/u.test(error.message || '') ? error.message : 'RECOVERY_IO_FAILURE';
    try { await step('MANUAL_INSPECTION_REQUIRED', { reason }); } catch (_) {}
    throw error;
  } finally { if (input) await input.close(); await journal.close(); }
}
async function hashRange(source, start, length) {
  const hash = crypto.createHash('sha256'), buffer = Buffer.alloc(65536); let offset = start, remaining = length;
  while (remaining) { const { bytesRead } = await source.read(buffer, 0, Math.min(buffer.length, remaining), offset); if (!bytesRead) throw Error('SOURCE_CHANGED'); hash.update(buffer.subarray(0, bytesRead)); offset += bytesRead; remaining -= bytesRead; }
  return hash.digest('hex');
}
async function ensureRange(source, destination, start, length) {
  const expected = await hashRange(source, start, length);
  try { const existing = await hashFile(destination); if (existing.bytes !== length || existing.sha256 !== expected) throw Error('RESUME_ARTIFACT_CONFLICT'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; if (await copyRange(source, destination, start, length) !== expected) throw Error('SOURCE_CHANGED'); }
  return expected;
}
// Resume only an authenticated local stale claimant whose journal and source
// fingerprints agree. A retained exclusive takeover claim serializes retries;
// if a second takeover is interrupted, the next start fails closed.
// Validate the only currently supported journal path, including its one
// takeover. Unknown, repeated or out-of-order transitions require inspection.
function validateTailJournal(steps) {
  const original = ['CLAIMED', 'SOURCE_PRESERVED', 'TAIL_ISOLATED', 'REPRESENTATION_CREATED', 'METADATA_PUBLISHED', 'VERIFIED', 'COMPLETED'];
  const resumed = ['RESUME_SOURCE_VERIFIED', 'RESUME_TAIL_VERIFIED', 'RESUME_REPRESENTATION_VERIFIED', 'RESUME_METADATA_VERIFIED', 'COMPLETED'];
  if (!Array.isArray(steps) || !steps.length) throw Error('RESUME_JOURNAL_TRANSITION');
  let normalIndex = 0, resumeIndex = 0, takeover = false;
  for (const step of steps) {
    if (!step || step.version !== 1 || step.algorithm !== 'verified-newline-prefix-v1') throw Error('RESUME_JOURNAL_TRANSITION');
    if (!takeover && step.state === 'RESUME_SOURCE_VERIFIED' && normalIndex > 0 && normalIndex < original.length) takeover = true;
    const expected = takeover ? resumed[resumeIndex++] : original[normalIndex++];
    if (step.state !== expected) throw Error('RESUME_JOURNAL_TRANSITION');
  }
  return true;
}
async function resumeTail({ directory, source, archiveDir, name, applicationId, segmentId, subsystem, ownerDirectory, originalOwner, oldClaim, faultHook = () => {} }) {
  const operation = path.join(directory, 'quarantine', `${applicationId}-${segmentId}`), journalPath = path.join(operation, 'journal.jsonl');
  if (!await safeDirectoryPath(operation)) throw Error('RESUME_JOURNAL_MISSING');
  const journal = await fsp.open(journalPath, fs.constants.O_RDWR | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW);
  let input, takeover;
  try {
    const js = await journal.stat(); if (!js.isFile() || js.nlink !== 1 || (js.mode & 0o077) || js.size > 131072) throw Error('UNSAFE_RECOVERY_JOURNAL');
    const text = await journal.readFile('utf8'); if (!text.endsWith('\n')) throw Error('INCOMPLETE_RECOVERY_JOURNAL');
    const steps = text.trim().split('\n').map(JSON.parse), first = steps[0];
    validateTailJournal(steps);
    if (!first || first.state !== 'CLAIMED' || first.applicationId !== applicationId || first.segmentId !== segmentId || first.ownerToken !== originalOwner.owner.token || first.claimantToken !== oldClaim.claim.token || !/^[a-f0-9]{32}$/u.test(first.recoveryId || '') || !/^[a-f0-9]{32}$/u.test(first.operationId || '') || steps.some(step => step.recoveryId !== first.recoveryId || step.operationId !== first.operationId || step.applicationId !== applicationId || step.segmentId !== segmentId) || steps.some(step => step.state === 'MANUAL_INSPECTION_REQUIRED')) throw Error('RESUME_JOURNAL_MISMATCH');
    input = await fsp.open(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); const st = await input.stat();
    if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) || st.size > MAX_SEGMENT_BYTES || first.sourceDevice !== st.dev || first.sourceInode !== st.ino || first.sourceBytes !== st.size) throw Error('RESUME_SOURCE_MISMATCH');
    const recovered = path.join(archiveDir, `${name}-recovered-${applicationId}-${segmentId}.jsonl`);
    try { await verifyRecovered(recovered, source, segmentId, applicationId); return { already: true }; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const identity = await linuxIdentity(process.pid); if (!identity || identity.missing) throw Error('RECOVERY_PROCESS_IDENTITY_UNKNOWN');
    const takeoverPath = path.join(ownerDirectory, `${applicationId}.recovery.resume`);
    takeover = await fsp.open(takeoverPath, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600); const takeoverStat = await takeover.stat();
    const token = crypto.randomBytes(16).toString('hex');
    const takeoverBytes = Buffer.from(JSON.stringify({ version: 1, applicationId, segmentId, token, priorToken: oldClaim.claim.token, recoveryId: first.recoveryId, pid: process.pid, hostname: require('node:os').hostname(), ...identity }) + '\n');
    await takeover.writeFile(takeoverBytes);
    await takeover.sync(); await syncDirectory(ownerDirectory); faultHook('resume_claimed');
    const assertOwnership = async () => {
      const prior = await fsp.lstat(path.join(ownerDirectory, applicationId + '.recovery'));
      const held = await oldClaim.handle.stat(), current = await fsp.lstat(takeoverPath), own = await takeover.stat(), owner = await readOwner(path.join(ownerDirectory, applicationId + '.owner'), applicationId), src = await input.stat(), sourcePath = await fsp.lstat(source), jpath = await fsp.lstat(journalPath);
      const oldBytes = Buffer.alloc(oldClaim.bytes.length), newBytes = Buffer.alloc(takeoverBytes.length);
      const oldRead = await oldClaim.handle.read(oldBytes, 0, oldBytes.length, 0), newRead = await takeover.read(newBytes, 0, newBytes.length, 0);
      if (held.size !== oldBytes.length || own.size !== newBytes.length || oldRead.bytesRead !== oldBytes.length || newRead.bytesRead !== newBytes.length || !oldBytes.equals(oldClaim.bytes) || !newBytes.equals(takeoverBytes)) throw Error('RESUME_CLAIM_CHANGED');
      if (prior.dev !== oldClaim.dev || prior.ino !== oldClaim.ino || held.dev !== oldClaim.dev || held.ino !== oldClaim.ino || prior.nlink !== 1 || current.dev !== takeoverStat.dev || current.ino !== takeoverStat.ino || own.dev !== current.dev || own.ino !== current.ino || current.nlink !== 1 || owner.dev !== originalOwner.dev || owner.ino !== originalOwner.ino || owner.owner.token !== originalOwner.owner.token || await ownerState(owner.owner, applicationId, ownerDirectory) !== 'stale' || await ownerState({ ...oldClaim.claim, version: 1 }, applicationId) !== 'stale' || src.dev !== st.dev || src.ino !== st.ino || src.size !== st.size || src.mtimeMs !== st.mtimeMs || src.ctimeMs !== st.ctimeMs || sourcePath.dev !== st.dev || sourcePath.ino !== st.ino || jpath.dev !== js.dev || jpath.ino !== js.ino || jpath.nlink !== 1) throw Error('RESUME_OWNERSHIP_CHANGED');
    };
    const step = async state => { await assertOwnership(); await journal.writeFile(JSON.stringify({ version: 1, recoveryId: first.recoveryId, operationId: first.operationId, applicationId, segmentId, ownerToken: first.ownerToken, claimantToken: token, algorithm: 'verified-newline-prefix-v1', state, time: new Date().toISOString() }) + '\n'); await journal.sync(); await syncDirectory(operation); faultHook('resume_' + state.toLowerCase()); };
    await assertOwnership();
    const originalSha256 = await ensureRange(input, path.join(operation, 'original.data'), 0, st.size);
    const saved = steps.find(step => step.state === 'SOURCE_PRESERVED'); if (saved && saved.originalSha256 !== originalSha256) throw Error('RESUME_ORIGINAL_MISMATCH');
    await step('RESUME_SOURCE_VERIFIED');
    let offset = 0, prefix = 0; const buffer = Buffer.alloc(65536);
    while (offset < st.size) { const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, st.size - offset), offset); if (!bytesRead) throw Error('SOURCE_CHANGED'); const last = buffer.subarray(0, bytesRead).lastIndexOf(10); if (last >= 0) prefix = offset + last + 1; offset += bytesRead; }
    if (!prefix || prefix === st.size) throw Error('NO_RECOVERABLE_PREFIX');
    const tailBytes = st.size - prefix, tailSha256 = await ensureRange(input, path.join(operation, 'tail.data'), prefix, tailBytes);
    const reason = { version: 1, algorithmVersion: 'verified-newline-prefix-v1', reason: 'INCOMPLETE_TRAILING_RECORD', recoveryId: first.recoveryId, applicationId, segmentId, originalBytes: st.size, originalSha256, tailBytes, tailSha256 };
    await assertOwnership(); await publishJson(path.join(operation, 'reason.json'), reason); await step('RESUME_TAIL_VERIFIED');
    const recoveredSha256 = await ensureRange(input, recovered, 0, prefix); await step('RESUME_REPRESENTATION_VERIFIED');
    let metadata;
    try { metadata = await readMetadata(recovered + '.meta.json'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; metadata = await describeActive(recovered, { segmentId, applicationId, subsystem, sealedAt: new Date().toISOString() }); await assertOwnership(); await publishJson(recovered + '.meta.json', { ...metadata, recoveryVersion: 1, recoveryAlgorithm: 'verified-newline-prefix-v1' }); }
    if (metadata.sha256 !== recoveredSha256 || metadata.segmentId !== segmentId || metadata.applicationId !== applicationId || metadata.subsystem !== subsystem) throw Error('RESUME_METADATA_MISMATCH');
    await verifySegment(recovered, metadata); await step('RESUME_METADATA_VERIFIED');
    const descriptor = { version: 1, algorithm: 'verified-newline-prefix-v1', recoveryId: first.recoveryId, operationId: first.operationId, applicationId, segmentId, source: path.relative(directory, source), originalSha256, originalBytes: st.size, recoveredSha256, tailSha256, tailBytes, firstSequence: metadata.firstSequence, lastSequence: metadata.lastSequence, eventCount: metadata.eventCount, createdAt: new Date().toISOString() };
    await assertOwnership(); await publishJson(recovered + '.recovery.json', descriptor);
    await verifyRecovered(recovered, source, segmentId, applicationId); await step('COMPLETED');
    return { already: false };
  } finally { if (takeover) await takeover.close(); if (input) await input.close(); await journal.close(); }
}
module.exports = { recoverTail, resumeTail, verifyRecovered, readRecovery, hashFile, validateTailJournal };
