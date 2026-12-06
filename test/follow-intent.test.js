'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { FollowIntent } = require('../src/behavior/follow-intent');

test('follow intent survives transient connection teardown until manually cleared', () => {
  const intent = new FollowIntent();

  assert.equal(intent.getTarget(), null);
  assert.equal(intent.remember('WahramV'), true);
  assert.equal(intent.getTarget(), 'WahramV');

  // A new connection can restore the same target without another .follow command.
  const restoredTarget = intent.getTarget();
  assert.equal(restoredTarget, 'WahramV');
  assert.equal(intent.getTarget(), 'WahramV');
});

test('invalid player names cannot replace the remembered follow target', () => {
  const intent = new FollowIntent();
  assert.equal(intent.remember('WahramV'), true);
  assert.equal(intent.remember('/op admin'), false);
  assert.equal(intent.remember('this-name-is-too-long'), false);
  assert.equal(intent.getTarget(), 'WahramV');
});

test('explicit unfollow or movement stop clears the remembered target', () => {
  const intent = new FollowIntent();
  intent.remember('WahramV');
  intent.clear();
  assert.equal(intent.getTarget(), null);
});
