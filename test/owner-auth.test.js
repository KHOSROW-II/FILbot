'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createOwnerAuth, shouldAcceptOwnerOnlyChat, extractPlayerChatBody, extractMentionedOwnerAuthBody } = require('../src/auth/owner-auth');

const uuid = '123e4567-e89b-12d3-a456-426614174000';

test('extracts code only from a server-formatted line matching the protocol sender', () => {
  assert.equal(extractPlayerChatBody('[Member] Khosrow? code: 123456', 'Khosrow'), 'code: 123456');
  assert.equal(extractPlayerChatBody('<Khosrow> code: 123456', 'Khosrow'), 'code: 123456');
  assert.equal(extractPlayerChatBody('[Member] SomeoneElse? code: 123456', 'Khosrow'), null);
  assert.equal(extractPlayerChatBody('Khosrow? hello code: 123456', 'Khosrow'), 'hello code: 123456');
  assert.equal(extractMentionedOwnerAuthBody('[Member] Khosrow? @blyatBot code: 123456', 'Khosrow', 'blyatBot'), 'code: 123456');
  assert.equal(extractMentionedOwnerAuthBody('[Member] Khosrow? @OtherBot code: 123456', 'Khosrow', 'blyatBot'), null);
  assert.equal(extractMentionedOwnerAuthBody('[Member] Khosrow? @blyatBotty code: 123456', 'Khosrow', 'blyatBot'), null);
  assert.equal(extractMentionedOwnerAuthBody('[Member] Khosrow? code: 123456', 'Khosrow', 'blyatBot'), null);
  // Mineflayer may stringify the chat component as body-only text.
  assert.equal(extractMentionedOwnerAuthBody('@blyatBot code: 123456', 'Khosrow', 'blyatBot'), 'code: 123456');
  assert.equal(extractMentionedOwnerAuthBody(' @blyatBot   code: 123456 ', 'Khosrow', 'blyatBot'), 'code: 123456');
  assert.equal(extractMentionedOwnerAuthBody('@blyatBot\\ncode: 123456', 'Khosrow', 'blyatBot'), 'code: 123456');
});

test('one-time owner code authenticates one protocol identity for this process only', () => {
  const auth = createOwnerAuth({ code: '123456' });
  assert.equal(auth.snapshot().status, 'Active');
  assert.deepEqual(auth.authenticateMessage({
    sender: 'Khosrow', uuid, formattedText: '[Member] Khosrow? @blyatBot code: 000000', botUsername: 'blyatBot'
  }), { status: 'invalid_code' });
  assert.deepEqual(auth.authenticateMessage({
    sender: 'Khosrow', uuid, formattedText: '[Member] Khosrow? @blyatBot code: 123456', botUsername: 'blyatBot'
  }), { status: 'authenticated', owner: { username: 'Khosrow', uuid } });
  assert.equal(auth.snapshot().status, 'Inactive');
  assert.equal(auth.isOwner({ sender: 'Khosrow', uuid }), true);
  assert.equal(auth.isOwner({ sender: 'Other', uuid }), false);
  assert.equal(auth.isOwner({ sender: 'Khosrow', uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }), false);
  assert.deepEqual(auth.authenticateMessage({
    sender: 'Other', uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    formattedText: '[Member] Other? @blyatBot code: 123456', botUsername: 'blyatBot'
  }), { status: 'inactive' });
});

test('does not accept malformed, unsigned-by-identity, or unrelated messages as owner authentication', () => {
  const auth = createOwnerAuth({ code: '654321' });
  assert.equal(auth.authenticateMessage({
    sender: 'Khosrow', uuid, formattedText: '[Member] Khosrow? @blyatBot code: 65432', botUsername: 'blyatBot'
  }).status, 'invalid_format');
  assert.equal(auth.authenticateMessage({
    sender: 'Khosrow', uuid: '', formattedText: '[Member] Khosrow? @blyatBot code: 654321', botUsername: 'blyatBot'
  }).status, 'invalid_sender');
  assert.equal(auth.authenticateMessage({
    sender: 'Khosrow', uuid, formattedText: '[Member] Khosrow? hello @blyatBot code: 654321', botUsername: 'blyatBot'
  }).status, 'not_auth_message');
  assert.equal(auth.authenticateMessage({
    sender: 'Khosrow', uuid, formattedText: '[Member] Khosrow? code: 654321', botUsername: 'blyatBot'
  }).status, 'not_auth_message');
});

test('owner code must be six decimal digits', () => {
  assert.throws(() => createOwnerAuth({ code: '12345' }), /six digits/);
  assert.throws(() => createOwnerAuth({ code: '12ab56' }), /six digits/);
});


test('regenerating the code invalidates the previous code and clears the authenticated owner', () => {
  const generated = ['222222', '333333'];
  const auth = createOwnerAuth({ code: '111111', codeGenerator: () => generated.shift() });
  assert.equal(auth.authenticateMessage({
    sender: 'Khosrow', uuid, formattedText: '[Member] Khosrow? @blyatBot code: 111111', botUsername: 'blyatBot'
  }).status, 'authenticated');
  assert.equal(auth.isOwner({ sender: 'Khosrow', uuid }), true);

  const state = auth.regenerate();
  assert.deepEqual(state, { code: '222222', status: 'Active', authenticated: false, owner: null });
  assert.equal(auth.isOwner({ sender: 'Khosrow', uuid }), false);
  assert.equal(auth.authenticateMessage({
    sender: 'Khosrow', uuid, formattedText: '[Member] Khosrow? @blyatBot code: 111111', botUsername: 'blyatBot'
  }).status, 'invalid_code');
  assert.equal(auth.authenticateMessage({
    sender: 'Khosrow', uuid, formattedText: '[Member] Khosrow? @blyatBot code: 222222', botUsername: 'blyatBot'
  }).status, 'authenticated');
});

test('failed code generation does not invalidate the current code or owner', () => {
  const auth = createOwnerAuth({ code: '444444', codeGenerator: () => 'bad' });
  assert.throws(() => auth.regenerate(), /six digits/);
  assert.equal(auth.snapshot().code, '444444');
  assert.equal(auth.snapshot().status, 'Active');
});


test('owner-only chat ignores every player except the currently authenticated online Owner', () => {
  const isOwnerOnline = name => typeof name === 'string' && name.toLowerCase() === 'khosrow';
  assert.equal(shouldAcceptOwnerOnlyChat({
    ownerOnly: false, isPlayerMessage: true, sender: 'Other', isAuthenticatedOwnerOnline: isOwnerOnline
  }), true);
  assert.equal(shouldAcceptOwnerOnlyChat({
    ownerOnly: true, isPlayerMessage: false, sender: null, isAuthenticatedOwnerOnline: isOwnerOnline
  }), true, 'server/system events are not player chat');
  assert.equal(shouldAcceptOwnerOnlyChat({
    ownerOnly: true, isPlayerMessage: true, sender: 'Khosrow', isAuthenticatedOwnerOnline: isOwnerOnline
  }), true);
  assert.equal(shouldAcceptOwnerOnlyChat({
    ownerOnly: true, isPlayerMessage: true, sender: 'Other', isAuthenticatedOwnerOnline: isOwnerOnline
  }), false);
  assert.equal(shouldAcceptOwnerOnlyChat({
    ownerOnly: true, isPlayerMessage: true, sender: null, isAuthenticatedOwnerOnline: isOwnerOnline
  }), false, 'unresolved player identity must be rejected');
  assert.equal(shouldAcceptOwnerOnlyChat({
    ownerOnly: true, isPlayerMessage: true, sender: 'Khosrow', isAuthenticatedOwnerOnline: () => { throw new Error('lookup failed'); }
  }), false, 'authentication lookup failures must fail closed');
});
