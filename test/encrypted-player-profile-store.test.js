'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  createEncryptedPlayerProfileStore,
  readKeyMaterial
} = require('../src/social/encrypted-player-profile-store');
const { scopeForServer } = require('../src/social/memory-store');
const KEY_ENV = {
  FILBOT_PROFILE_ENCRYPTION_KEY: '0123456789abcdef',
  FILBOT_PROFILE_DECRYPTION_KEY_1: '0123456789abcdef0123456789abcdef',
  FILBOT_PROFILE_DECRYPTION_KEY_2: 'fedcba9876543210fedcba9876543210'
};
async function fixture(t, env = KEY_ENV) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-private-profile-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let time = 2_000_000_000_000;
  const now = () => time;
  const server = scopeForServer('profiles.example', 25565);
  let store = createEncryptedPlayerProfileStore({ directory, server, env, now });
  await store.initialize();
  t.after(async () => { try { await store.close(); } catch (_) {} });
  return {
    directory, server, now, advance(ms) { time += ms; },
    get store() { return store; },
    async reopen(nextEnv = env) {
      await store.close();
      store = createEncryptedPlayerProfileStore({ directory, server, env: nextEnv, now });
      await store.initialize();
      return store;
    }
  };
}
test('profile key configuration requires all three fixed-length inputs', () => {
  assert.equal(readKeyMaterial({}).enabled, false);
  assert.throws(() => readKeyMaterial({ FILBOT_PROFILE_ENCRYPTION_KEY: KEY_ENV.FILBOT_PROFILE_ENCRYPTION_KEY }), { code: 'PROFILE_KEY_CONFIGURATION_INVALID' });
  assert.equal(readKeyMaterial(KEY_ENV).enabled, true);
});
test('per-player JSON profiles are encrypted, private, durable and keyed to server plus username', async t => {
  const f = await fixture(t);
  await f.store.recordPublicMessage({ player: 'Alice', message: 'hello @Bob', mentionedPlayers: ['Bob'] });
  const publicProfile = await f.store.get('Alice');
  assert.equal(publicProfile.recentMessages.length, 1);
  assert.equal(publicProfile.recentMessages[0].text, 'hello @Bob');
  const profileTime = f.now();
  const semanticWrite = await f.store.recordSemanticFacts({ player: 'Alice', facts: [{
    at: profileTime, category: 'social_behavior', value: 'Often helps other players',
    confidence: 'strong', evidence: ['hello @Bob', 'I help new players every day.'], expiresAt: null
  }, {
    at: profileTime, category: 'psychology_inferred', value: 'Patient and collaborative',
    confidence: 'strong', evidence: ['hello @Bob', 'I enjoy building together with new players.'], expiresAt: null
  }, {
    at: profileTime, category: 'psychology_inferred', value: 'Possibly impatient',
    confidence: 'tentative', evidence: ['hello @Bob', 'I help new players every day.'], expiresAt: null
  }, {
    at: profileTime, category: 'mood', value: 'happy', confidence: 'explicit',
    evidence: ['hello @Bob'], expiresAt: profileTime + 86400000
  }] });
  assert.equal(semanticWrite.saved, 3);
  const profiled = await f.store.get('Alice');
  assert.equal(profiled.semanticFacts.length, 3);
  assert.equal(profiled.psychology.inferredTraits[0].text, 'Patient and collaborative');
  assert.equal(profiled.psychology.inferredTraits[0].source, 'observed_interaction');
  assert.equal(profiled.socialBehavior.patterns[0].text, 'Often helps other players');
  await f.store.recordPersonalData({ player: 'Alice', message: 'I have two dogs' });
  await f.store.recordPersonalData({ player: 'Alice', message: 'I am introverted' });
  await f.store.recordPersonalData({ player: 'Alice', message: 'I feel happy' });
  await f.store.recordPersonalData({ player: 'Alice', message: 'my phone number is +1 202 555 0142' });
  await f.store.recordPersonalData({ player: 'Alice', message: 'my address is 12 Private Street' });
  const profile = await f.store.get('Alice');
  assert.deepEqual(profile.personalMemories.map(item => item.text), ['I have two dogs', 'I am introverted']);
  assert.equal(profile.psychology.selfDescriptions[0].text, 'introverted');
  assert.equal(profile.mood.selfReports[0].text, 'happy');
  assert.equal(profile.physical.phoneNumbers[0], '+1 202 555 0142');
  assert.equal(profile.physical.addresses[0], '12 Private Street');
  await f.store.recordPersonalData({ player: 'Alice', message: 'I once visited Paris with my family' });
  await f.store.recordPersonalData({ player: 'Alice', message: 'یادم میاد که تابستان شمال بودیم' });
  const autobiographical = await f.store.get('Alice');
  assert.ok(autobiographical.personalMemories.some(item => item.text === 'visited Paris with my family'));
  assert.ok(autobiographical.personalMemories.some(item => item.text === 'تابستان شمال بودیم'));
  assert.equal(profile.socialBehavior.publicMessages, 1);
  assert.deepEqual(profile.socialBehavior.conversationPartners.map(item => item.username), ['Bob']);
  await f.store.recordPersonalData({ player: 'Alice', message: 'شماره تلفنم 09120000000' });
  await f.store.recordPersonalData({ player: 'Alice', message: 'آدرسم خیابان نمونه پلاک ۱۲' });
  await f.store.recordPersonalData({ player: 'Alice', message: 'من درونگرا هستم' });
  const persian = await f.store.get('Alice');
  assert.equal(persian.physical.phoneNumbers.at(-1), '09120000000');
  assert.equal(persian.physical.addresses.at(-1), 'خیابان نمونه پلاک ۱۲');
  assert.ok(persian.psychology.selfDescriptions.some(item => item.text === 'درونگرا'));
  assert.equal((await f.store.recordPersonalData({ player: 'Alice', message: 'remember my phone number is 555-123-4567' })).accepted, false,
    'the legacy remember-command syntax is not a storage trigger');

  const serverDirectory = path.join(f.directory, f.server);
  const files = await fs.readdir(serverDirectory);
  const profileFiles = files.filter(name => name.endsWith('.json.enc'));
  assert.equal(profileFiles.length, 1);
  assert.doesNotMatch(profileFiles[0], /Alice|Bob/u);
  const encrypted = await fs.readFile(path.join(serverDirectory, profileFiles[0]), 'utf8');
  for (const secret of ['introverted', 'Private Street', '+1 202 555 0142', 'two dogs']) assert.equal(encrypted.includes(secret), false);
  assert.equal((await fs.stat(serverDirectory)).mode & 0o077, 0);
  assert.equal((await fs.stat(path.join(serverDirectory, profileFiles[0]))).mode & 0o077, 0);
  assert.equal(await f.store.get('Bob'), null);
  assert.equal((await f.store.get('alice')).player, 'alice');

  const firstMessageId = publicProfile.recentMessages[0].id;
  assert.equal(firstMessageId, 1);
  const marked = await f.store.markSemanticMessagesAnalyzed({ player: 'Alice', throughMessageId: firstMessageId });
  assert.equal(marked.accepted, true);
  await f.store.recordPublicMessage({ player: 'Alice', message: 'I like redstone.' });
  assert.equal((await f.store.get('Alice')).recentMessages.at(-1).id, 2);

  await f.reopen();
  const reopened = await f.store.get('Alice');
  assert.equal(reopened.physical.phoneNumbers[0], '+1 202 555 0142');
  assert.ok(reopened.semanticFacts.some(item => item.value === 'Often helps other players'));
  assert.equal(reopened.lastAnalyzedMessageId, 1, 'the analysis cursor survives restart');
  assert.deepEqual(reopened.recentMessages.map(item => item.id), [1, 2]);
});
test('closeness requires long-term reciprocal interaction across multiple days', async t => {
  const f = await fixture(t);
  for (let day = 0; day < 4; day++) {
    if (day) f.advance(24 * 60 * 60 * 1000);
    await f.store.recordJoin('Alice');
    await f.store.recordPublicMessage({ player: 'Alice', message: 'thanks @FILbot', mentionedPlayers: ['FILbot'] });
    for (let turn = 0; turn < 3; turn++) {
      await f.store.recordBotInteraction({ player: 'Alice', message: 'thanks, that helps' });
      if (turn < 2) f.advance(60 * 1000);
    }
  }
  const relationship = await f.store.relationship('Alice');
  assert.equal(relationship.level, 'close');
  assert.ok(relationship.evidence.botInteractions >= 10);
  assert.ok(relationship.evidence.activeDays >= 4);
  assert.ok(relationship.evidence.followups >= 3);
  assert.equal((await f.store.relationship('Bob')).level, 'new');
});
test('missing keys disable encrypted profiles and tampered ciphertext cannot be read', async t => {
  const f = await fixture(t);
  const missing = createEncryptedPlayerProfileStore({ directory: f.directory + '-no-key', server: f.server, env: {}, now: f.now });
  assert.equal((await missing.initialize()).enabled, false);
  assert.equal(await missing.get('Alice'), null);
  await missing.close();

  await f.store.recordPersonalData({ player: 'Alice', message: 'my phone number is +1 202 555 0142' });
  const serverDirectory = path.join(f.directory, f.server);
  const file = (await fs.readdir(serverDirectory)).find(name => name.endsWith('.json.enc'));
  const filename = path.join(serverDirectory, file);
  const envelope = JSON.parse(await fs.readFile(filename, 'utf8'));
  envelope.tag = Buffer.from(envelope.tag, 'base64').map((byte, index) => index === 0 ? byte ^ 1 : byte).toString('base64');
  await fs.writeFile(filename, JSON.stringify(envelope), { mode: 0o600 });
  await assert.rejects(f.store.get('Alice'), { code: 'PROFILE_DECRYPT_FAILED' });
});
test('invalid partial key configuration degrades profile storage without a plaintext fallback', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-invalid-key-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createEncryptedPlayerProfileStore({
    directory, server: scopeForServer('invalid.example', 25565),
    env: { FILBOT_PROFILE_ENCRYPTION_KEY: '0123456789abcdef' }
  });
  await assert.rejects(store.initialize(), { code: 'PROFILE_KEY_CONFIGURATION_INVALID' });
  assert.equal(store.status().enabled, false);
  await store.close();
});
