'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  createEncryptedPlayerProfileStore,
  validateProfile
} = require('../src/social/encrypted-player-profile-store');
const { scopeForServer } = require('../src/social/memory-store');

const HOST = 'profile-regression.example';
const PORT = 25565;
const KEYS = {
  FILBOT_PROFILE_ENCRYPTION_KEY: '0123456789abcdef',
  FILBOT_PROFILE_DECRYPTION_KEY_1: '0123456789abcdef0123456789abcdef',
  FILBOT_PROFILE_DECRYPTION_KEY_2: 'fedcba9876543210fedcba9876543210'
};

async function fixture(t, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-profile-regression-'));
  const server = scopeForServer(HOST, PORT);
  let time = 2_000_000_000_000;
  let stageWrites = 0;
  const io = new Proxy(fs, {
    get(target, property) {
      if (property === 'open') return async (filename, ...args) => {
        if (String(filename).includes('.stage-')) stageWrites++;
        return fs.open(filename, ...args);
      };
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
  const store = createEncryptedPlayerProfileStore({
    directory, server, env: options.env || KEYS, now: () => time, io
  });
  await store.initialize();
  t.after(async () => {
    try { await store.close(); } catch (_) {}
    await fs.rm(directory, { recursive: true, force: true });
  });
  return {
    directory, server, store,
    advance(ms) { time += ms; },
    writes() { return stageWrites; },
    resetWrites() { stageWrites = 0; },
    profileDirectory: path.join(directory, server)
  };
}

test('public observation performs one encrypted write, preserves duplicate events, and extracts explicit data atomically', async t => {
  const f = await fixture(t);

  const privateObservation = await f.store.observePublicMessage({
    player: 'Alice',
    message: 'My phone number is +1 202 555 0142',
    mentionedPlayers: ['Bob']
  });
  assert.equal(privateObservation.accepted, true);
  assert.equal(privateObservation.personalDataAccepted, true);
  assert.equal(privateObservation.extractable, false);
  assert.equal(f.writes(), 1, 'profile facts and social counters share one encrypted transaction');

  const afterPrivate = await f.store.get('Alice');
  assert.equal(afterPrivate.recentMessages.length, 0, 'raw phone disclosure is not retained in the semantic extraction buffer');
  assert.deepEqual(afterPrivate.physical.phoneNumbers, ['+1 202 555 0142']);
  assert.equal(afterPrivate.socialBehavior.publicMessages, 1);

  f.resetWrites();
  const first = await f.store.observePublicMessage({
    player: 'Alice', message: 'Hello everyone', mentionedPlayers: ['Bob', 'Bob', 'Alice', '../unsafe']
  });
  const second = await f.store.observePublicMessage({
    player: 'Alice', message: 'Hello everyone', mentionedPlayers: ['Bob']
  });
  assert.equal(first.extractable, true);
  assert.equal(second.extractable, true);
  assert.equal(f.writes(), 2, 'each public event is exactly one encrypted write');
  const profile = await f.store.get('Alice');
  assert.equal(profile.recentMessages.length, 2, 'identical messages in the same millisecond remain separate events');
  assert.deepEqual(profile.recentMessages.map(item => item.text), ['Hello everyone', 'Hello everyone']);
  assert.deepEqual(profile.recentMessages[0].mentions, ['bob']);
  assert.equal(profile.socialBehavior.publicMessages, 3);
  assert.equal(profile.socialBehavior.conversationPartners.length, 1);
  assert.equal(profile.socialBehavior.conversationPartners[0].count, 2,
    'duplicate @mentions within one message count as one mention');
});

test('explicit addresses and physical attributes are encrypted but not retained as model-extraction messages', async t => {
  const f = await fixture(t);
  const address = await f.store.observePublicMessage({
    player: 'Alice', message: 'My address is 12 Private Street'
  });
  const age = await f.store.observePublicMessage({
    player: 'Alice', message: 'My age is 21'
  });
  const profile = await f.store.get('Alice');
  assert.equal(address.extractable, false);
  assert.equal(age.extractable, false);
  assert.deepEqual(profile.physical.addresses, ['12 Private Street']);
  assert.ok(profile.physical.other.includes('age: 21'));
  assert.equal(profile.recentMessages.length, 0);
});

test('sensitive origin, family, health and identity disclosures are withheld from semantic extraction', async t => {
  const f = await fixture(t);
  const disclosures = [
    "I'm from Sweden",
    'I have a daughter',
    'I am Muslim',
    'I have diabetes',
    'My hometown is Tehran'
  ];
  for (const message of disclosures) {
    const observation = await f.store.observePublicMessage({ player: 'Alice', message });
    assert.equal(observation.extractable, false, message);
  }
  const profile = await f.store.get('Alice');
  assert.equal(profile.recentMessages.length, 0);
});

test('recognized personal disclosures remain encrypted and never enter the semantic extraction buffer', async t => {
  const f = await fixture(t);
  const disclosures = [
    'I am introverted',
    'I feel sad today',
    'I have two dogs',
    'I was born in Tehran'
  ];
  for (const message of disclosures) {
    const result = await f.store.observePublicMessage({ player: 'Alice', message });
    assert.equal(result.accepted, true);
    assert.equal(result.extractable, false, message);
  }
  const profile = await f.store.get('Alice');
  assert.equal(profile.recentMessages.length, 0);
  assert.ok(profile.psychology.selfDescriptions.some(item => /introverted/i.test(item.text)));
  assert.ok(profile.mood.selfReports.some(item => /sad/i.test(item.text)));
  assert.ok(profile.personalMemories.some(item => /two dogs/i.test(item.text)));
  assert.ok(profile.personalMemories.some(item => /Tehran/i.test(item.text)));
});

test('profile validation accepts real calendar days and rejects impossible day keys', async t => {
  const f = await fixture(t);
  await f.store.recordJoin('Calendar');
  const profile = await f.store.get('Calendar');
  assert.equal(validateProfile(profile, 'calendar'), true);
  profile.socialBehavior.publicDays = ['2026-12-11'];
  assert.equal(validateProfile(profile, 'calendar'), true);
  profile.socialBehavior.publicDays = ['2026-02-31'];
  assert.equal(validateProfile(profile, 'calendar'), false);
  profile.socialBehavior.publicDays = ['2026/12/11'];
  assert.equal(validateProfile(profile, 'calendar'), false);
  profile.socialBehavior.publicDays = ['2026-12-11', '2026-12-10', '2026-12-11'];
  assert.equal(validateProfile(profile, 'calendar'), true);
});

test('profile timestamps match the supported YYYY-MM-DD date-key range', async t => {
  const f = await fixture(t);
  f.advance(253402300799999 - f.now());
  await f.store.recordJoin('Boundary');
  const profile = await f.store.get('Boundary');
  assert.equal(profile.socialBehavior.publicDays.at(-1), '9999-12-31');
  assert.equal(validateProfile(profile, 'boundary'), true);

  f.advance(1);
  await assert.rejects(f.store.recordJoin('TooLate'), { code: 'PROFILE_WRITE_FAILED' });
  assert.equal(await f.store.get('TooLate'), null);
});

test('semantic fact updates are reported separately from newly-created facts', async t => {
  const f = await fixture(t);
  const at = f.now();
  const first = await f.store.recordSemanticFacts({ player: 'Alice', facts: [{
    at, category: 'interest', value: 'redstone', confidence: 'strong',
    evidence: ['I like redstone farms.'], expiresAt: null
  }] });
  f.advance(1000);
  const second = await f.store.recordSemanticFacts({ player: 'Alice', facts: [{
    at: at + 1000, category: 'interest', value: 'Redstone', confidence: 'explicit',
    evidence: ['I build redstone farms every week.'], expiresAt: null
  }] });
  assert.equal(first.saved, 1);
  assert.equal(second.saved, 0);
  assert.equal(second.updated, 1);
  f.resetWrites();
  const unchanged = await f.store.recordSemanticFacts({ player: 'Alice', facts: [{
    at: at + 1000, category: 'interest', value: 'Redstone', confidence: 'explicit',
    evidence: ['I build redstone farms every week.'], expiresAt: null
  }] });
  assert.deepEqual(unchanged, { saved: 0, updated: 0, total: 1 });
  assert.equal(f.writes(), 0, 'identical semantic facts do not rewrite the encrypted profile');
  const profile = await f.store.get('Alice');
  assert.equal(profile.semanticFacts.length, 1);
  assert.equal(profile.semanticFacts[0].confidence, 'explicit');
});

test('unrecognized personal-data statements do not create an empty profile or rewrite an existing profile', async t => {
  const f = await fixture(t);
  const ignored = await f.store.recordPersonalData({ player: 'Alice', message: 'hello there' });
  assert.deepEqual(ignored, { accepted: false });
  assert.equal(await f.store.get('Alice'), null);
  assert.equal(f.writes(), 0);

  await f.store.recordJoin('Alice');
  const filename = (await fs.readdir(f.profileDirectory)).find(name => name.endsWith('.json.enc'));
  const before = await fs.readFile(path.join(f.profileDirectory, filename));
  f.resetWrites();
  const secondIgnored = await f.store.recordPersonalData({ player: 'Alice', message: 'remember my phone number is 555-123-4567' });
  const after = await fs.readFile(path.join(f.profileDirectory, filename));
  assert.deepEqual(secondIgnored, { accepted: false });
  assert.equal(f.writes(), 0, 'a rejected extraction does not produce an encrypted rewrite');
  assert.deepEqual(after, before);
});

test('generic number and payment-card disclosures are not misclassified as phone numbers or memories', async t => {
  const f = await fixture(t);
  assert.deepEqual(
    await f.store.recordPersonalData({ player: 'Alice', message: 'my number is 6037 9912 1234 5678' }),
    { accepted: false }
  );
  assert.deepEqual(
    await f.store.recordPersonalData({ player: 'Alice', message: 'شماره کارت من 6037991212345678 است' }),
    { accepted: false }
  );
  assert.deepEqual(
    await f.store.recordPersonalData({ player: 'Alice', message: 'My password is hunter2' }),
    { accepted: false }
  );
  assert.equal(await f.store.get('Alice'), null);

  const privateObservation = await f.store.observePublicMessage({
    player: 'Alice', message: 'شماره کارت من 6037991212345678 است'
  });
  assert.equal(privateObservation.extractable, false);
  const profile = await f.store.get('Alice');
  assert.equal(profile.recentMessages.length, 0);
  assert.equal(profile.physical.phoneNumbers.length, 0);
  assert.equal(profile.personalMemories.length, 0);
});

test('startup removes safe orphaned staging files and refuses unsafe ones', async t => {
  const f = await fixture(t);
  await f.store.close();

  const safeName = 'a'.repeat(64) + '.json.enc.stage-' + 'b'.repeat(24) + '.tmp';
  const safePath = path.join(f.profileDirectory, safeName);
  await fs.writeFile(safePath, '{"encrypted":"orphan"}', { mode: 0o600 });
  const restarted = createEncryptedPlayerProfileStore({
    directory: f.directory, server: f.server, env: KEYS, now: () => Date.UTC(2026, 0, 1)
  });
  await restarted.initialize();
  await assert.rejects(fs.access(safePath), { code: 'ENOENT' });
  await restarted.close();

  const unsafeName = 'c'.repeat(64) + '.json.enc.stage-' + 'd'.repeat(24) + '.tmp';
  const unsafePath = path.join(f.profileDirectory, unsafeName);
  await fs.writeFile(unsafePath, '{"unsafe":true}', { mode: 0o644 });
  const unsafeRestart = createEncryptedPlayerProfileStore({
    directory: f.directory, server: f.server, env: KEYS, now: () => Date.UTC(2026, 0, 1)
  });
  await assert.rejects(unsafeRestart.initialize(), { code: 'PROFILE_CORRUPT' });
  await assert.doesNotReject(fs.access(unsafePath));
  await unsafeRestart.close();
});

test('clear validates the complete profile set before deleting any encrypted file', async t => {
  const f = await fixture(t);
  await f.store.recordJoin('Alice');
  await f.store.recordJoin('Bob');
  const filesBefore = (await fs.readdir(f.profileDirectory)).filter(name => name.endsWith('.json.enc'));
  assert.equal(filesBefore.length, 2);

  let rogue = 'a'.repeat(64) + '.json.enc';
  if (filesBefore.includes(rogue)) rogue = 'b'.repeat(64) + '.json.enc';
  const roguePath = path.join(f.profileDirectory, rogue);
  await fs.writeFile(roguePath, '{"unsafe":true}', { mode: 0o644 });

  await assert.rejects(f.store.clear(), { code: 'PROFILE_CORRUPT' });
  for (const filename of filesBefore) {
    await fs.access(path.join(f.profileDirectory, filename));
  }
  assert.equal((await fs.readdir(f.profileDirectory)).filter(name => name.endsWith('.json.enc')).length, 3,
    'failed preflight must not partially clear valid players');
  await fs.unlink(roguePath);

  assert.equal(await f.store.clear(), 2);
  assert.equal((await fs.readdir(f.profileDirectory)).filter(name => name.endsWith('.json.enc')).length, 0);
});

test('profile validation tolerates persisted key order and rejects non-string identities and negative timestamps', async t => {
  const f = await fixture(t);
  await f.store.recordJoin('Alice');
  const profile = await f.store.get('Alice');
  profile.physical = Object.fromEntries(Object.entries(profile.physical).reverse());
  profile.socialBehavior = Object.fromEntries(Object.entries(profile.socialBehavior).reverse());
  assert.equal(validateProfile(profile, 'alice'), true);
  assert.equal(validateProfile(profile, 42), false);
  assert.equal(await f.store.get(42).catch(error => error.name), 'TypeError');
  assert.deepEqual(await f.store.recordPublicMessage({ player: 42, message: 'hello' }), null);
  profile.createdAt = -1;
  assert.equal(validateProfile(profile, 'alice'), false);
});

test('repeating identical local personal data and a duplicate join at the same timestamp do not rewrite the profile', async t => {
  const f = await fixture(t);
  const first = await f.store.recordPersonalData({ player: 'Alice', message: 'I am introverted' });
  assert.deepEqual(first, { accepted: true });
  assert.equal(f.writes(), 1);
  f.resetWrites();
  const repeated = await f.store.recordPersonalData({ player: 'Alice', message: 'I am introverted' });
  assert.deepEqual(repeated, { accepted: true });
  assert.equal(f.writes(), 0);

  await f.store.recordJoin('Alice');
  f.resetWrites();
  await f.store.recordJoin('Alice');
  assert.equal(f.writes(), 0, 'same-time duplicate join should be an idempotent no-op');
});

test('clock rollback does not invent a returning visit or move profile timestamps backwards', async t => {
  const f = await fixture(t);
  await f.store.recordJoin('Alice');
  const before = await f.store.get('Alice');
  f.advance(-60 * 60 * 1000);
  await f.store.recordJoin('Alice');
  const after = await f.store.get('Alice');
  assert.equal(after.socialBehavior.returnVisits, 0);
  assert.equal(after.socialBehavior.lastJoinAt, before.socialBehavior.lastJoinAt);
  assert.deepEqual(after.socialBehavior.publicDays, before.socialBehavior.publicDays);
  assert.ok(after.updatedAt >= before.updatedAt);
});
