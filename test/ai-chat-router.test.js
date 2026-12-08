'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { routeAiChat } = require('../src/social/ai-chat-router');

test('AI reply is queued with the addressed player username before the reply text', async () => {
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
    send: (message, onConfirmed) => { sent.push({ message, onConfirmed }); return true; }
  });

  assert.equal(result.status, 'queued');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].message, 'WahramV: Hello, how can I help?');
});
