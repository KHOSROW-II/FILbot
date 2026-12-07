'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  DEFAULT_TARGET_LOST_TPA_DELAY_MS,
  DEFAULT_TARGET_TPA_COOLDOWN_MS,
  DEFAULT_SERVER_TPA_COOLDOWN_FALLBACK_MS,
  isValidPlayerName,
  parseTpaCooldownMessage,
  shouldRequestTargetTpa,
  shouldRequestInitialTargetTpa,
  FollowTargetLifecycle
} = require('../src/behavior/follow-recovery');

test('connect imports the follow-recovery members it uses', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/scripts/connect.js'), 'utf8');
  const importBlock = source.match(/const\s*\{([^}]*)\}\s*=\s*require\(['"]\.\.\/behavior\/follow-recovery['"]\);/);
  assert.ok(importBlock, 'connect.js must import its follow-recovery members');

  const importedNames = new Set(importBlock[1].split(',').map(name => name.trim()).filter(Boolean));
  const connectBody = source.replace(importBlock[0], '');
  const usedMembers = [
    'DEFAULT_TARGET_LOST_TPA_DELAY_MS',
    'DEFAULT_TARGET_TPA_COOLDOWN_MS',
    'isValidPlayerName',
    'parseTpaCooldownMessage',
    'FollowTargetLifecycle',
    'shouldRequestInitialTargetTpa',
    'shouldRequestTargetTpa'
  ];
  for (const member of usedMembers) {
    assert.ok(importedNames.has(member), `${member} must be imported by connect.js`);
    assert.match(connectBody, new RegExp(`\\b${member}\\b`), `${member} must be used by connect.js`);
  }
});

test('follow start attempts an initial TPA before target visibility controls pathfinding', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/scripts/connect.js'), 'utf8');
  const followStart = source.indexOf('function followPlayer(playerName)');
  const timerStart = source.indexOf('followTimer = setInterval(', followStart);
  assert.notEqual(followStart, -1, 'connect.js must define followPlayer');
  assert.notEqual(timerStart, -1, 'followPlayer must start its follow timer');

  const setup = source.slice(followStart, timerStart);
  assert.match(
    setup,
    /movement = `following \$\{playerName\}`;\s*trySendFollowTpaRequest\('follow_started'\);/,
    'the initial TPA must be checked unconditionally at follow start, even for an already-visible target'
  );
  assert.match(source, /function trySendFollowTpaRequest\(reason, now = Date\.now\(\)\)/);
  assert.match(
    source,
    /shouldRequestInitialTargetTpa\(\{ now, lastSentAt, blockedUntil \}\)/,
    'follow-start requests must retain the per-target and server cooldown gate'
  );
});

test('TPA fallback waits until a target has been missing for one minute', () => {
  assert.equal(DEFAULT_TARGET_LOST_TPA_DELAY_MS, 60000);
  assert.equal(shouldRequestTargetTpa({ lostSince: 1000, now: 60999 }), false);
  assert.equal(shouldRequestTargetTpa({ lostSince: 1000, now: 61000 }), true);
});

test('initial target search does not start the lost-target or TPA timer', () => {
  const lifecycle = new FollowTargetLifecycle();

  assert.equal(lifecycle.observe(false, 1000), 'searching');
  assert.equal(lifecycle.acquired, false);
  assert.equal(lifecycle.lostSince, 0);
  assert.equal(shouldRequestTargetTpa({ lostSince: lifecycle.lostSince, now: 61000 }), false);

  assert.equal(lifecycle.observe(true, 62000), 'acquired');
  assert.equal(lifecycle.acquired, true);
  assert.equal(lifecycle.lostSince, 0);

  assert.equal(lifecycle.observe(false, 63000), 'lost_started');
  assert.equal(lifecycle.lostSince, 63000);
  assert.equal(shouldRequestTargetTpa({ lostSince: lifecycle.lostSince, now: 122999 }), false);
  assert.equal(shouldRequestTargetTpa({ lostSince: lifecycle.lostSince, now: 123000 }), true);

  assert.equal(lifecycle.observe(true, 123500), 'returned');
  assert.equal(lifecycle.lostSince, 0);
  assert.equal(lifecycle.observe(false, 124000), 'lost_started');
  assert.equal(lifecycle.lostSince, 124000);
});

test('target lifecycle can be reset and rejects invalid observations', () => {
  const lifecycle = new FollowTargetLifecycle();
  assert.throws(() => lifecycle.observe('visible', 1000), /boolean/);
  assert.throws(() => lifecycle.observe(false, 0), /timestamp/);
  lifecycle.observe(true, 1000);
  lifecycle.observe(false, 2000);
  lifecycle.reset();
  assert.equal(lifecycle.acquired, false);
  assert.equal(lifecycle.lostSince, 0);
  assert.equal(lifecycle.observe(false, 3000), 'searching');
});

test('TPA fallback is throttled per target for one minute', () => {
  assert.equal(DEFAULT_TARGET_TPA_COOLDOWN_MS, 60000);
  assert.equal(shouldRequestTargetTpa({ lostSince: 1000, now: 61999, lastSentAt: 2000 }), false);
  assert.equal(shouldRequestTargetTpa({ lostSince: 1000, now: 62000, lastSentAt: 2000 }), true);
});

test('an initially unseen target gets an immediate TPA attempt without starting trail recovery', () => {
  assert.equal(shouldRequestInitialTargetTpa({ now: 1000 }), true);
  assert.equal(shouldRequestInitialTargetTpa({ now: 59999, lastSentAt: 1000 }), false);
  assert.equal(shouldRequestInitialTargetTpa({ now: 61000, lastSentAt: 1000 }), true);
});

test('initial TPA attempts respect server cooldown and invalid timing values', () => {
  assert.equal(shouldRequestInitialTargetTpa({
    now: 50000,
    blockedUntil: 60000
  }), false);
  assert.equal(shouldRequestInitialTargetTpa({
    now: 61000,
    blockedUntil: 60000,
    lastSentAt: 1000
  }), true);
  assert.equal(shouldRequestInitialTargetTpa({ now: 0 }), false);
  assert.equal(shouldRequestInitialTargetTpa({ now: 2000, cooldownMs: -1 }), false);
});

test('server cooldown blocks TPA until the server-provided retry time', () => {
  assert.equal(shouldRequestTargetTpa({
    lostSince: 1000,
    now: 62000,
    lastSentAt: 1000,
    blockedUntil: 90000
  }), false);
  assert.equal(shouldRequestTargetTpa({
    lostSince: 1000,
    now: 90000,
    lastSentAt: 1000,
    blockedUntil: 90000
  }), true);
});

test('parses explicit English TPA cooldown durations', () => {
  const result = parseTpaCooldownMessage('Please wait 2 minutes before sending another TPA request.');
  assert.equal(result.retryAfterMs, 120000);
  assert.equal(result.durationSource, 'server_message');
});

test('parses Persian cooldown messages and Persian digits', () => {
  const result = parseTpaCooldownMessage('ارسال درخواست بعدی تا ۳۰ ثانیه دیگر ممکن نیست.');
  assert.equal(result.retryAfterMs, 30000);
  assert.equal(result.durationSource, 'server_message');
});

test('uses a conservative fallback when the server does not include a duration', () => {
  const result = parseTpaCooldownMessage('Your TPA request is on cooldown.');
  assert.equal(result.retryAfterMs, DEFAULT_SERVER_TPA_COOLDOWN_FALLBACK_MS);
  assert.equal(result.durationSource, 'safe_fallback');
});

test('ignores unrelated messages and rejects invalid cooldown settings', () => {
  assert.equal(parseTpaCooldownMessage('TPA request accepted.'), null);
  assert.throws(() => parseTpaCooldownMessage('cooldown', { fallbackMs: 500 }), /fallbackMs/);
});

test('TPA fallback rejects invalid timestamps and player names', () => {
  assert.equal(shouldRequestTargetTpa({ lostSince: 0, now: 10000 }), false);
  assert.equal(shouldRequestTargetTpa({ lostSince: 10000, now: 9000 }), false);
  assert.equal(shouldRequestTargetTpa({ lostSince: 1000, now: 7000, delayMs: -1 }), false);
  assert.equal(isValidPlayerName('Player_123'), true);
  assert.equal(isValidPlayerName('too-long-player-name'), false);
  assert.equal(isValidPlayerName('/op admin'), false);
});
