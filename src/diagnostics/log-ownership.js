'use strict';

// Recovery only acts when it can prove that the original local process has
// exited. Unknown hosts, reboot/identity ambiguity, malformed metadata and
// permission failures are deliberately treated as inspection-required.
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { safeDirectoryPath } = require('./log-timeline');
const ID = /^[a-f0-9]{32}$/u;
const BOOT = /^[a-f0-9-]{36}$/u;

async function linuxIdentity(pid) {
  if (process.platform !== 'linux') return null;
  let boot, stat;
  try { boot = (await fsp.readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim(); } catch (_) { return null; }
  if (!BOOT.test(boot)) return null;
  try { stat = await fsp.readFile(`/proc/${pid}/stat`, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ESRCH') return { missing: true, boot }; return null; }
  const suffix = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/u), startTicks = suffix[19];
  if (!/^\d+$/u.test(startTicks || '')) return null;
  return { boot, startTicks };
}
function validOwner(owner, applicationId) {
  return owner && typeof owner === 'object' && !Array.isArray(owner) && owner.version === 1 &&
    owner.applicationId === applicationId && ID.test(applicationId) && ID.test(owner.token || '') &&
    typeof owner.hostname === 'string' && owner.hostname.length > 0 && owner.hostname.length <= 255 &&
    Number.isSafeInteger(owner.pid) && owner.pid > 0 &&
    ((owner.boot === null && owner.startTicks === null) || (BOOT.test(owner.boot || '') && /^\d+$/u.test(owner.startTicks || '')));
}
async function ownerState(owner, applicationId, directory = null) {
  if (!validOwner(owner, applicationId) || owner.hostname !== os.hostname()) return 'unknown';
  if (directory && await isClosedOwner(directory, owner)) return 'stale';
  if (owner.boot === null) return 'unknown';
  const current = await linuxIdentity(owner.pid);
  if (!current) return 'unknown';
  if (current.boot !== owner.boot) return 'unknown';
  if (current.missing) return 'stale';
  return current.startTicks === owner.startTicks ? 'active' : 'stale';
}
async function createOwner(directory, applicationId) {
  if (!ID.test(applicationId)) throw TypeError('Invalid application ID');
  if (!await safeDirectoryPath(directory)) throw Error('OWNER_DIRECTORY_MISSING');
  const identified = await linuxIdentity(process.pid);
  const identity = identified && !identified.missing ? identified : { boot: null, startTicks: null };
  const owner = { version: 1, applicationId, token: crypto.randomBytes(16).toString('hex'), hostname: os.hostname(), pid: process.pid, ...identity };
  const file = path.join(directory, applicationId + '.owner');
  const handle = await fsp.open(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    await handle.writeFile(JSON.stringify(owner) + '\n'); await handle.sync(); const created = await handle.stat();
    const dir = await fsp.open(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    try { await dir.sync(); } finally { await dir.close(); }
    // Retain the inode until shutdown, preventing unlink/recreate inode reuse
    // from concealing replacement of our ownership record.
    return { file, owner, dev: created.dev, ino: created.ino, handle };
  } catch (error) { await handle.close(); throw error; }
}
async function readOwner(file, applicationId) {
  if (!await safeDirectoryPath(path.dirname(file))) throw Error('OWNER_DIRECTORY_MISSING');
  const handle = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) || stat.size > 2048) throw Error('UNSAFE_OWNER');
    let owner; try { owner = JSON.parse(await handle.readFile('utf8')); } catch (_) { throw Error('INVALID_OWNER'); }
    if (!validOwner(owner, applicationId)) throw Error('INVALID_OWNER');
    return { owner, dev: stat.dev, ino: stat.ino };
  } finally { await handle.close(); }
}
// Read a recovery claim without accepting its age as proof of death. The
// descriptor stays open so callers can revalidate its identity during takeover.
async function openRecoveryClaim(file, applicationId, segmentId) {
  if (!await safeDirectoryPath(path.dirname(file))) throw Error('OWNER_DIRECTORY_MISSING');
  const handle = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const st = await handle.stat(); if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) || st.size > 4096) throw Error('UNSAFE_RECOVERY_CLAIM');
    const bytes = await handle.readFile(); const claim = JSON.parse(bytes.toString('utf8'));
    if (claim.version !== 2 || claim.segmentId !== segmentId || !validOwner({ ...claim, version: 1 }, applicationId)) throw Error('INVALID_RECOVERY_CLAIM');
    return { handle, claim, bytes, dev: st.dev, ino: st.ino };
  } catch (error) { await handle.close(); throw error; }
}
async function isClosedOwner(directory, owner) {
  let h;
  try {
    h = await fsp.open(path.join(directory, owner.applicationId + '.closed'), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const st = await h.stat(); if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) || st.size > 512) return false;
    const marker = JSON.parse(await h.readFile('utf8'));
    return marker.version === 1 && marker.applicationId === owner.applicationId && marker.token === owner.token;
  } catch (_) { return false; } finally { if (h) await h.close(); }
}
async function closeOwner(ownership) {
  const current = await readOwner(ownership.file, ownership.owner.applicationId);
  if (current.dev !== ownership.dev || current.ino !== ownership.ino || ['token', 'hostname', 'pid', 'boot', 'startTicks'].some(key => current.owner[key] !== ownership.owner[key])) throw Error('LOG_OWNER_REPLACED');
  const directory = path.dirname(ownership.file), closed = path.join(directory, ownership.owner.applicationId + '.closed');
  const h = await fsp.open(closed, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { await h.writeFile(JSON.stringify({ version: 1, applicationId: ownership.owner.applicationId, token: ownership.owner.token }) + '\n'); await h.sync(); } finally { await h.close(); }
  const dh = await fsp.open(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { await dh.sync(); } finally { await dh.close(); }
}
module.exports = { linuxIdentity, validOwner, ownerState, createOwner, readOwner, closeOwner, openRecoveryClaim };
