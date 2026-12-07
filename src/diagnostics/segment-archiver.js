'use strict';
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const { createGzip } = require('node:zlib');
const { verifySegment, validateMetadata } = require('./segment-integrity');
const { safeDirectoryPath } = require('./log-timeline');
const { readPublishedFile } = require('./atomic-publication');

async function syncDirectory(directory) {
  const h = await fsp.open(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { await h.sync(); } finally { await h.close(); }
}
async function readMetadata(file) {
  return validateMetadata(JSON.parse(await readPublishedFile(file)));
}
async function readEffectiveMetadata(file) {
  try { return await readMetadata(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return readMetadata(file + '.reconstructed.json'); }
}
function sameMetadata(a, b) {
  return ['segmentId', 'applicationId', 'subsystem', 'formatVersion', 'createdAt', 'sealedAt', 'firstSequence', 'lastSequence', 'eventCount', 'uncompressedBytes', 'sha256'].every(k => a[k] === b[k]);
}
async function archiveSegment({ source, archive, metadata, faultHook = () => {}, retainSource = false }) {
  validateMetadata(metadata);
  const srcDir = path.dirname(source), destDir = path.dirname(archive);
  if (!await safeDirectoryPath(srcDir) || !await safeDirectoryPath(destDir)) throw Error('SEGMENT_DIRECTORY_MISSING');
  await verifySegment(source, metadata);
  const archiveMetadata = { ...metadata, state: 'ARCHIVED' }, metadataPath = archive + '.meta.json';
  const stage = archive + '.' + crypto.randomBytes(16).toString('hex') + '.tmp';
  let input, output;
  try {
    // A prior interrupted publication is valid only if both content and
    // identity match; never replace an existing archive on collision.
    let published = false;
    try { await verifySegment(archive, archiveMetadata, { compressed: true }); published = true; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (!published) {
      input = await fsp.open(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const st = await input.stat(); if (!st.isFile() || st.nlink !== 1) throw Error('UNSAFE_SEGMENT_FILE');
      output = await fsp.open(stage, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      let first = true;
      const probe = new Transform({ transform(chunk, encoding, callback) {
        if (!first) { callback(null, chunk); return; }
        first = false; Promise.resolve().then(() => faultHook('during_gzip')).then(() => callback(null, chunk), callback);
      } });
      await pipeline(fs.createReadStream('', { fd: input.fd, autoClose: false }), probe, createGzip(), fs.createWriteStream('', { fd: output.fd, autoClose: false }));
      await output.sync(); await output.close(); output = null; await input.close(); input = null;
      faultHook('after_gzip_completion');
      await verifySegment(stage, archiveMetadata, { compressed: true });
      faultHook('before_archive_publication');
      await fsp.link(stage, archive); await syncDirectory(destDir); faultHook('after_archive_publication');
      await fsp.unlink(stage); await syncDirectory(destDir);
    }
    const metaStage = metadataPath + '.' + crypto.randomBytes(16).toString('hex') + '.tmp';
    let metaHandle;
    try {
      metaHandle = await fsp.open(metaStage, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      await metaHandle.writeFile(JSON.stringify(archiveMetadata) + '\n'); await metaHandle.sync(); await metaHandle.close(); metaHandle = null;
      try { await fsp.link(metaStage, metadataPath); }
      catch (error) { if (error.code !== 'EEXIST' || !sameMetadata(await readMetadata(metadataPath), archiveMetadata)) throw error; }
      await syncDirectory(destDir);
      await fsp.unlink(metaStage); await syncDirectory(destDir);
    } finally { if (metaHandle) await metaHandle.close(); }
    // Reverify source and archive after publication. A replacement or altered
    // source prevents retirement and leaves both copies for inspection.
    const before = await fsp.lstat(source);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1) throw Error('UNSAFE_SEGMENT_FILE');
    await verifySegment(source, metadata); await verifySegment(archive, archiveMetadata, { compressed: true });
    const after = await fsp.lstat(source);
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw Error('SEGMENT_REPLACED');
    faultHook('before_source_retirement');
    if (!retainSource) { await fsp.unlink(source); await syncDirectory(srcDir); }
    faultHook('after_source_retirement');
    return archiveMetadata;
  } finally {
    if (output) await output.close();
    if (input) await input.close();
    // Preserve incomplete temp files for ownership-aware recovery. Do not
    // silently erase bytes after an I/O failure.
  }
}
function createArchiver({ concurrency = 1, maxPending = 64 } = {}) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8 || !Number.isInteger(maxPending) || maxPending < 1 || maxPending > 4096) throw TypeError('Invalid archive queue bounds');
  let active = 0, failed = 0, completed = 0; const queue = [], waiters = [];
  function settle() { if (!active && !queue.length) while (waiters.length) waiters.shift()(); }
  function pump() {
    while (active < concurrency && queue.length) {
      const task = queue.shift(); active++;
      archiveSegment(task.input).then(() => { completed++; task.resolve(true); }, error => { failed++; task.resolve(false); if (task.onFailure) { try { task.onFailure(error); } catch (_) {} } })
        .finally(() => { active--; pump(); settle(); });
    }
    settle();
  }
  return {
    enqueue(input, onFailure) {
      if (queue.length >= maxPending) return null;
      const result = new Promise(resolve => queue.push({ input, resolve, onFailure })); pump(); return result;
    },
    status() { return { active, queued: queue.length, failed, completed, concurrency, maxPending }; },
    flush() { return !active && !queue.length ? Promise.resolve() : new Promise(resolve => waiters.push(resolve)); }
  };
}
module.exports = { archiveSegment, createArchiver, readMetadata, readEffectiveMetadata, sameMetadata, syncDirectory };
