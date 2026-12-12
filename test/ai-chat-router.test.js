'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { routeAiChat } = require('../src/social/ai-chat-router');

test('AI reply is queued with the addressed player username before the reply text', async () => {
  const sent = [];
  const logs = [];
  let submittedCount = 0;
  const event = {
    source: 'system_chat_roster_resolved',
    sender: 'WahramV',
    senderUuid: '406cf726-fb6d-3fa0-8a76-8aa449abcddb',
    body: '@FILbot hello',
    message: '@FILbot hello'
  };
  const result = await routeAiChat({
    event,
    binding: { isCurrentMessage: () => true },
    conversation: {
      respond: async () => 'Hello, how can I help?',
      delivered: async () => {}
    },
    privacyGuard: { handle: () => ({ handled: false }) },
    botName: 'FILbot',
    identityPolicy: 'roster',
    isReady: () => true,
    isEnabled: () => true,
    getContext: () => ({}),
    send: (message, onConfirmed, onFailure, onSubmitted, metadata) => { sent.push({ message, onConfirmed, metadata }); return true; },
    log: (_level, message) => logs.push(message)
  });

  assert.equal(result.status, 'queued');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].message, 'WahramV: Hello, how can I help?');
  assert.equal(sent[0].metadata.cooldownKey, 'WahramV');
  assert.ok(logs.some(message => /Owner authentication is checked separately/.test(message)));
  assert.ok(!logs.some(message => /roster match, not authenticated/.test(message)));
});

test('profile-only mode runs privacy handling but never calls the chat model', async () => {
  let conversationCalls = 0, privacyCalls = 0;
  const sent = [];
  const event = {
    source: 'player_chat_packet', sender: 'Alice',
    senderUuid: '406cf726-fb6d-3fa0-8a76-8aa449abcddb',
    body: 'hello everyone', message: '@FILbot hello everyone'
  };
  const result = await routeAiChat({
    event,
    binding: { isCurrentMessage: () => true },
    conversation: { respond: async () => { conversationCalls++; return 'reply'; } },
    privacyGuard: { handle: () => { privacyCalls++; return { handled: false }; } },
    botName: 'FILbot', identityPolicy: 'session', isReady: () => true,
    isEnabled: () => true, getContext: () => ({}), profileOnly: () => true,
    send: message => { sent.push(message); return true; }, log: () => {}, diagnostic: () => {}
  });
  assert.equal(result.status, 'profile_only');
  assert.equal(privacyCalls, 1);
  assert.equal(conversationCalls, 0);
  assert.deepEqual(sent, []);
});

test('unexpected conversation errors retain a diagnostic code instead of becoming opaque', async () => {
  const events = [];
  const logs = [];
  const sent = [];
  const event = {
    source: 'system_chat_roster_resolved',
    sender: 'WahramV',
    senderUuid: '406cf726-fb6d-3fa0-8a76-8aa449abcddb',
    body: '@FILbot hello',
    message: '@FILbot hello'
  };
  const result = await routeAiChat({
    event,
    binding: { isCurrentMessage: () => true },
    conversation: { respond: async () => { throw Object.assign(new Error('internal failure'), { code: 'CONVERSATION_INTERNAL_FAILED' }); } },
    privacyGuard: { handle: () => ({ handled: false }) },
    botName: 'FILbot',
    identityPolicy: 'roster',
    isReady: () => true,
    isEnabled: () => true,
    getContext: () => ({}),
    send: (...args) => { sent.push(args); return true; },
    log: (_level, message) => logs.push(message),
    diagnostic: (...args) => events.push(args)
  });
  assert.equal(result.status, 'provider_failed');
  assert.equal(result.code, 'CONVERSATION_INTERNAL_FAILED');
  assert.deepEqual(sent, [], 'an internal routing failure must never become public chat');
  assert.ok(logs.some(message => message.includes('CONVERSATION_INTERNAL_FAILED')));
  assert.ok(events.some(([, , eventName, context]) => eventName === 'AI_CONVERSATION_ROUTING_FAILED' && context.code === 'CONVERSATION_INTERNAL_FAILED'));
});


test('provider failures are logged internally and never sent to players', async () => {
  const sent = [];
  const event = {
    source: 'system_chat_roster_resolved',
    sender: 'WahramV',
    senderUuid: '406cf726-fb6d-3fa0-8a76-8aa449abcddb',
    body: '@FILbot hello',
    message: '@FILbot hello'
  };
  const result = await routeAiChat({
    event,
    binding: { isCurrentMessage: () => true },
    conversation: { respond: async ({ onOutcome }) => { onOutcome('provider_error'); return null; } },
    privacyGuard: { handle: () => ({ handled: false }) },
    botName: 'FILbot',
    identityPolicy: 'disabled',
    isReady: () => true,
    isEnabled: () => true,
    getContext: () => ({}),
    send: message => { sent.push(message); return true; },
    log: () => {},
    diagnostic: () => {}
  });
  assert.equal(result.status, 'provider_error');
  assert.deepEqual(sent, []);
});


test('daily API quota exhaustion is reported to the caller without repeating a global notice', async () => {
  const sent = [];
  const event = {
    source: 'player_chat_packet', sender: 'Alice',
    senderUuid: '406cf726-fb6d-3fa0-8a76-8aa449abcddb',
    body: '@FILbot hello', message: '@FILbot hello'
  };
  const result = await routeAiChat({
    event,
    binding: { isCurrentMessage: () => true },
    conversation: { respond: async ({ onOutcome }) => { onOutcome('daily_quota_exhausted'); return null; } },
    privacyGuard: { handle: () => ({ handled: false }) },
    botName: 'FILbot', identityPolicy: 'session',
    isReady: () => true, isEnabled: () => true, getContext: () => ({}),
    send: message => { sent.push(message); return true; }, log: () => {}, diagnostic: () => {}
  });
  assert.equal(result.status, 'daily_quota_exhausted');
  assert.equal(sent.length, 0, 'the provider-pool callback broadcasts the daily notice once for the server');
});
