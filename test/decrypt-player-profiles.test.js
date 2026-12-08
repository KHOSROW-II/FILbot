'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  createEncryptedPlayerProfileStore,
  decryptPlayerProfile
} = require('../src/social/encrypted-player-profile-store');
const { scopeForServer } = require('../src/social/memory-store');

const ROOT = path.resolve(__dirname, '..');
const TOOL = path.join(ROOT, 'tools/decrypt-player-profiles.js');
const HOST = 'profiles.example';
const PORT = 25565;
const KEYS = {
  FILBOT_PROFILE_ENCRYPTION_KEY: '0123456789abcdef',
  FILBOT_PROFILE_DECRYPTION_KEY_1: '0123456789abcdef0123456789abcdef',
  FILBOT_PROFILE_DECRYPTION_KEY_2: 'fedcba9876543210fedcba9876543210'
};

async function fixture(t) {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-profile-decrypt-'));
  const directory = path.join(temporary, 'player-profiles');
  const server = scopeForServer(HOST, PORT);
  const store = createEncryptedPlayerProfileStore({ directory, server, env: KEYS });
  await store.initialize();
  t.after(async () => { try { await store.close(); } catch (_) {} });
  return { temporary, directory, server, store };
}

function runTool(args, env = KEYS) {
  return spawnSync(process.execPath, [TOOL, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...env }
  });
}

test('developer CLI decrypts the named player profile without modifying its ciphertext', async t => {
  const f = await fixture(t);
  await f.store.recordPublicMessage({ player: 'Alice', message: 'Hello from Alice' });
  await f.store.recordPersonalData({ player: 'Alice', message: 'I once visited Paris with my family' });
  await f.store.recordPublicMessage({ player: 'Bob', message: 'Bob must not be included' });
  const serverDirectory = path.join(f.directory, f.server);
  const encryptedNames = await fs.readdir(serverDirectory);
  const encryptedBefore = await Promise.all(encryptedNames.filter(name => name.endsWith('.json.enc')).map(async name =>
    [name, await fs.readFile(path.join(serverDirectory, name), 'utf8')]));
  await f.store.close();

  const result = runTool(['--host', HOST, '--port', String(PORT), '--directory', f.directory, '--player', 'Alice']);
  assert.equal(result.status, 0, result.stderr);
  const document = JSON.parse(result.stdout);
  assert.equal(document.summary.decrypted, 1);
  assert.equal(document.profiles.alice.player, 'alice');
  assert.equal(document.profiles.alice.recentMessages[0].text, 'Hello from Alice');
  assert.ok(document.profiles.alice.personalMemories.some(item => item.text.includes('Paris')));
  assert.deepEqual(document.missing, []);
  for (const [name, before] of encryptedBefore) {
    assert.equal(await fs.readFile(path.join(serverDirectory, name), 'utf8'), before);
  }
});

test('players-file input and private output are supported; existing output is never overwritten', async t => {
  const f = await fixture(t);
  await f.store.recordPublicMessage({ player: 'Alice', message: 'private export fixture' });
  await f.store.close();

  const playersFile = path.join(f.temporary, 'players.txt');
  const output = path.join(f.temporary, 'decrypted.json');
  await fs.writeFile(playersFile, '# usernames\nAlice\nalice\nBob\n', { mode: 0o600 });
  const args = ['--host', HOST, '--port', String(PORT), '--directory', f.directory,
    '--players-file', playersFile, '--output', output];
  const result = runTool(args);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  const document = JSON.parse(await fs.readFile(output, 'utf8'));
  assert.equal(document.summary.requested, 2);
  assert.equal(document.summary.decrypted, 1);
  assert.deepEqual(document.missing, ['bob']);
  if (process.platform !== 'win32') assert.equal((await fs.stat(output)).mode & 0o077, 0);

  const second = runTool(args);
  assert.equal(second.status, 2);
  assert.match(second.stderr, /EEXIST|exist|file already/i);
  assert.equal(JSON.parse(await fs.readFile(output, 'utf8')).summary.decrypted, 1);
});

test('wrong encryption keys cannot decrypt ciphertext and are reported as an unmatched profile lookup', async t => {
  const f = await fixture(t);
  await f.store.recordPublicMessage({ player: 'Alice', message: 'must remain encrypted' });
  const serverDirectory = path.join(f.directory, f.server);
  const filename = (await fs.readdir(serverDirectory)).find(name => name.endsWith('.json.enc'));
  const encrypted = await fs.readFile(path.join(serverDirectory, filename));
  await f.store.close();
  const wrongKeys = {
    ...KEYS,
    FILBOT_PROFILE_ENCRYPTION_KEY: 'ffffffffffffffff'
  };
  assert.throws(() => decryptPlayerProfile({
    encrypted, player: 'Alice', server: f.server, env: wrongKeys
  }), { code: 'PROFILE_DECRYPT_FAILED' });

  const result = runTool(['--host', HOST, '--port', String(PORT), '--directory', f.directory, '--player', 'Alice'], wrongKeys);
  assert.equal(result.status, 1);
  const document = JSON.parse(result.stdout);
  assert.equal(document.summary.missing, 1);
  assert.equal(document.summary.failed, 0);
  assert.match(document.notes[0], /keys do not match/i);
  assert.equal(JSON.stringify(document).includes('must remain encrypted'), false);
});

test('invalid player names and absent player selectors are rejected', async () => {
  assert.throws(() => require('../tools/decrypt-player-profiles').parseArgs(['--host', HOST]), /player|players-file/i);
  assert.throws(() => require('../tools/decrypt-player-profiles').parseArgs([
    '--host', HOST, '--player', '../Alice'
  ]), /Invalid Minecraft username/i);
});
