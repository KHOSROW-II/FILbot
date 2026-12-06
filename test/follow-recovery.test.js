'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_TARGET_LOST_TPA_DELAY_MS,
  DEFAULT_TARGET_TPA_COOLDOWN_MS,
  DEFAULT_SERVER_TPA_COOLDOWN_FALLBACK_MS,
  isValidPlayerName,
  parseTpaCooldownMessage,
  shouldRequestTargetTpa
} = require('../src/behavior/follow-recovery');

test('TPA fallback waits until a target has been missing for one minute', () => {
  assert.equal(DEFAULT_TARGET_LOST_TPA_DELAY_MS, 60000);
  assert.equal(shouldRequestTargetTpa({ lostSince: 1000, now: 60999 }), false);
  assert.equal(shouldRequestTargetTpa({ lostSince: 1000, now: 61000 }), true);
});

test('TPA fallback is throttled per target for one minute', () => {
  assert.equal(DEFAULT_TARGET_TPA_COOLDOWN_MS, 60000);
  assert.equal(shouldRequestTargetTpa({ lostSince: 1000, now: 61999, lastSentAt: 2000 }), false);
  assert.equal(shouldRequestTargetTpa({ lostSince: 1000, now: 62000, lastSentAt: 2000 }), true);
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
