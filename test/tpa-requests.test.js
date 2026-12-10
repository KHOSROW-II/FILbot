'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_INCOMING_TPA_ACCEPT_COOLDOWN_MS,
  parseIncomingTpaRequest,
  parseTpaAcceptFeedback,
  shouldAcceptIncomingTpa
} = require('../src/behavior/tpa-requests');

test('accepts an incoming English TPA request only with an explicit tpaccept instruction', () => {
  const result = parseIncomingTpaRequest('WahramV has requested to teleport to you. Type /tpaccept to accept.');
  assert.equal(result.command, '/tpaccept');
});

test('accepts a received teleport notice addressed to the bot', () => {
  const result = parseIncomingTpaRequest('You have received a teleport request from Alex. Type /tpaccept to accept.');
  assert.equal(result.command, '/tpaccept');
});

test('accepts a Persian incoming teleport request with explicit tpaccept instruction', () => {
  const result = parseIncomingTpaRequest('یک درخواست تلپورت برای شما ارسال شد؛ برای قبول /tpaccept را وارد کنید.');
  assert.equal(result.command, '/tpaccept');
});

test('ignores outgoing requests, unrelated chat and requests without an accept instruction', () => {
  assert.equal(parseIncomingTpaRequest('You sent a TPA request to WahramV.'), null);
  assert.equal(parseIncomingTpaRequest('Type /tpaccept to run the command.'), null);
  assert.equal(parseIncomingTpaRequest('A teleport request was sent. No command is provided.'), null);
  assert.equal(parseIncomingTpaRequest('Use /tpaccept after the teleport request is accepted by staff.'), null);
});

test('recognizes explicit no-pending-TPA feedback from server in English, Persian and Finglish', () => {
  assert.deepEqual(parseTpaAcceptFeedback('There is no pending teleport request.'), {
    status: 'no_pending_teleport_request'
  });
  assert.deepEqual(parseTpaAcceptFeedback('هیچ درخواست تلپورتی وجود ندارد'), {
    status: 'no_pending_teleport_request'
  });
  assert.deepEqual(parseTpaAcceptFeedback('Hich darkhast teleport vojod nadarad'), {
    status: 'no_pending_teleport_request'
  });
  assert.equal(parseTpaAcceptFeedback('WahramV has requested to teleport to you.'), null);
  assert.equal(parseTpaAcceptFeedback('Teleport request accepted.'), null);
});

test('incoming TPA acceptance is throttled to avoid repeated command spam', () => {
  assert.equal(DEFAULT_INCOMING_TPA_ACCEPT_COOLDOWN_MS, 5000);
  assert.equal(shouldAcceptIncomingTpa({ now: 10000, lastAcceptedAt: 0 }), true);
  assert.equal(shouldAcceptIncomingTpa({ now: 12000, lastAcceptedAt: 10000 }), false);
  assert.equal(shouldAcceptIncomingTpa({ now: 15000, lastAcceptedAt: 10000 }), true);
  assert.equal(shouldAcceptIncomingTpa({ now: 1, lastAcceptedAt: 2 }), false);
});
