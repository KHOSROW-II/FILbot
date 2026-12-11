'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { constants } = require('node:fs');
const {
  hasHighRiskProfileSecret,
  hasPrivateProfileDisclosure
} = require('../src/social/encrypted-player-profile-store');
const { extractPublicPlayerMessage } = require('../src/social/public-chat-profile');

const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_LINE_BYTES = 8192;
const MAX_MESSAGE_CHARS = 2048;

function validHost(value) {
  return typeof value === 'string' && value.trim().length > 0 &&
    value.length <= 253 && !/[\x00-\x20\x7f/\\]/u.test(value);
}

async function assertPrivateDirectory(directory) {
  const resolved = path.resolve(directory);
  const filesystemRoot = path.parse(resolved).root;
  let current = filesystemRoot;
  for (const part of resolved.slice(filesystemRoot.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    let stat;
    try { stat = await fs.lstat(current); }
    catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      const error = new Error('Offline log directory is not a real directory.');
      error.code = 'OFFLINE_LOG_UNSAFE';
      throw error;
    }
    if (current === resolved && (stat.mode & 0o077) !== 0) {
      const error = new Error('Offline log directory permissions are too broad.');
      error.code = 'OFFLINE_LOG_UNSAFE';
      throw error;
    }
  }
  return true;
}

function parseOfflineRows(text, { player, server, maxMessages = 48 } = {}) {
  const rows = text.split(/\r?\n/u);
  const messages = [];
  let malformed = 0, wrongScope = 0, skippedSensitive = 0, skippedPrivate = 0;
  for (const line of rows) {
    if (!line) continue;
    if (Buffer.byteLength(line, 'utf8') > MAX_LINE_BYTES) { malformed++; continue; }
    let row;
    try { row = JSON.parse(line); } catch (_) { malformed++; continue; }
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
        typeof row.player !== 'string' || row.player.toLowerCase() !== player.toLowerCase() ||
        row.server !== server || !['chat', 'system'].includes(row.position) ||
        typeof row.verified !== 'boolean') {
      wrongScope++;
      continue;
    }
    const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
    const rawMessage = typeof row.message === 'string'
      ? row.message.normalize('NFKC').replace(/[\x00-\x1f\x7f]/gu, ' ').replace(/\s+/gu, ' ').trim()
      : '';
    const message = rawMessage
      ? extractPublicPlayerMessage({ fallbackText: rawMessage, player }) || rawMessage
      : '';
    if (!Number.isSafeInteger(at) || at < 0 || !message || message.length > MAX_MESSAGE_CHARS) {
      malformed++;
      continue;
    }
    if (hasHighRiskProfileSecret(message)) {
      skippedSensitive++;
      continue;
    }
    if (hasPrivateProfileDisclosure(message)) {
      skippedPrivate++;
      continue;
    }
    messages.push({ at, text: message.slice(0, 256), position: row.position, verified: row.verified });
  }
  const deduplicated = [];
  const seen = new Set();
  for (const row of messages) {
    const key = row.at + '\0' + row.text;
    if (seen.has(key)) continue;
    seen.add(key);
    deduplicated.push(row);
  }
  deduplicated.sort((a, b) => a.at - b.at);
  return {
    messages: deduplicated.slice(-maxMessages).map(({ at, text }) => ({ at, text })),
    totalEligible: deduplicated.length,
    selected: Math.min(deduplicated.length, maxMessages),
    malformed,
    wrongScope,
    skippedSensitive,
    skippedPrivate
  };
}

async function readOfflineChatMessages({
  root = process.cwd(), host, port = 25565, player, maxMessages = 48
} = {}) {
  if (typeof root !== 'string' || !root || !validHost(host) ||
      !Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof player !== 'string' || !PLAYER.test(player) ||
      !Number.isInteger(maxMessages) || maxMessages < 8 || maxMessages > 120) {
    throw new TypeError('Invalid offline profile recovery scope.');
  }
  const directory = path.resolve(root, 'data', 'offline-logs');
  if (!await assertPrivateDirectory(directory)) {
    return { status: 'no_offline_logs', messages: [], totalEligible: 0, selected: 0,
      malformed: 0, wrongScope: 0, skippedSensitive: 0, skippedPrivate: 0 };
  }
  const filename = path.join(directory, player.toLowerCase() + '.jsonl');
  let before;
  try { before = await fs.lstat(filename); }
  catch (error) {
    if (error.code === 'ENOENT') {
      return { status: 'player_log_missing', messages: [], totalEligible: 0, selected: 0,
        malformed: 0, wrongScope: 0, skippedSensitive: 0, skippedPrivate: 0 };
    }
    throw error;
  }
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 ||
      (before.mode & 0o077) !== 0 || before.size > MAX_FILE_BYTES) {
    const error = new Error('Player offline-log file is unsafe or exceeds the recovery size limit.');
    error.code = 'OFFLINE_LOG_UNSAFE';
    throw error;
  }

  let handle, buffer;
  try {
    handle = await fs.open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
    const opened = await handle.stat();
    if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== before.dev ||
        opened.ino !== before.ino || (opened.mode & 0o077) !== 0 ||
        opened.size > MAX_FILE_BYTES) {
      const error = new Error('Offline log file changed while it was being opened.');
      error.code = 'OFFLINE_LOG_UNSAFE';
      throw error;
    }
    buffer = await handle.readFile();
    if (buffer.length > MAX_FILE_BYTES) {
      buffer.fill(0);
      buffer = null;
      const error = new Error('Offline log file grew beyond the recovery size limit while it was being read.');
      error.code = 'OFFLINE_LOG_UNSAFE';
      throw error;
    }
  } finally {
    if (handle) await handle.close();
  }
  try {
    const parsed = parseOfflineRows(buffer.toString('utf8'), {
      player, server: host.trim() + ':' + port, maxMessages
    });
    return { status: parsed.messages.length ? 'ready' : 'no_eligible_messages', ...parsed };
  } finally {
    if (buffer) buffer.fill(0);
  }
}

async function main(argv = process.argv.slice(2), io = process) {
  const values = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--confirm-sensitive') { values.confirmSensitive = true; continue; }
    if (!['--host', '--port', '--player'].includes(key) || i + 1 >= argv.length) {
      throw new Error('Usage: recover-player-profile.js --host HOST --port PORT --player USER --confirm-sensitive');
    }
    values[key.slice(2)] = argv[++i];
  }
  if (values.confirmSensitive !== true) throw new Error('Explicit confirmation is required before reading player chat for AI profile recovery.');
  const result = await readOfflineChatMessages({
    host: values.host, port: Number(values.port), player: values.player
  });
  io.stdout.write(JSON.stringify({
    version: 1,
    player: values.player.toLowerCase(),
    server: values.host.trim() + ':' + Number(values.port),
    ...result
  }) + '\n');
  return result.messages.length ? 0 : 1;
}

if (require.main === module) {
  main().then(code => { process.exitCode = code; }).catch(error => {
    process.stderr.write((error.code || 'RECOVERY_ERROR') + ': ' + error.message + '\n');
    process.exitCode = 2;
  });
}

module.exports = {
  MAX_FILE_BYTES, MAX_LINE_BYTES, parseOfflineRows, readOfflineChatMessages, main
};
