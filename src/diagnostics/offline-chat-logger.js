'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');

const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const MAX_MESSAGE_CHARS = 2048;

async function secureDirectory(directory) {
  const root = path.parse(directory).root;
  let current = root;
  for (const part of directory.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try { await fsp.mkdir(current, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    const stat = await fsp.lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw Object.assign(new Error('Offline chat log directory is unsafe'), { code: 'OFFLINE_LOG_UNSAFE' });
    }
  }
  const finalStat = await fsp.lstat(directory);
  if ((finalStat.mode & 0o077) !== 0) {
    throw Object.assign(new Error('Offline chat log directory permissions are unsafe'), { code: 'OFFLINE_LOG_UNSAFE' });
  }
}

function createOfflineChatLogger({ directory = './data/offline-logs', server = 'unknown', enabled = false, now = Date.now } = {}) {
  if (typeof directory !== 'string' || !directory || directory.length > 1024 ||
      /[\x00-\x1f\x7f]/u.test(directory) || typeof server !== 'string' || server.length > 255 ||
      typeof enabled !== 'boolean' || typeof now !== 'function') throw new TypeError('Invalid offline chat logger configuration');
  const serverKey = crypto.createHash('sha256').update(server).digest('hex').slice(0, 20);
  const root = path.resolve(directory);
  const serverDirectory = path.join(root, serverKey);
  let active = enabled, readyPromise = null, closed = false, closing = false;
  const writes = new Map();

  function setEnabled(value) {
    if (typeof value !== 'boolean' || closed) return false;
    active = value;
    return true;
  }

  async function record({ player, message, position = 'chat', verified = false } = {}) {
    if (!active || closed || closing) return { status: 'disabled' };
    if (typeof player !== 'string' || !PLAYER.test(player) || typeof message !== 'string' ||
        !message.trim() || message.length > MAX_MESSAGE_CHARS || typeof position !== 'string' ||
        !['chat', 'system'].includes(position) || typeof verified !== 'boolean') return { status: 'invalid' };
    if (!readyPromise) readyPromise = secureDirectory(serverDirectory);
    try { await readyPromise; }
    catch (_) { return { status: 'storage_failed' }; }
    const filename = path.join(serverDirectory, player.toLowerCase() + '.jsonl');
    const previous = writes.get(filename) || Promise.resolve();
    const next = previous.then(async () => {
      if (closed) return { status: 'disabled' };
      const timestamp = now();
      if (!Number.isSafeInteger(timestamp) || timestamp < 0) return { status: 'invalid' };
      const row = JSON.stringify({ timestamp: new Date(timestamp).toISOString(), player, position, verified, message });
      if (Buffer.byteLength(row, 'utf8') > 8192) return { status: 'invalid' };
      let handle;
      try {
        handle = await fsp.open(filename, fs.constants.O_WRONLY | fs.constants.O_APPEND |
          fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
        const stat = await handle.stat();
        if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) {
          throw Object.assign(new Error('Offline chat log file is unsafe'), { code: 'OFFLINE_LOG_UNSAFE' });
        }
        await handle.writeFile(row + '\n', 'utf8');
        await handle.sync();
        return { status: 'written' };
      } catch (_) { return { status: 'storage_failed' }; }
      finally { if (handle) await handle.close().catch(() => {}); }
    });
    writes.set(filename, next);
    try { return await next; }
    finally { if (writes.get(filename) === next) writes.delete(filename); }
  }

  async function flush() { await Promise.allSettled([...writes.values()]); }
  async function close() { if (closed || closing) return flush(); closing = true; await flush(); active = false; closed = true; closing = false; }
  return { setEnabled, record, flush, close, status: () => ({ enabled: active, closed, closing, pending: writes.size, directory: root }) };
}

module.exports = { createOfflineChatLogger, secureDirectory };
