'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  migrateAuthStore, createServerProfile, classifyMessage, createSession,
  applyMessageEvidence, applyLifecycleEvent, markCommandSent, recordPlayerPopulation
} = require('../src/auth/auth-engine');

test('legacy pending registration migrates to unknown and preserves password', () => {
  const migrated = migrateAuthStore({ version: 1, accounts: {
    'host:25565|Bot': { host: 'host', port: 25565, username: 'Bot', password: 'secret', status: 'pending_registration' }
  }});
  const account = migrated.accounts['host:25565|Bot'];
  assert.equal(migrated.version, 2);
  assert.equal(account.accountStatus, 'unknown');
  assert.equal(account.password, 'secret');
  assert.equal(account.status, undefined);
  assert.ok(account.evidence.some(item => item.type === 'legacy_pending_unverified'));
});

test('silence, generic chat and spawn never produce auth action', () => {
  const account = { accountStatus: 'unknown', password: null };
  const session = createSession();
  const result = applyMessageEvidence(account, session, classifyMessage('Welcome to the lobby'), { autoAuth: true });
  applyLifecycleEvent(account, session, { type: 'spawn', dimension: 'overworld' }, createServerProfile('host', 25565));
  assert.equal(result.action, null);
  assert.equal(account.accountStatus, 'unknown');
  assert.equal(session.status, 'spawned');
});

test('registered account logs in on explicit login prompt, not register', () => {
  const account = { accountStatus: 'registered', password: 'secret' };
  const session = createSession();
  const result = applyMessageEvidence(account, session, classifyMessage('Please login with /login <password>'), { autoAuth: true });
  assert.equal(result.action, 'login');
  assert.equal(account.accountStatus, 'registered');
  assert.equal(markCommandSent(account, session, 'login', account.password).command, '/login secret');
  assert.equal(markCommandSent(account, session, 'login', account.password), null);
});

test('unknown account registers only after explicit register-required evidence', () => {
  const account = { accountStatus: 'unknown', password: null };
  const session = createSession();
  const result = applyMessageEvidence(account, session, classifyMessage('Please register to continue'), { autoAuth: true });
  assert.equal(result.action, 'register');
  const command = markCommandSent(account, session, 'register', 'generated', 2);
  assert.equal(command.command, '/register generated generated');
  assert.equal(account.accountStatus, 'registration_pending');
});

test('register success confirms durable registration', () => {
  const account = { accountStatus: 'registration_pending', password: 'secret' };
  const session = createSession();
  applyMessageEvidence(account, session, classifyMessage('Registration successful'), { autoAuth: true });
  assert.equal(account.accountStatus, 'registered');
  assert.equal(session.status, 'auth_required');
});

test('respawn and dimension change are weak evidence, never registration confirmation', () => {
  const account = { accountStatus: 'registration_pending', password: 'secret' };
  const session = createSession();
  session.status = 'authenticating';
  session.lastDimension = 'overworld';
  applyLifecycleEvent(account, session, { type: 'dimension', dimension: 'the_nether' }, createServerProfile('host', 25565));
  assert.equal(account.accountStatus, 'registration_pending');
  assert.equal(session.status, 'transfer_suspected');
});

test('kick/end makes pending result unknown and never retries', () => {
  const account = { accountStatus: 'registration_pending', password: 'secret' };
  const session = createSession();
  session.inFlightCommand = 'register';
  applyLifecycleEvent(account, session, { type: 'kick', reason: 'Disconnected' });
  assert.equal(account.accountStatus, 'unknown');
  assert.equal(session.status, 'disconnected');
  assert.equal(session.inFlightCommand, null);
});

test('challenge detection pauses auth and clears in-flight command', () => {
  const account = { accountStatus: 'unknown', password: null };
  const session = createSession();
  session.inFlightCommand = 'register';
  const result = applyMessageEvidence(account, session, classifyMessage('Please complete the captcha to continue'), { autoAuth: true });
  assert.equal(result.action, 'pause');
  assert.equal(session.status, 'antibot_check');
  assert.equal(session.inFlightCommand, null);
  assert.equal(markCommandSent(account, session, 'register', 'secret'), null);
});


test('only a configured trusted transfer marker can confirm registration', () => {
  const account = { accountStatus: 'registration_pending', password: 'secret' };
  const session = createSession();
  const profile = createServerProfile('host', 25565);
  profile.trustedRules.transferMarkers = ['registration complete; transfer approved'];
  const evidence = classifyMessage('Registration complete; transfer approved', profile);
  applyMessageEvidence(account, session, evidence, { autoAuth: true });
  assert.equal(account.accountStatus, 'registered');
  assert.equal(session.status, 'auth_required');
});

test('ordinary use of verify does not trigger AntiBot pause', () => {
  assert.equal(classifyMessage('Verify your email address in settings').type, 'unclassified');
});

test('login prompt without password becomes credential_missing', () => {
  const account = { accountStatus: 'unknown', password: null };
  const session = createSession();
  applyMessageEvidence(account, session, classifyMessage('Please login'), { autoAuth: true });
  assert.equal(account.accountStatus, 'credential_missing');
});


test('a repeated register prompt cannot replace an in-flight registration', () => {
  const account = { accountStatus: 'registration_pending', password: 'secret' };
  const session = createSession();
  session.status = 'authenticating';
  session.inFlightCommand = 'register';
  const result = applyMessageEvidence(account, session, classifyMessage('Please register to continue'), { autoAuth: true });
  assert.equal(result.action, null);
  assert.equal(account.accountStatus, 'registration_pending');
  assert.equal(session.inFlightCommand, 'register');
});

test('custom auth command names are respected', () => {
  const account = { accountStatus: 'registered', password: 'secret' };
  const session = createSession();
  const result = applyMessageEvidence(account, session, classifyMessage('Please login'), { autoAuth: true });
  assert.equal(markCommandSent(account, session, result.action, account.password, 1, { login: 'auth', register: 'signup' }).command, '/auth secret');
});


test('force register overrides a registered account and reuses its saved password', () => {
  const account = { accountStatus: 'registered', password: 'saved-pass' };
  const session = createSession();
  const command = markCommandSent(account, session, 'register', account.password, 2, { force: true });
  assert.equal(command.command, '/register saved-pass saved-pass');
  assert.equal(account.accountStatus, 'registration_pending');
});

test('force login sends the saved password regardless of account classification', () => {
  const account = { accountStatus: 'unknown', password: 'saved-pass' };
  const session = createSession();
  const command = markCommandSent(account, session, 'login', account.password, 2, { force: true });
  assert.equal(command.command, '/login saved-pass');
  assert.equal(account.accountStatus, 'unknown');
});

test('server profile records first-join population and observed range', () => {
  const profile = createServerProfile('host', 25565);
  recordPlayerPopulation(profile, 3, true);
  recordPlayerPopulation(profile, 5);
  recordPlayerPopulation(profile, 2);
  assert.equal(profile.worldBehavior.population.initialSpawnCount, 3);
  assert.equal(profile.worldBehavior.population.lowestObserved, 2);
  assert.equal(profile.worldBehavior.population.highestObserved, 5);
  assert.equal(profile.worldBehavior.population.samples, 3);
});


test('forced auth still refuses to send when an AntiBot challenge is active', () => {
  const account = { accountStatus: 'registered', password: 'saved-pass' };
  const session = createSession();
  session.antibotPaused = true;
  assert.equal(markCommandSent(account, session, 'login', account.password, 1, { force: true }), null);
});

test('registered account is never auto-registered by a register-looking prompt', () => {
  const account = { accountStatus: 'registered', password: 'secret' };
  const session = createSession();
  const result = applyMessageEvidence(account, session, classifyMessage('Please register to continue'), { autoAuth: true });
  assert.equal(result.action, null);
  assert.equal(account.accountStatus, 'registered');
});


test('per-run password override takes precedence for login without replacing saved credentials', () => {
  const account = { accountStatus: 'registered', password: 'saved-pass' };
  const session = createSession();
  const command = markCommandSent(account, session, 'login', account.password, 1, {}, 'one-run-pass');
  assert.equal(command.command, '/login one-run-pass');
  assert.equal(account.password, 'saved-pass');
});

test('per-run password override is used and persisted for forced registration', () => {
  const account = { accountStatus: 'registered', password: 'saved-pass' };
  const session = createSession();
  const command = markCommandSent(account, session, 'register', account.password, 2, { force: true }, 'one-run-pass');
  assert.equal(command.command, '/register one-run-pass one-run-pass');
  assert.equal(account.password, 'one-run-pass');
});


test('romanized Persian GameUP login confirmations are recognized', () => {
  for (const message of [
    'Shoma ba movafaghiat login shodid',
    'Login ba movafaghiat anjam shod',
    'Shoma ba movafaghiat vorood shodid',
    'Ba movafaghiat vared shodid'
  ]) {
    const evidence = classifyMessage(message);
    assert.equal(evidence.type, 'login_success', message);
    assert.equal(evidence.confidence, 'medium', message);
  }
});

test('romanized Persian registration confirmation does not imply login', () => {
  const evidence = classifyMessage('Sabt nam ba movafaghiat anjam shod');
  assert.equal(evidence.type, 'register_success');
  const account = { accountStatus: 'registration_pending', password: 'secret' };
  const session = createSession();
  applyMessageEvidence(account, session, evidence, { autoAuth: true });
  assert.equal(session.status, 'auth_required');
});

test('romanized words without an explicit login success are not authenticated', () => {
  for (const message of [
    'Movafaghiat shoma dar server',
    'Login ra anjam dahid',
    'Shoma lotfan login konid'
  ]) {
    assert.notEqual(classifyMessage(message).type, 'login_success', message);
  }
});


test('romanized GameUP login confirmations without the word movafaghiat are recognized', () => {
  for (const message of [
    'Shoma login shodid',
    'Shoma be server login shodid',
    'Shoma dar server vared shodid',
    'You have logged in'
  ]) {
    assert.equal(classifyMessage(message).type, 'login_success', message);
  }
});


test('romanized GameUP login confirmation marks the session authenticated', () => {
  const account = { accountStatus: 'registered', password: 'secret' };
  const session = createSession();
  const evidence = classifyMessage('Shoma ba movafaghiat be server vared shodid');
  assert.equal(evidence.type, 'login_success');
  applyMessageEvidence(account, session, evidence, { autoAuth: false });
  assert.equal(session.status, 'authenticated');
  assert.equal(account.accountStatus, 'registered');
});



test('persisted server dimension history and session history stay bounded', () => {
  const account = { accountStatus: 'unknown', password: null };
  const session = createSession();
  const profile = createServerProfile('host', 25565);
  session.lastDimension = 'dimension-0';
  for (let index = 1; index <= 45; index += 1) {
    applyLifecycleEvent(account, session, { type: 'dimension', dimension: 'dimension-' + index }, profile);
  }
  assert.equal(session.dimensionChanges.length, 20);
  assert.equal(profile.worldBehavior.dimensionChanges.length, 20);
  assert.equal(profile.worldBehavior.dimensionChanges[0].to, 'dimension-26');
  assert.equal(profile.worldBehavior.dimensionChanges.at(-1).to, 'dimension-45');
});


test('auth migration repairs missing dimension history and trims oversized legacy arrays', () => {
  const history = Array.from({ length: 60 }, (_, index) => ({ from: 'd' + index, to: 'd' + (index + 1), at: new Date(0).toISOString() }));
  const migrated = migrateAuthStore({
    version: 1,
    accounts: {},
    serverProfiles: {
      'host:25565': { worldBehavior: { dimensionChanges: history } },
      'old-host:25565': { worldBehavior: { lastDimension: 'overworld' } }
    }
  });
  assert.equal(migrated.serverProfiles['host:25565'].worldBehavior.dimensionChanges.length, 20);
  assert.equal(migrated.serverProfiles['host:25565'].worldBehavior.dimensionChanges[0].from, 'd40');
  assert.deepEqual(migrated.serverProfiles['old-host:25565'].worldBehavior.dimensionChanges, []);
});
