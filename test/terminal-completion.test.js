'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseServerCommandInput,
  getLocalCompletions,
  normalizeServerSuggestions
} = require('../src/terminal/command-completion');

test('parses wrapped server completion input', () => {
  assert.deepEqual(parseServerCommandInput('cmd /reg'), { prefix: 'cmd /', query: '/reg' });
  assert.deepEqual(parseServerCommandInput('/cmd /reg'), { prefix: '/cmd /', query: '/reg' });
  assert.deepEqual(parseServerCommandInput('cmd '), { prefix: 'cmd /', query: '/' });
  assert.deepEqual(parseServerCommandInput('cmd /gamemode cre'), { prefix: 'cmd /gamemode ', query: '/gamemode cre' });
  assert.equal(parseServerCommandInput('cmd'), null);
});

test('parses native slash-prefixed server commands and arguments', () => {
  assert.deepEqual(parseServerCommandInput('/cre'), { prefix: '/', query: '/cre' });
  assert.deepEqual(parseServerCommandInput('/'), { prefix: '/', query: '/' });
  assert.deepEqual(parseServerCommandInput('/gamemode cre'), { prefix: '/gamemode ', query: '/gamemode cre' });
  assert.equal(parseServerCommandInput('creative'), null);
});

test('completes local commands and movement arguments', () => {
  assert.ok(getLocalCompletions('.pla').includes('.players'));
  assert.deepEqual(getLocalCompletions('.move for'), ['.move forward']);
});

test('completes known players and files case-insensitively', () => {
  assert.deepEqual(getLocalCompletions('.follow al', ['Alex', 'Steve']), ['.follow Alex']);
  assert.deepEqual(getLocalCompletions('.file co', [], ['config.txt', 'commands.txt']), ['.file config.txt', '.file commands.txt']);
});

test('normalizes Mineflayer suggestions while preserving command prefixes', () => {
  assert.deepEqual(
    normalizeServerSuggestions([{ match: 'creative' }, { match: '/creative' }, '/help', {}], '/'),
    ['/creative', '/creative', '/help']
  );
  assert.deepEqual(
    normalizeServerSuggestions([{ match: 'creative' }, { match: 'survival' }], 'cmd /gamemode '),
    ['cmd /gamemode creative', 'cmd /gamemode survival']
  );
});


test('clean command aliases are available through local tab completion', () => {
  const values = getLocalCompletions('cl');
  assert.ok(values.includes('clean'));
  assert.ok(values.includes('clear'));
  assert.ok(getLocalCompletions('.cl').includes('.clean'));
  assert.ok(getLocalCompletions('.cl').includes('.clear'));
});


test('completes Player Analyzer Full Focus on, off and status commands', () => {
  assert.deepEqual(getLocalCompletions('player analyzer full focus '), [
    'player analyzer full focus on',
    'player analyzer full focus off',
    'player analyzer full focus status'
  ]);
  assert.deepEqual(getLocalCompletions('.player analyzer full focus o'), [
    '.player analyzer full focus on',
    '.player analyzer full focus off'
  ]);
});
