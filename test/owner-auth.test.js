'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createOwnerAuth, extractPlayerChatBody } = require('../src/auth/owner-auth');

const uuid = '123e4567-e89b-12d3-a456-426614174000';

test('extracts code only from a server-formatted line matching the protocol sender', () => {
  assert.equal(extractPlayerChatBody('[Member] Khosrow? code: 123456', 'Khosrow'), 'code: 123456');
  assert.equal(extractPlayerChatBody('<Khosrow> code: 123456', 'Khosrow'), 'code: 123456');
  assert.equal(extractPlayerChatBody('[Member] SomeoneElse? code: 123456', 'Khosrow'), null);
  assert.equal(extractPlayerChatBody('Khosrow? hello code: 123456', 'Khosrow'), 'hello code: 123456');
});

test('one-time owner code authenticates one protocol identity for this process only', () => {
  const auth = createOwnerAuth({ code: '123456' });
  assert.equal(auth.snapshot().status, 'Active');
  assert.deepEqual(auth.authenticateMessage({
    sender: 'Khosrow', uuid, formattedText: '[Member] Khosrow? code: 000000'
  }), { status: 'invalid_code' });
  assert.deepEqual(auth.authenticateMessage({
    sender: 'Khosrow', uuid, formattedText: '[Member] Khosrow? code: 123456'
  }), { status: 'authenticated', owner: { username: 'Khosrow', uuid } });
  assert.equal(auth.snapshot().status, 'Inactive');
  assert.equal(auth.isOwner({ sender: 'Khosrow', uuid }), true);
  assert.equal(auth.isOwner({ sender: 'Other', uuid }), false);
  assert.equal(auth.isOwner({ sender: 'Khosrow', uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }), false);
  assert.deepEqual(auth.authenticateMessage({
    sender: 'Other', uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    formattedText: '[Member] Other? code: 123456'
  }), { status: 'inactive' });
});

test('does not accept malformed, unsigned-by-identity, or unrelated messages as owner authentication', () => {
  const auth = createOwnerAuth({ code: '654321' });
  assert.equal(auth.authenticateMessage({
    sender: 'Khosrow', uuid, formattedText: '[Member] Khosrow? code: 65432'
  }).status, 'invalid_format');
  assert.equal(auth.authenticateMessage({
    sender: 'Khosrow', uuid: '', formattedText: '[Member] Khosrow? code: 654321'
  }).status, 'invalid_sender');
  assert.equal(auth.authenticateMessage({
    sender: 'Khosrow', uuid, formattedText: '[Member] Khosrow? hello'
  }).status, 'not_auth_message');
});

test('owner code must be six decimal digits', () => {
  assert.throws(() => createOwnerAuth({ code: '12345' }), /six digits/);
  assert.throws(() => createOwnerAuth({ code: '12ab56' }), /six digits/);
});
