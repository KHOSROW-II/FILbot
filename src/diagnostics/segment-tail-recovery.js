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

const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW;
async function openNew(file) { return fsp.open(file, flags, 0o600); }
async function writeNew(file, bytes) {
  const h = await openNew(file);
  try { await h.writeFile(bytes); await h.sync(); } finally { await h.close(); }
  await syncDirectory(path.dirname(file));
}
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
  const h = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const st = await h.stat(); if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) || st.size > 8192) throw Error('UNSAFE_RECOVERY_METADATA');
    const data = JSON.parse(await h.readFile('utf8'));
    if (data.version !== 1 || data.algorithm !== 'verified-newline-prefix-v1' || !/^[a-f0-9]{32}$/u.test(data.recoveryId || '') || !/^[a-f0-9]{32}$/u.test(data.applicationId || '') || !/^[a-f0-9]{32}$/u.test(data.segmentId || '') || !/^[a-f0-9]{64}$/u.test(data.originalSha256 || '') || !/^[a-f0-9]{64}$/u.test(data.recoveredSha256 || '') || !/^[a-f0-9]{64}$/u.test(data.tailSha256 || '') || !Number.isSafeInteger(data.originalBytes) || !Number.isSafeInteger(data.tailBytes) || data.tailBytes <= 0 || data.tailBytes >= data.originalBytes) throw Error('INVALID_RECOVERY_METADATA');
    return data;
  } finally { await h.close(); }
}
async function verifyRecovered(recovered, source, segmentId, applicationId) {
  const descriptor = await readRecovery(recovered + '.recovery.json');
  const meta = await readMetadata(recovered + '.meta.json');
  if (descriptor.segmentId !== segmentId || descriptor.applicationId !== applicationId || meta.segmentId !== segmentId || meta.applicationId !== applicationId || descriptor.recoveredSha256 !== meta.sha256 || descriptor.originalBytes !== descriptor.tailBytes + meta.uncompressedBytes) throw Error('RECOVERY_IDENTITY_MISMATCH');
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
    await writeNew(path.join(operation, 'reason.json'), JSON.stringify({ version: 1, reason: 'INCOMPLETE_TRAILING_RECORD', recoveryId, applicationId, segmentId, originalBytes: st.size, originalSha256, tailBytes, tailSha256 }) + '\n');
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
    await writeNew(recovered + '.meta.json', JSON.stringify(metadata) + '\n');
    await step('METADATA_PUBLISHED');
    const descriptor = { version: 1, algorithm: 'verified-newline-prefix-v1', recoveryId, operationId, applicationId, segmentId, source: path.relative(directory, source), originalSha256, originalBytes: st.size, recoveredSha256, tailSha256, tailBytes, firstSequence: metadata.firstSequence, lastSequence: metadata.lastSequence, eventCount: metadata.eventCount, createdAt: new Date().toISOString() };
    await writeNew(recovered + '.recovery.json', JSON.stringify(descriptor) + '\n');
    await verifyRecovered(recovered, source, segmentId, applicationId);
    await step('VERIFIED'); await step('COMPLETED');
    return { already: false };
  } catch (error) {
    const reason = /^[A-Z][A-Z0-9_]{1,79}$/u.test(error.message || '') ? error.message : 'RECOVERY_IO_FAILURE';
    try { await step('MANUAL_INSPECTION_REQUIRED', { reason }); } catch (_) {}
    throw error;
  } finally { if (input) await input.close(); await journal.close(); }
}
module.exports = { recoverTail, verifyRecovered, readRecovery, hashFile };
