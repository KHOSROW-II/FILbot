'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createKickAnalyzer } = require('../src/diagnostics/kick-analysis');

test('server-provided kick reason is preserved and kept separate from local signals', () => {
  let time = 10000;
  const analyzer = createKickAnalyzer({ now: () => time });
  analyzer.record('outgoing_command');
  analyzer.record('provider_failure');
  const result = analyzer.analyze('You were kicked for spamming.');
  assert.equal(result.reasonSource, 'server');
  assert.equal(result.serverReasonProvided, true);
  assert.equal(result.serverReason, 'You were kicked for spamming.');
  assert.equal(result.eventCounts.outgoing_command, 1);
  assert.equal(result.possibleSignals.length, 0);
});

test('missing server reason produces a bounded evidence-based summary without inventing a cause', () => {
  let time = 10000;
  const analyzer = createKickAnalyzer({ now: () => time, movementSampleMs: 100 });
  for (let i = 0; i < 4; i++) analyzer.record('outgoing_command');
  for (let i = 0; i < 3; i++) analyzer.record('provider_failure');
  analyzer.record('movement_activity');
  time += 150;
  analyzer.record('movement_activity');
  const result = analyzer.analyze('', { eventLoopP99Ms: 350, chatQueueDepth: 20, pingMs: 1400 });
  assert.equal(result.reasonSource, 'missing_server_reason');
  assert.equal(result.serverReasonProvided, false);
  assert.equal(result.eventCounts.outgoing_command, 4);
  assert.equal(result.eventCounts.provider_failure, 3);
  assert.equal(result.eventCounts.movement_activity, 2);
  assert.equal(result.telemetry.eventLoopP99Ms, 350);
  assert.ok(result.possibleSignals.some(value => value.includes('AI provider failed repeatedly')));
  assert.ok(result.possibleSignals.some(value => value.includes('event loop')));
  assert.match(result.summary, /not proof/i);
  assert.equal(result.interpretation, 'observational_only_not_causation');
});

test('generic reason is treated as an absent explanation and old events expire', () => {
  let time = 10000;
  const analyzer = createKickAnalyzer({ now: () => time, windowMs: 5000 });
  analyzer.record('outgoing_chat');
  assert.equal(analyzer.analyze('Kicked').reasonSource, 'generic_server_reason');
  time += 5001;
  const result = analyzer.analyze(' ');
  assert.equal(result.eventCounts.outgoing_chat, 0);
  assert.match(result.summary, /no recorded events/);
});

test('event types, timestamps and movement sampling are bounded', () => {
  let time = 10000;
  const analyzer = createKickAnalyzer({ now: () => time, maxEvents: 16, movementSampleMs: 1000 });
  assert.equal(analyzer.record('untrusted_text'), false);
  assert.equal(analyzer.record('movement_activity'), true);
  assert.equal(analyzer.record('movement_activity'), false);
  time += 1000;
  assert.equal(analyzer.record('movement_activity'), true);
  for (let i = 0; i < 30; i++) analyzer.record('incoming_addressed_message');
  assert.equal(analyzer.status().retainedEvents, 16);
  analyzer.clear();
  assert.equal(analyzer.status().retainedEvents, 0);
});
