'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePlayerAnalyzerFocusCommand } = require('../src/social/player-analyzer-focus-command');

test('parses the exact Player Analyzer Full Focus command in the web console', () => {
  assert.deepEqual(parsePlayerAnalyzerFocusCommand('player analyzer full focus on'), { action: 'on' });
  assert.deepEqual(parsePlayerAnalyzerFocusCommand('player analyzer full focus off'), { action: 'off' });
  assert.deepEqual(parsePlayerAnalyzerFocusCommand('player analyzer full focus status'), { action: 'status' });
  assert.deepEqual(parsePlayerAnalyzerFocusCommand('player analyzer full focus'), { action: 'status' });
});

test('accepts aliases and harmless whitespace/case differences', () => {
  assert.deepEqual(parsePlayerAnalyzerFocusCommand('  PLAYER   ANALYZER FULL FOCUS ON  '), { action: 'on' });
  assert.deepEqual(parsePlayerAnalyzerFocusCommand('.player analyzer full focus off'), { action: 'off' });
  assert.deepEqual(parsePlayerAnalyzerFocusCommand('player-analyzer full-focus on'), { action: 'on' });
  assert.deepEqual(parsePlayerAnalyzerFocusCommand('.player-analyzer full-focus status'), { action: 'status' });
});

test('does not consume incomplete or unrelated commands', () => {
  for (const value of ['', 'player analyzer', 'player analyzer focus on', 'player analyzer full focus maybe',
    'player analyzer full focus on now', 'agent status', null, 42]) {
    assert.equal(parsePlayerAnalyzerFocusCommand(value), null);
  }
});
