'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_TARGET_LOST_TPA_DELAY_MS,
  DEFAULT_TARGET_TPA_COOLDOWN_MS,
  isValidPlayerName,
  shouldRequestTargetTpa
} = require('../src/behavior/follow-recovery');

test('TPA fallback waits until a target has been missing for five seconds', () => {
  assert.equal(DEFAULT_TARGET_LOST_TPA_DELAY_MS, 5000);
  assert.equal(shouldRequestTargetTpa({ lostSince: 1000, now: 5999 }), false);
  assert.equal(shouldRequestTargetTpa({ lostSince: 1000, now: 6000 }), true);
});

test('TPA fallback is throttled per target for one minute', () => {
  assert.equal(DEFAULT_TARGET_TPA_COOLDOWN_MS, 60000);
  assert.equal(shouldRequestTargetTpa({ lostSince: 1000, now: 61999, lastSentAt: 2000 }), false);
  assert.equal(shouldRequestTargetTpa({ lostSince: 1000, now: 62000, lastSentAt: 2000 }), true);
});

test('TPA fallback rejects invalid timestamps and player names', () => {
  assert.equal(shouldRequestTargetTpa({ lostSince: 0, now: 10000 }), false);
  assert.equal(shouldRequestTargetTpa({ lostSince: 10000, now: 9000 }), false);
  assert.equal(shouldRequestTargetTpa({ lostSince: 1000, now: 7000, delayMs: -1 }), false);
  assert.equal(isValidPlayerName('Player_123'), true);
  assert.equal(isValidPlayerName('too-long-player-name'), false);
  assert.equal(isValidPlayerName('/op admin'), false);
});
