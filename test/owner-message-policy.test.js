'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createOwnerAuth } = require('../src/auth/owner-auth');
const { allowsIncomingMessage } = require('../src/auth/owner-message-policy');

const UUID_OWNER = '123e4567-e89b-12d3-a456-426614174000';
const UUID_OTHER = '87654321-1234-4234-8234-123456789abc';

test('normal mode remains open and owner-only mode denies messages before owner authentication', () => {
  const ownerAuth = createOwnerAuth({ code: '123456' });
  assert.equal(allowsIncomingMessage({ ownerOnly: false, ownerAuth, identity: null }), true);
  assert.equal(allowsIncomingMessage({ ownerOnly: true, ownerAuth, identity: null }), false);
  assert.equal(allowsIncomingMessage({ ownerOnly: true, ownerAuth, identity: { username: 'Owner', uuid: UUID_OWNER } }), false);
});

test('only the authenticated username and UUID pair is allowed in owner-only mode', () => {
  const ownerAuth = createOwnerAuth({ code: '123456' });
  assert.equal(ownerAuth.authenticateMessage({
    sender: 'Owner', uuid: UUID_OWNER, formattedText: '@FILbot code: 123456', botUsername: 'FILbot'
  }).status, 'authenticated');
  assert.equal(allowsIncomingMessage({ ownerOnly: true, ownerAuth, identity: { username: 'Owner', uuid: UUID_OWNER } }), true);
  assert.equal(allowsIncomingMessage({ ownerOnly: true, ownerAuth, identity: { username: 'owner', uuid: UUID_OWNER } }), true);
  assert.equal(allowsIncomingMessage({ ownerOnly: true, ownerAuth, identity: { username: 'Owner', uuid: UUID_OTHER } }), false);
  assert.equal(allowsIncomingMessage({ ownerOnly: true, ownerAuth, identity: { username: 'Other', uuid: UUID_OWNER } }), false);
});

test('regenerating the owner code closes the owner-only message gate until reauthentication', () => {
  const ownerAuth = createOwnerAuth({ code: '123456', codeGenerator: () => '654321' });
  ownerAuth.authenticateMessage({
    sender: 'Owner', uuid: UUID_OWNER, formattedText: '@FILbot code: 123456', botUsername: 'FILbot'
  });
  assert.equal(allowsIncomingMessage({ ownerOnly: true, ownerAuth, identity: { username: 'Owner', uuid: UUID_OWNER } }), true);
  ownerAuth.regenerate();
  assert.equal(allowsIncomingMessage({ ownerOnly: true, ownerAuth, identity: { username: 'Owner', uuid: UUID_OWNER } }), false);
});
