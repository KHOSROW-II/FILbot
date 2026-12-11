'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { extractPublicPlayerMessage } = require('../src/social/public-chat-profile');

test('public player chat normalization strips server rank/name decoration', () => {
  assert.equal(extractPublicPlayerMessage({
    message: { json: { text: '[VIP] Alice: I usually help new players.' } },
    fallbackText: '[VIP] Alice: I usually help new players.',
    player: 'Alice'
  }), 'I usually help new players.');
});

test('public player chat normalization handles vanilla component arrays and plain fallback text', () => {
  assert.equal(extractPublicPlayerMessage({
    message: { json: { text: '', extra: [{ text: '<Alice> ' }, { text: 'I enjoy redstone.' }] } },
    player: 'Alice'
  }), 'I enjoy redstone.');
  assert.equal(extractPublicPlayerMessage({
    message: {},
    fallbackText: '[Member] Alice » I like building farms.',
    player: 'Alice'
  }), 'I like building farms.');
});

test('public player chat normalization supports vanilla chat.type.text translation components', () => {
  assert.equal(extractPublicPlayerMessage({
    message: {
      json: {
        translate: 'chat.type.text',
        with: [{ text: 'Alice' }, { text: 'I enjoy explaining redstone.' }]
      }
    },
    player: 'Alice'
  }), 'I enjoy explaining redstone.');
});

test('public player chat normalization rejects invalid senders and oversized messages', () => {
  assert.equal(extractPublicPlayerMessage({
    fallbackText: 'A valid message', player: '../Alice'
  }), null);
  assert.equal(extractPublicPlayerMessage({
    fallbackText: 'x'.repeat(257), player: 'Alice'
  }), null);
  assert.equal(extractPublicPlayerMessage({
    fallbackText: '', player: 'Alice'
  }), null);
});
