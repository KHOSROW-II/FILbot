'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { allowsIncomingMessage } = require('../src/auth/owner-message-policy');

test('legacy ownerOnly setting never blocks ordinary player messages', () => {
  assert.equal(allowsIncomingMessage({ ownerOnly: false }), true);
  assert.equal(allowsIncomingMessage({ ownerOnly: true, ownerAuth: null, identity: null }), true);
  assert.equal(allowsIncomingMessage({
    ownerOnly: true,
    ownerAuth: { isOwner: () => false },
    identity: { username: 'RegularPlayer', uuid: 'not-owner' }
  }), true);
});
