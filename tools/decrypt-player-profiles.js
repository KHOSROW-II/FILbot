#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { loadEnvironment } = require('../src/bootstrap/environment');
const { scopeForServer } = require('../src/social/memory-store');
const {
  getEncryptedProfileFilename,
  decryptPlayerProfile,
  MAX_PROFILE_BYTES
} = require('../src/social/encrypted-player-profile-store');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const MAX_PLAYERS = 512;
const MAX_PLAYERS_FILE_BYTES = 32 * 1024;
const DEFAULT_DIRECTORY = path.join(PROJECT_ROOT, 'data/player-profiles');

function parseArgs(args = process.argv.slice(2)) {
  const options = {
    host: null,
    port: 25565,
    directory: DEFAULT_DIRECTORY,
    players: [],
    playersFile: null,
    output: null,
    compact: false,
    help: false
  };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--help' || flag === '-h') {
      options.help = true;
      continue;
    }
    if (flag === '--compact') { options.compact = true; continue; }
    if (!['--host', '--port', '--directory', '--player', '--players-file', '--output'].includes(flag)) {
      throw Error('Unknown argument: ' + flag);
    }
    if (seen.has(flag) && flag !== '--player') throw Error('Argument may only be supplied once: ' + flag);
    seen.add(flag);
    const value = args[++i];
    if (!value || value.startsWith('--')) throw Error('Missing value for ' + flag);
    if (flag === '--host') options.host = value;
    else if (flag === '--port') {
      if (!/^[0-9]{1,5}$/u.test(value)) throw Error('Invalid --port value.');
      options.port = Number(value);
    } else if (flag === '--directory') options.directory = path.resolve(value);
    else if (flag === '--player') options.players.push(value);
    else if (flag === '--players-file') options.playersFile = path.resolve(value);
    else if (flag === '--output') options.output = path.resolve(value);
  }
  if (options.help) return options;
  if (typeof options.host !== 'string' || !options.host.trim() || options.host.length > 253 ||
      !Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
    throw Error('Provide a valid --host and --port (default 25565).');
  }
  if (!options.players.length && !options.playersFile) throw Error('Provide at least one --player or a --players-file.');
  for (const username of options.players) {
    if (!PLAYER.test(String(username).trim())) throw Error('Invalid Minecraft username: ' + username);
  }
  return options;
}

function addPlayer(players, value) {
  const username = String(value).trim();
  if (!PLAYER.test(username)) throw Error('Invalid Minecraft username in player list: ' + username);
  const key = username.toLowerCase();
  if (!players.some(existing => existing.toLowerCase() === key)) players.push(key);
  if (players.length > MAX_PLAYERS) throw Error('Player list exceeds the limit of ' + MAX_PLAYERS + '.');
}

async function readPlayersFile(filename) {
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW;
  let handle, bytes;
  try {
    handle = await fsp.open(filename, flags);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_PLAYERS_FILE_BYTES) {
      throw Error('Players file must be a regular, non-linked file no larger than 32 KiB.');
    }
    bytes = await handle.readFile();
    if (bytes.length > MAX_PLAYERS_FILE_BYTES) throw Error('Players file exceeds 32 KiB.');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return text.split(/\r?\n/u).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  } finally {
    if (bytes) bytes.fill(0);
    if (handle) await handle.close();
  }
}
async function verifyDirectory(directory, privateDirectory = false) {
  const resolved = path.resolve(directory);
  const root = path.parse(resolved).root;
  let current = root;
  for (const part of resolved.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stat = await fsp.lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Unsafe directory path (symlink or non-directory): ' + current);
    if (privateDirectory && current === resolved && (stat.mode & 0o077) !== 0) {
      throw Error('Profile directory must have permissions 0700: ' + current);
    }
  }
}

async function readProfileFile(filename, player, server, env) {
  let handle;
  try {
    handle = await fsp.open(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0 || stat.size > MAX_PROFILE_BYTES) {
      throw Error('Unsafe profile file type, permissions, link count or size for player ' + player + '.');
    }
    const encrypted = await handle.readFile();
    if (encrypted.length > MAX_PROFILE_BYTES) {
      encrypted.fill(0);
      throw Error('Encrypted profile exceeds the size limit for player ' + player + '.');
    }
    try { return decryptPlayerProfile({ encrypted, player, server, env }); }
    finally { encrypted.fill(0); }
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  } finally {
    if (handle) await handle.close();
  }
}

async function writePrivateOutput(filename, contents) {
  const parent = path.dirname(filename);
  await verifyDirectory(parent, false);
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW;
  let handle, created = false;
  try {
    handle = await fsp.open(filename, flags, 0o600);
    created = true;
    await handle.writeFile(contents, 'utf8');
    await handle.sync();
    await handle.chmod(0o600);
  } catch (error) {
    if (created) {
      try { await fsp.unlink(filename); } catch (_) {}
    }
    throw error;
  } finally {
    if (handle) await handle.close();
  }
}
async function main(args = process.argv.slice(2), env = process.env, io = process) {
  const options = parseArgs(args);
  if (options.help) {
    io.stdout.write(
      'Usage: node tools/decrypt-player-profiles.js --host HOST [--port 25565] ' +
      '(--player USER [--player USER ...] | --players-file FILE) [--directory DIR] [--output FILE] [--compact]\n' +
      'Decrypts only the named players. Player filenames are HMAC-derived and cannot be reversed into usernames.\n' +
      'Decrypted output contains private player data; keep it secure. --output creates a new file with mode 0600 and never overwrites.\n'
    );
    return 0;
  }
  if (!fs.constants.O_NOFOLLOW) throw Error('This tool requires filesystem no-follow support.');
  if (options.playersFile) {
    const filePlayers = await readPlayersFile(options.playersFile);
    for (const player of filePlayers) addPlayer(options.players, player);
  }
  const players = [];
  for (const player of options.players) addPlayer(players, player);
  if (!players.length) throw Error('The player list is empty.');
  const server = scopeForServer(options.host.trim(), options.port);
  getEncryptedProfileFilename(players[0], server, env);
  await verifyDirectory(options.directory, true);
  const serverDirectory = path.join(options.directory, server);
  await verifyDirectory(serverDirectory, true);

  const profiles = Object.create(null);
  const missing = [];
  const errors = [];
  for (const player of players) {
    const filename = path.join(serverDirectory, getEncryptedProfileFilename(player, server, env));
    try {
      const profile = await readProfileFile(filename, player, server, env);
      if (profile) profiles[player] = profile;
      else missing.push(player);
    } catch (error) {
      errors.push({
        player,
        code: error.code || 'PROFILE_READ_FAILED',
        message: String(error.message || 'Profile read failed').replace(/[\x00-\x1f\x7f-\x9f]/gu, ' ').slice(0, 240)
      });
    }
  }
  const count = Object.keys(profiles).length;
  const result = {
    version: 1,
    server: { host: options.host.trim().toLowerCase(), port: options.port, scope: server },
    summary: { requested: players.length, decrypted: count, missing: missing.length, failed: errors.length },
    profiles,
    missing,
    errors,
    notes: missing.length ? [
      'A missing profile can mean the player has no stored profile, or that the host, port, or encryption keys do not match the original server configuration.'
    ] : []
  };
  const rendered = JSON.stringify(result, null, options.compact ? 0 : 2) + '\n';
  if (options.output) await writePrivateOutput(options.output, rendered);
  else io.stdout.write(rendered);
  return errors.length ? 2 : count ? 0 : 1;
}

if (require.main === module) {
  try { loadEnvironment(); }
  catch (error) {
    process.stderr.write('decrypt profiles: ' + String(error.message || error) + '\n');
    process.exitCode = 2;
  }
  if (!process.exitCode) {
    main().then(code => { process.exitCode = code; }, error => {
      process.stderr.write('decrypt profiles: ' + String(error.message || error).replace(/[\x00-\x1f\x7f-\x9f]/gu, ' ') + '\n');
      process.exitCode = 2;
    });
  }
}

module.exports = { parseArgs, addPlayer, readPlayersFile, verifyDirectory, readProfileFile, writePrivateOutput, main };
