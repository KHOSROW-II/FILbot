'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  TOOL_CATALOG, getDeveloperToolCatalog, listStoredProfilePlayers, buildInvocation, runDeveloperTool
} = require('../src/web/developer-tools');
const { createEncryptedPlayerProfileStore } = require('../src/social/encrypted-player-profile-store');
const { scopeForServer } = require('../src/social/memory-store');

const HOST = 'developer-tools.example';
const PORT = 25565;
const KEYS = {
  FILBOT_PROFILE_ENCRYPTION_KEY: '0123456789abcdef',
  FILBOT_PROFILE_DECRYPTION_KEY_1: '0123456789abcdef0123456789abcdef',
  FILBOT_PROFILE_DECRYPTION_KEY_2: 'fedcba9876543210fedcba9876543210'
};

async function profileFixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-dev-tools-'));
  const directory = path.join(root, 'data', 'player-profiles');
  const store = createEncryptedPlayerProfileStore({
    directory, server: scopeForServer(HOST, PORT), env: KEYS
  });
  await store.initialize();
  await store.recordPublicMessage({ player: 'Alice', message: 'A private profile fixture message' });
  await store.recordPublicMessage({ player: 'Bob', message: 'Another profile fixture message' });
  await store.close();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, directory };
}

test('developer tool catalog contains only fixed repository utilities and exposes disabled tests', () => {
  const catalog = getDeveloperToolCatalog();
  assert.ok(catalog.some(tool => tool.id === 'decrypt-player-profiles' && tool.enabled));
  assert.ok(catalog.some(tool => tool.id === 'run-tests' && !tool.enabled));
  assert.equal(catalog.some(tool => tool.script.includes('logs-follow-managed')), false);
  assert.equal(TOOL_CATALOG.some(tool => tool.id === '../start'), false);
});

test('profile selector lists only known candidates whose encrypted profile exists', async t => {
  const fixture = await profileFixture(t);
  const names = await listStoredProfilePlayers({
    root: fixture.root, host: HOST, port: PORT,
    candidates: ['Alice', 'Bob', 'Carol', '../invalid', 'alice'], env: KEYS
  });
  assert.deepEqual(names, ['alice', 'bob']);
});

test('profile decrypt runs the existing safe decrypt utility for one selected player', async t => {
  const fixture = await profileFixture(t);
  const result = await runDeveloperTool({
    name: 'decrypt-player-profiles',
    arguments: { player: 'Alice', confirmSensitive: true },
    root: fixture.root, host: HOST, port: PORT, env: KEYS
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.document.summary.decrypted, 1);
  assert.equal(result.document.profiles.alice.player, 'alice');
  assert.match(result.document.profiles.alice.recentMessages[0].text, /private profile fixture message/);
  assert.deepEqual(result.document.missing, []);
  const encryptedDirectory = path.join(fixture.directory, scopeForServer(HOST, PORT));
  const names = await fs.readdir(encryptedDirectory);
  assert.equal(names.filter(name => name.endsWith('.json.enc')).length, 2);
});

test('developer tool invocations are allowlisted and log recovery stays read-only', () => {
  const recovery = buildInvocation('logs-admin', { action: 'recover' });
  assert.deepEqual(recovery.args, ['recover']);
  assert.equal(recovery.args.includes('--apply'), false);
  assert.equal(buildInvocation('diagnose', {}, { host: HOST, port: PORT }).args.join(' '), HOST + ' 25565');
  const recoveryWithUnexpectedWriteFlag = buildInvocation('logs-admin', { action: 'recover', apply: true });
  assert.deepEqual(recoveryWithUnexpectedWriteFlag.args, ['recover']);
  assert.throws(() => buildInvocation('run-tests', {}), /Unknown or unavailable/);
  assert.throws(() => buildInvocation('apply-pathfinder-patch', { confirmed: false }), /Confirm/);
  assert.throws(() => buildInvocation('logs-range', {
    from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z', limit: 251
  }), /between 1 and 250/);
});

test('decrypt tool rejects arbitrary player selectors and missing keys', async t => {
  const fixture = await profileFixture(t);
  await assert.rejects(runDeveloperTool({
    name: 'decrypt-player-profiles', arguments: { player: '../Alice', confirmSensitive: true },
    root: fixture.root, host: HOST, port: PORT, env: KEYS
  }), /valid Minecraft player/);
  await assert.rejects(runDeveloperTool({
    name: 'decrypt-player-profiles', arguments: { player: 'Alice' },
    root: fixture.root, host: HOST, port: PORT, env: KEYS
  }), /Confirm.*private player data/i);
  await assert.rejects(runDeveloperTool({
    name: 'decrypt-player-profiles', arguments: { player: 'Alice', confirmSensitive: true },
    root: fixture.root, host: HOST, port: PORT, env: {}
  }), /profile encryption keys/i);
});


test('emergency player-profile recovery is sensitive, confirmation-gated and delegates to the live runtime', async () => {
  const tool = getDeveloperToolCatalog().find(item => item.id === 'recover-player-profile');
  assert.ok(tool && tool.enabled && tool.sensitive);
  assert.equal(tool.script, 'recover-player-profile.js');
  assert.ok(tool.fields.some(field => field.name === 'confirmSensitive' && field.required));

  await assert.rejects(runDeveloperTool({
    name: 'recover-player-profile',
    arguments: { player: 'Alice' },
    host: HOST, port: PORT,
    recoverPlayerProfile: async () => ({ status: 'should_not_run' })
  }), /authorize AI analysis/);

  let received = null;
  const result = await runDeveloperTool({
    name: 'recover-player-profile',
    arguments: { player: 'Alice', confirmSensitive: true },
    root: '/runtime/FILbot', host: HOST, port: PORT,
    recoverPlayerProfile: async input => {
      received = input;
      return { status: 'recovered', saved: 2 };
    }
  });
  assert.deepEqual(received, { player: 'Alice', root: '/runtime/FILbot', host: HOST, port: PORT });
  assert.deepEqual(result, { status: 'recovered', saved: 2 });

  await assert.rejects(runDeveloperTool({
    name: 'recover-player-profile',
    arguments: { player: '../Alice', confirmSensitive: true },
    host: HOST, port: PORT,
    recoverPlayerProfile: async () => ({ status: 'should_not_run' })
  }), /valid Minecraft player/);
});
