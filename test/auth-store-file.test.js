'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  MAX_AUTH_STORE_BYTES,
  readAuthStoreFile,
  loadAuthStoreFile,
  writeAuthStoreFile,
  mergeAuthStores,
  resolveAuthStoreFile
} = require('../src/auth/auth-store-file');

async function makeRoot(t) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'filbot-auth-store-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  return root;
}

function account(host, username, password, updatedAt) {
  return {
    host, port: 25565, username, password,
    accountStatus: 'registered', evidence: [], updatedAt
  };
}

test('default auth store lives in data/ and migrates an existing root auth-data.json without losing credentials', async t => {
  const root = await makeRoot(t);
  const legacyPath = path.join(root, 'auth-data.json');
  const legacy = {
    version: 2,
    accounts: { 'mc.example.net:25565|Bot': account('mc.example.net', 'Bot', 'plain-secret', '2026-01-01T00:00:00.000Z') },
    serverProfiles: {}
  };
  await fsp.writeFile(legacyPath, JSON.stringify(legacy), { mode: 0o600 });

  const resolved = resolveAuthStoreFile({ root });
  const expected = path.join(root, 'data', 'auth-data.json');
  assert.equal(resolved, expected);
  assert.equal(fs.existsSync(legacyPath), false);
  assert.deepEqual(readAuthStoreFile(resolved).accounts['mc.example.net:25565|Bot'].password, 'plain-secret');
  assert.equal(fs.existsSync(path.join(root, 'data', 'auth-data.json.tmp')), false);
  if (process.platform !== 'win32') {
    assert.equal((await fsp.stat(path.dirname(resolved))).mode & 0o777, 0o700);
    assert.equal((await fsp.stat(resolved)).mode & 0o777, 0o600);
  }
});

test('when both locations exist, migration merges accounts, prefers the newest duplicate and archives the old root file inside data', async t => {
  const root = await makeRoot(t);
  const dataDirectory = path.join(root, 'data');
  await fsp.mkdir(dataDirectory, { mode: 0o700 });
  const legacyPath = path.join(root, 'auth-data.json');
  const targetPath = path.join(dataDirectory, 'auth-data.json');

  await fsp.writeFile(targetPath, JSON.stringify({
    version: 2,
    accounts: {
      'mc.example.net:25565|Shared': account('mc.example.net', 'Shared', 'target-old', '2026-01-01T00:00:00.000Z'),
      'mc.example.net:25565|OnlyTarget': account('mc.example.net', 'OnlyTarget', 'target-only', '2026-01-02T00:00:00.000Z')
    },
    serverProfiles: {}
  }), { mode: 0o600 });
  await fsp.writeFile(legacyPath, JSON.stringify({
    version: 2,
    accounts: {
      'mc.example.net:25565|Shared': account('mc.example.net', 'Shared', 'legacy-newer', '2026-02-01T00:00:00.000Z'),
      'mc.example.net:25565|OnlyLegacy': account('mc.example.net', 'OnlyLegacy', 'legacy-only', '2026-01-03T00:00:00.000Z')
    },
    serverProfiles: {}
  }), { mode: 0o600 });

  assert.equal(resolveAuthStoreFile({ root }), targetPath);
  const merged = readAuthStoreFile(targetPath);
  assert.equal(merged.accounts['mc.example.net:25565|Shared'].password, 'legacy-newer');
  assert.equal(merged.accounts['mc.example.net:25565|OnlyTarget'].password, 'target-only');
  assert.equal(merged.accounts['mc.example.net:25565|OnlyLegacy'].password, 'legacy-only');
  assert.equal(fs.existsSync(legacyPath), false);
  const archived = (await fsp.readdir(dataDirectory)).filter(name => /^auth-data\.legacy-.*\.json$/u.test(name));
  assert.equal(archived.length, 1);
  const archivedPath = path.join(dataDirectory, archived[0]);
  assert.equal(JSON.parse(await fsp.readFile(archivedPath, 'utf8')).accounts['mc.example.net:25565|Shared'].password, 'legacy-newer');
  if (process.platform !== 'win32') assert.equal((await fsp.stat(archivedPath)).mode & 0o777, 0o600);
});

test('explicit FILBOT_AUTH_FILE override is preserved and does not move the legacy default', async t => {
  const root = await makeRoot(t);
  const legacyPath = path.join(root, 'auth-data.json');
  await fsp.writeFile(legacyPath, JSON.stringify({ version: 2, accounts: {}, serverProfiles: {} }));
  const customPath = path.join(root, 'custom', 'bot-auth.json');

  assert.equal(resolveAuthStoreFile({ root, configuredPath: customPath }), customPath);
  assert.equal(fs.existsSync(legacyPath), true);
  writeAuthStoreFile(customPath, { version: 2, accounts: {}, serverProfiles: {} });
  assert.deepEqual(readAuthStoreFile(customPath).accounts, {});
});

test('auth store merge preserves non-conflicting server profiles and newer profile data', () => {
  const merged = mergeAuthStores(
    { version: 2, accounts: {}, serverProfiles: {
      'mc.example.net:25565': { updatedAt: '2026-01-01T00:00:00.000Z', value: 'old' },
      'old.example.net:25565': { value: 'destination-only' }
    } },
    { version: 2, accounts: {}, serverProfiles: {
      'mc.example.net:25565': { updatedAt: '2026-02-01T00:00:00.000Z', value: 'new' },
      'legacy.example.net:25565': { value: 'legacy-only' }
    } }
  );
  assert.equal(merged.serverProfiles['mc.example.net:25565'].value, 'new');
  assert.equal(merged.serverProfiles['old.example.net:25565'].value, 'destination-only');
  assert.equal(merged.serverProfiles['legacy.example.net:25565'].value, 'legacy-only');
});

test('symlinked legacy or destination auth stores are rejected instead of followed', async t => {
  if (process.platform === 'win32') return t.skip('Windows symlink creation may require elevated privileges');
  const root = await makeRoot(t);
  const outside = path.join(root, 'outside.json');
  await fsp.writeFile(outside, JSON.stringify({ version: 2, accounts: {}, serverProfiles: {} }));
  await fsp.symlink(outside, path.join(root, 'auth-data.json'));
  assert.throws(() => resolveAuthStoreFile({ root }), /regular, non-linked file/);
});



test('oversized authentication store writes are rejected without replacing the existing file', async t => {
  const root = await makeRoot(t);
  const target = path.join(root, 'data', 'auth-data.json');
  const existing = { version: 2, accounts: { 'mc.example.net:25565|Bot': account('mc.example.net', 'Bot', 'keep-this', '2026-01-01T00:00:00.000Z') }, serverProfiles: {} };
  writeAuthStoreFile(target, existing);
  const before = await fsp.readFile(target);
  assert.throws(
    () => writeAuthStoreFile(target, { version: 2, accounts: {}, serverProfiles: {}, oversized: 'x'.repeat(MAX_AUTH_STORE_BYTES) }),
    error => error && error.code === 'AUTH_STORE_TOO_LARGE'
  );
  assert.deepEqual(await fsp.readFile(target), before);
  const leftovers = (await fsp.readdir(path.dirname(target))).filter(name => name.includes('.tmp-'));
  assert.deepEqual(leftovers, []);
});



test('missing authentication store initializes empty state but corrupt data is preserved and fails closed', async t => {
  const root = await makeRoot(t);
  const target = path.join(root, 'data', 'auth-data.json');
  const empty = loadAuthStoreFile(target);
  assert.deepEqual(empty, { version: 2, accounts: {}, serverProfiles: {} });

  await fsp.mkdir(path.dirname(target), { recursive: true });
  const corrupted = Buffer.from('{"version":2,"accounts":');
  await fsp.writeFile(target, corrupted, { mode: 0o600 });
  assert.throws(
    () => loadAuthStoreFile(target),
    error => error && error.code === 'AUTH_STORE_READ_FAILED'
  );
  assert.deepEqual(await fsp.readFile(target), corrupted);
});
