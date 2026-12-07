'use strict';

// Streaming validation shared by segment archival, recovery and readers.
// This module does not modify the file it verifies.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { createGunzip } = require('node:zlib');
const { TextDecoder } = require('node:util');
const { safeDirectoryPath } = require('./log-timeline');

const ID = /^[a-f0-9]{32}$/u;
const SHA = /^[a-f0-9]{64}$/u;
const SUBSYSTEM = /^[a-z][a-z0-9.-]{0,79}$/u;
const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const STATES = new Set(['ACTIVE', 'SEALED', 'COMPRESSING', 'ARCHIVED', 'RETIRED', 'RECOVERED']);
const MAX_LINE_BYTES = 256 * 1024;
const MAX_SEGMENT_BYTES = 100 * 1024 * 1024;
const validRecord = row => typeof row.event === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/u.test(row.event) && ['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL'].includes(row.level) && row.context && typeof row.context === 'object' && !Array.isArray(row.context);
const validDate = value => typeof value === 'string' && DATE.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

function validateMetadata(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta) ||
      !ID.test(meta.segmentId || '') || !ID.test(meta.applicationId || '') ||
      !SUBSYSTEM.test(meta.subsystem || '') || meta.formatVersion !== 1 ||
      !validDate(meta.createdAt) ||
      (meta.sealedAt !== null && !validDate(meta.sealedAt)) ||
      (meta.state === 'RECOVERED' && (meta.sealedAt !== null || !meta.reconstruction || meta.reconstruction.version !== 1 || meta.reconstruction.algorithmVersion !== 'sealed-jsonl-v1' || !validDate(meta.reconstruction.lastTimestamp))) ||
      !STATES.has(meta.state) || !Number.isSafeInteger(meta.eventCount) || meta.eventCount < 0 ||
      !Number.isSafeInteger(meta.uncompressedBytes) || meta.uncompressedBytes < 0 || meta.uncompressedBytes > MAX_SEGMENT_BYTES ||
      (meta.eventCount === 0 ? (meta.firstSequence !== null || meta.lastSequence !== null) :
        (!Number.isSafeInteger(meta.firstSequence) || meta.firstSequence < 1 || !Number.isSafeInteger(meta.lastSequence) || meta.lastSequence < meta.firstSequence)) ||
      (meta.state !== 'ACTIVE' && (!SHA.test(meta.sha256 || '') || (meta.state !== 'RECOVERED' && !meta.sealedAt)))) throw Error('INVALID_SEGMENT_METADATA');
  return meta;
}

async function verifySegment(file, metadata, { compressed = false, maxBytes = MAX_SEGMENT_BYTES, expectedLinks = 1 } = {}) {
  validateMetadata(metadata);
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_SEGMENT_BYTES) throw TypeError('Invalid segment size bound');
  if (!await safeDirectoryPath(path.dirname(file))) throw Error('SEGMENT_DIRECTORY_MISSING');
  const handle = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let source, decoded;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== expectedLinks || (stat.mode & 0o077)) throw Error('UNSAFE_SEGMENT_FILE');
    source = handle.createReadStream({ autoClose: false, highWaterMark: 16 * 1024 });
    decoded = compressed ? source.pipe(createGunzip()) : source;
    if (decoded !== source) source.on('error', error => decoded.destroy(error));
    const hash = crypto.createHash('sha256'), utf8 = new TextDecoder('utf-8', { fatal: true });
    let pending = Buffer.alloc(0), bytes = 0, count = 0, first = null, last = null, previous = null;
    for await (const chunk of decoded) {
      bytes += chunk.length; if (bytes > maxBytes || bytes > metadata.uncompressedBytes) throw Error('SEGMENT_SIZE_MISMATCH');
      hash.update(chunk); let offset = 0;
      while (offset < chunk.length) {
        const newline = chunk.indexOf(10, offset), end = newline < 0 ? chunk.length : newline;
        const part = chunk.subarray(offset, end);
        if (pending.length + part.length > MAX_LINE_BYTES) throw Error('SEGMENT_LINE_TOO_LONG');
        pending = pending.length ? Buffer.concat([pending, part]) : Buffer.from(part);
        if (newline < 0) break;
        let row; try { row = JSON.parse(utf8.decode(pending)); } catch (_) { throw Error('SEGMENT_INVALID_RECORD'); }
        pending = Buffer.alloc(0); offset = newline + 1;
        if (!row || typeof row !== 'object' || Array.isArray(row) || !validRecord(row) || row.segmentId !== metadata.segmentId ||
            row.applicationId !== metadata.applicationId || row.subsystem !== metadata.subsystem ||
            !Number.isSafeInteger(row.sequence) || row.sequence < 1 || (last !== null && row.sequence <= last) ||
            !validDate(row.timestamp) || (previous !== null && row.timestamp < previous) || (count === 0 && row.timestamp !== metadata.createdAt)) throw Error('SEGMENT_IDENTITY_MISMATCH');
        first ??= row.sequence; last = row.sequence; previous = row.timestamp; count++;
      }
    }
    if (pending.length) throw Error('SEGMENT_PARTIAL_LINE');
    const after = await handle.stat();
    if (after.dev !== stat.dev || after.ino !== stat.ino || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) throw Error('SEGMENT_REPLACED');
    const digest = hash.digest('hex');
    if (bytes !== metadata.uncompressedBytes || count !== metadata.eventCount || first !== metadata.firstSequence || last !== metadata.lastSequence || digest !== metadata.sha256 || (metadata.state === 'RECOVERED' && previous !== metadata.reconstruction.lastTimestamp)) throw Error('SEGMENT_INTEGRITY_MISMATCH');
    return { sha256: digest, uncompressedBytes: bytes, eventCount: count, firstSequence: first, lastSequence: last };
  } finally {
    if (decoded && decoded !== source) decoded.destroy();
    if (source) source.destroy();
    await handle.close();
  }
}
// Derive a manifest only from a complete, internally consistent active file.
// Incomplete or malformed data is never changed; the caller must surface it.
async function describeActive(file, { segmentId, applicationId, subsystem, sealedAt, maxBytes = MAX_SEGMENT_BYTES }) {
  if (!ID.test(segmentId || '') || !ID.test(applicationId || '') || !SUBSYSTEM.test(subsystem || '') || !DATE.test(sealedAt || '')) throw Error('INVALID_SEGMENT_IDENTITY');
  if (!await safeDirectoryPath(path.dirname(file))) throw Error('SEGMENT_DIRECTORY_MISSING');
  const handle = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); let source;
  try {
    const st = await handle.stat(); if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077)) throw Error('UNSAFE_SEGMENT_FILE');
    source = handle.createReadStream({ autoClose: false, highWaterMark: 16384 });
    const hash = crypto.createHash('sha256'), decoder = new TextDecoder('utf-8', { fatal: true });
    let pending = Buffer.alloc(0), bytes = 0, count = 0, first = null, last = null, createdAt = null, previous = null;
    for await (const chunk of source) {
      bytes += chunk.length; if (bytes > maxBytes || bytes > MAX_SEGMENT_BYTES) throw Error('SEGMENT_SIZE_MISMATCH');
      hash.update(chunk); let offset = 0;
      while (offset < chunk.length) {
        const newline = chunk.indexOf(10, offset), end = newline < 0 ? chunk.length : newline, part = chunk.subarray(offset, end);
        if (pending.length + part.length > MAX_LINE_BYTES) throw Error('SEGMENT_LINE_TOO_LONG');
        pending = pending.length ? Buffer.concat([pending, part]) : Buffer.from(part);
        if (newline < 0) break;
        let row; try { row = JSON.parse(decoder.decode(pending)); } catch (_) { throw Error('SEGMENT_INVALID_RECORD'); }
        pending = Buffer.alloc(0); offset = newline + 1;
        if (!row || typeof row !== 'object' || Array.isArray(row) || !validRecord(row) || row.segmentId !== segmentId || row.applicationId !== applicationId || row.subsystem !== subsystem ||
            !Number.isSafeInteger(row.sequence) || row.sequence < 1 || (last !== null && row.sequence <= last) ||
            !validDate(row.timestamp) || (previous !== null && row.timestamp < previous)) throw Error('SEGMENT_IDENTITY_MISMATCH');
        first ??= row.sequence; last = row.sequence; createdAt ??= row.timestamp; previous = row.timestamp; count++;
      }
    }
    if (pending.length) throw Error('SEGMENT_PARTIAL_LINE');
    if (!count) throw Error('EMPTY_SEGMENT');
    const after = await handle.stat();
    if (after.dev !== st.dev || after.ino !== st.ino || after.size !== st.size || after.mtimeMs !== st.mtimeMs || after.ctimeMs !== st.ctimeMs || bytes !== st.size) throw Error('SEGMENT_REPLACED');
    return validateMetadata({ segmentId, applicationId, subsystem, formatVersion: 1, createdAt, sealedAt, firstSequence: first, lastSequence: last, eventCount: count, uncompressedBytes: bytes, sha256: hash.digest('hex'), lastTimestamp: previous, state: 'SEALED' });
  } finally { if (source) source.destroy(); await handle.close(); }
}
module.exports = { validateMetadata, verifySegment, describeActive, MAX_SEGMENT_BYTES, MAX_LINE_BYTES };
