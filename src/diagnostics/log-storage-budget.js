'use strict';
// Read-only bounded inventory. No deletion is attempted: Node has no portable
// inode-conditional unlink and an offline scan cannot prove concurrent owners.
const fs = require('node:fs/promises');
const path = require('node:path');
const { safeDirectoryPath } = require('./log-timeline');
const MAX_ENTRIES = 100000, MAX_DEPTH = 16;
async function inventory(root, { maxBytes = null, reserveBytes = 0, maxEntries = MAX_ENTRIES } = {}) {
  root = path.resolve(root);
  for (const n of [reserveBytes, maxEntries]) if (!Number.isSafeInteger(n) || n < 0) throw TypeError('Invalid inventory limit');
  if (maxBytes !== null && (!Number.isSafeInteger(maxBytes) || maxBytes < 1)) throw TypeError('Invalid quota');
  const result = { root, measurement: 'logical_bytes_deduplicated_by_inode_not_blocks', atomicSnapshot: false, complete: true, missing: false, entries: 0, files: 0, uniqueFiles: 0, hardlinkAliases: 0, unsafeEntries: 0, totalBytes: 0, categories: Object.create(null), maxBytes, reserveBytes, availableBytes: null, overageBytes: null, recoverableBytes: null, cleanup: 'not_attempted', reason: null };
  if (!await safeDirectoryPath(root)) { result.missing = true; return result; }
  const seen = new Set();
  async function walk(dir, depth) {
    if (depth > MAX_DEPTH) throw Error('INVENTORY_DEPTH_LIMIT');
    if (!await safeDirectoryPath(dir)) throw Error('INVENTORY_DIRECTORY_CHANGED');
    const stream = await fs.opendir(dir);
    for await (const entry of stream) {
      if (++result.entries > maxEntries) throw Error('INVENTORY_ENTRY_LIMIT');
      const file = path.join(dir, entry.name), st = await fs.lstat(file);
      if (st.isSymbolicLink()) { result.unsafeEntries++; result.complete = false; result.reason = 'INVENTORY_UNSAFE_ENTRY'; continue; }
      if (st.isDirectory()) { await walk(file, depth + 1); continue; }
      if (!st.isFile()) { result.unsafeEntries++; result.complete = false; result.reason = 'INVENTORY_UNSAFE_ENTRY'; continue; }
      result.files++;
      const key = `${st.dev}:${st.ino}`; if (seen.has(key)) { result.hardlinkAliases++; continue; } seen.add(key);
      const parts = path.relative(root, file).split(path.sep);
      const category = parts[0] === '.storage-coordinator' ? 'coordination' : parts[0] === 'quarantine' ? 'quarantine' : parts[0] === '.owners' ? 'ownership' : parts[0] === 'archive' ? 'archive' : parts.length > 1 ? parts[0] : 'root';
      if (!Number.isSafeInteger(st.size) || !Number.isSafeInteger(result.totalBytes + st.size)) throw Error('INVENTORY_SIZE_LIMIT');
      result.uniqueFiles++; result.totalBytes += st.size; result.categories[category] = (result.categories[category] || 0) + st.size;
    }
  }
  try { await walk(root, 0); }
  catch (error) { result.complete = false; result.reason = error.code || error.message; }
  try { const stat = await fs.statfs(root); const available = Number(stat.bavail) * Number(stat.bsize); if (Number.isSafeInteger(available) && available >= 0) result.availableBytes = available; } catch (_) { /* unavailable rather than zero */ }
  if (result.complete && maxBytes !== null) result.overageBytes = Math.max(0, result.totalBytes - maxBytes);
  if (result.complete && ((result.overageBytes || 0) > 0 || (result.availableBytes !== null && result.availableBytes < reserveBytes))) {
    result.cleanup = 'blocked'; result.reason = 'no inode-conditional deletion or verified safe candidates';
  }
  return result;
}
module.exports = { inventory };
