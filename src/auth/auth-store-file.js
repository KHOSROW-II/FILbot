'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { migrateAuthStore } = require('./auth-engine');

const MAX_AUTH_STORE_BYTES = 16 * 1024 * 1024;

function isMissing(error) {
  return Boolean(error && error.code === 'ENOENT');
}

function lstatRegularFile(filePath) {
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    throw new Error('Authentication store must be a regular, non-linked file: ' + filePath);
  }
  if (stat.size > MAX_AUTH_STORE_BYTES) {
    throw new Error('Authentication store exceeds the 16 MB safety limit: ' + filePath);
  }
  return stat;
}

function ensureDirectory(directory, privateExisting = false) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error('Authentication store directory must be a real directory: ' + directory);
  }
  if (privateExisting && process.platform !== 'win32') {
    fs.chmodSync(directory, 0o700);
  }
}

function readAuthStoreFile(filePath) {
  lstatRegularFile(filePath);
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  const descriptor = fs.openSync(filePath, flags);
  try {
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_AUTH_STORE_BYTES) {
      throw new Error('Authentication store changed or is not a safe regular file: ' + filePath);
    }
    return JSON.parse(fs.readFileSync(descriptor, 'utf8'));
  } finally {
    fs.closeSync(descriptor);
  }
}

function loadAuthStoreFile(filePath) {
  try {
    return migrateAuthStore(readAuthStoreFile(filePath));
  } catch (error) {
    if (error && error.code === 'ENOENT') return migrateAuthStore();
    const refusal = new Error(
      'Authentication data could not be read safely. Refusing to replace it with an empty store. ' +
      'Preserve the original file and inspect it before restarting.'
    );
    refusal.code = 'AUTH_STORE_READ_FAILED';
    refusal.cause = error;
    throw refusal;
  }
}

function writeAuthStoreFile(filePath, value) {
  const directory = path.dirname(filePath);
  ensureDirectory(directory);
  const serialized = JSON.stringify(value, null, 2) + '\n';
  if (Buffer.byteLength(serialized, 'utf8') > MAX_AUTH_STORE_BYTES) {
    const error = new RangeError('Authentication store exceeds the 16 MB safety limit; existing data was not replaced');
    error.code = 'AUTH_STORE_TOO_LARGE';
    throw error;
  }
  const temporary = filePath + '.tmp-' + process.pid + '-' + crypto.randomBytes(8).toString('hex');
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL |
    (fs.constants.O_NOFOLLOW || 0);
  const descriptor = fs.openSync(temporary, flags, 0o600);
  try {
    fs.writeFileSync(descriptor, serialized);
    fs.fsyncSync(descriptor);
  } catch (error) {
    try { fs.closeSync(descriptor); } catch (_) {}
    try { fs.unlinkSync(temporary); } catch (_) {}
    throw error;
  }
  fs.closeSync(descriptor);
  try {
    fs.renameSync(temporary, filePath);
    if (process.platform !== 'win32') fs.chmodSync(filePath, 0o600);
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch (_) {}
    throw error;
  }
}

function chooseNewest(destination, legacy) {
  if (!destination) return legacy;
  if (!legacy) return destination;
  const destinationTime = Date.parse(destination.updatedAt || '');
  const legacyTime = Date.parse(legacy.updatedAt || '');
  if (Number.isFinite(legacyTime) &&
      (!Number.isFinite(destinationTime) || legacyTime > destinationTime)) {
    return legacy;
  }
  return destination;
}

function mergeAuthStores(destinationInput, legacyInput) {
  const destination = migrateAuthStore(destinationInput);
  const legacy = migrateAuthStore(legacyInput);
  const accounts = { ...legacy.accounts, ...destination.accounts };
  for (const [key, legacyRecord] of Object.entries(legacy.accounts)) {
    accounts[key] = chooseNewest(destination.accounts[key], legacyRecord);
  }
  const serverProfiles = { ...legacy.serverProfiles, ...destination.serverProfiles };
  for (const [key, legacyProfile] of Object.entries(legacy.serverProfiles)) {
    serverProfiles[key] = chooseNewest(destination.serverProfiles[key], legacyProfile);
  }
  return { version: 2, accounts, serverProfiles };
}

function resolveAuthStoreFile(options = {}) {
  const root = path.resolve(options.root || process.cwd());
  const configured = String(
    options.configuredPath === undefined
      ? (options.env || process.env).FILBOT_AUTH_FILE || ''
      : options.configuredPath || ''
  ).trim();

  if (configured) {
    const customPath = path.resolve(root, configured);
    ensureDirectory(path.dirname(customPath));
    lstatRegularFile(customPath);
    return customPath;
  }

  const dataDirectory = path.join(root, 'data');
  ensureDirectory(dataDirectory, true);
  const targetPath = path.join(dataDirectory, 'auth-data.json');
  const legacyPath = path.join(root, 'auth-data.json');
  const targetExists = Boolean(lstatRegularFile(targetPath));
  const legacyExists = Boolean(lstatRegularFile(legacyPath));

  if (legacyExists && !targetExists) {
    fs.renameSync(legacyPath, targetPath);
    if (process.platform !== 'win32') fs.chmodSync(targetPath, 0o600);
  } else if (legacyExists && targetExists) {
    const targetStore = readAuthStoreFile(targetPath);
    const legacyStore = readAuthStoreFile(legacyPath);
    const merged = mergeAuthStores(targetStore, legacyStore);
    writeAuthStoreFile(targetPath, merged);
    const archivePath = path.join(
      dataDirectory,
      'auth-data.legacy-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex') + '.json'
    );
    fs.renameSync(legacyPath, archivePath);
    if (process.platform !== 'win32') fs.chmodSync(archivePath, 0o600);
  }

  lstatRegularFile(targetPath);
  return targetPath;
}

module.exports = {
  MAX_AUTH_STORE_BYTES,
  readAuthStoreFile,
  loadAuthStoreFile,
  writeAuthStoreFile,
  mergeAuthStores,
  resolveAuthStoreFile
};
