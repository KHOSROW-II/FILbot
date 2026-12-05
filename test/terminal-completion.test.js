`use strict`;

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseServerCommandInput,
  getLocalCompletions,
  normalizeServerSuggestions
} = require('../src/terminal/command-completion');

test('parses cmd and /cmd server completion input', () => {
  assert.deepEqual(parseServerCommandInput('cmd /reg'), { prefix: 'cmd ', query: '/reg' });
  assert.deepEqual(parseServerCommandInput('/cmd /reg'), { prefix: '/cmd ', query: '/reg' });
  assert.deepEqual(parseServerCommandInput('cmd '), { prefix: 'cmd ', query: '/' });
  assert.equal(parseServerCommandInput('cmd'), null);
});

test('completes local commands and movement arguments', () => {
  assert.ok(getLocalCompletions('.pla').includes('.players'));
  assert.deepEqual(getLocalCompletions('.move for'), ['.move forward']);
});

test('completes known players and files case-insensitively', () => {
  assert.deepEqual(getLocalCompletions('.follow al', ['Alex', 'Steve']), ['.follow Alex']);
  assert.deepEqual(getLocalCompletions('.file con', [], ['config.txt', 'commands.txt']), ['.file config.txt', '.file commands.txt']);
});

test('normalizes Mineflayer string and object suggestions', () => {
  assert.deepEqual(
    normalizeServerSuggestions([{ match: '/register' }, { match: '/login' }, '/help', {}], 'cmd '),
    ['cmd /register', 'cmd /login', 'cmd /help']
  );
});
