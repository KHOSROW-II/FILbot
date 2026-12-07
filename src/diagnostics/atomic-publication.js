'use strict';

// No-overwrite publication: a fully synced temporary inode is linked into the
// final name atomically. We deliberately retain the temporary link: Node has no
// portable inode-conditional unlink, so deleting it could delete a replacement.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');

async function syncDirectory(directory) {
  const h = await fsp.open(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { await h.sync(); } finally { await h.close(); }
}
async function readPublishedFile(file, maxBytes = 8192) {
  const { safeDirectoryPath } = require('./log-timeline');
  if (!await safeDirectoryPath(path.dirname(file))) throw Error('PUBLICATION_DIRECTORY_MISSING');
  const h = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const st = await h.stat();
    if (!st.isFile() || (st.mode & 0o077) || st.size > maxBytes || ![1, 2].includes(st.nlink)) throw Error('UNSAFE_PUBLISHED_FILE');
    if (st.nlink === 2) {
      const prefix = path.basename(file) + '.publish-';
      let matching = 0;
      for (const name of await fsp.readdir(path.dirname(file))) {
        if (!name.startsWith(prefix) || !/^[a-f0-9]{32}\.tmp$/u.test(name.slice(prefix.length))) continue;
        let candidate; try { candidate = await fsp.lstat(path.join(path.dirname(file), name)); } catch (_) { continue; }
        if (candidate.isFile() && !candidate.isSymbolicLink() && candidate.nlink === 2 && candidate.dev === st.dev && candidate.ino === st.ino) matching++;
      }
      if (matching !== 1) throw Error('UNSAFE_PUBLISHED_FILE');
    }
    const bytes = await h.readFile(); const after = await h.stat();
    if (st.dev !== after.dev || st.ino !== after.ino || st.size !== after.size || st.mtimeMs !== after.mtimeMs || st.ctimeMs !== after.ctimeMs || bytes.length !== st.size) throw Error('PUBLISHED_FILE_CHANGED');
    return bytes;
  } finally { await h.close(); }
}
async function publishBytes(file, bytes, { faultHook = () => {}, point = 'metadata' } = {}) {
  if (!Buffer.isBuffer(bytes)) bytes = Buffer.from(bytes);
  if (bytes.length > 8192) throw Error('PUBLICATION_TOO_LARGE');
  const { safeDirectoryPath } = require('./log-timeline');
  const directory = path.dirname(file);
  if (!await safeDirectoryPath(directory)) throw Error('PUBLICATION_DIRECTORY_MISSING');
  const temp = file + '.publish-' + crypto.randomBytes(16).toString('hex') + '.tmp';
  const h = await fsp.open(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    faultHook(point + '_stage_created');
    await h.writeFile(bytes); faultHook(point + '_stage_written');
    await h.sync(); faultHook(point + '_stage_synced');
  } finally { await h.close(); }
  try { await fsp.link(temp, file); faultHook(point + '_linked'); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = await readPublishedFile(file);
    if (!existing.equals(bytes)) throw Error('PUBLICATION_CONFLICT');
  }
  await syncDirectory(directory); faultHook(point + '_directory_synced');
  if (!(await readPublishedFile(file)).equals(bytes)) throw Error('PUBLICATION_VERIFICATION_FAILED');
  faultHook(point + '_verified');
}
async function publishJson(file, value, options) { return publishBytes(file, Buffer.from(JSON.stringify(value) + '\n'), options); }
module.exports = { publishBytes, publishJson, readPublishedFile };
