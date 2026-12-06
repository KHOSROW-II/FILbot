'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { flattenChatComponentText } = require('../src/behavior/chat-component-text');

test('flattens typed protocol chat components and ignores formatting metadata', () => {
  const reason = {
    type: 'compound',
    value: {
      text: { type: 'string', value: '' },
      extra: {
        type: 'list',
        value: {
          type: 'compound',
          value: [
            { text: { type: 'string', value: '---------' }, color: { type: 'string', value: 'gray' } },
            { text: { type: 'string', value: 'Kicked for invalid movement' }, bold: { type: 'byte', value: 1 } }
          ]
        }
      }
    }
  };

  assert.equal(flattenChatComponentText(reason), '---------Kicked for invalid movement');
});

test('flattens arrays, nested extras, and ordinary strings', () => {
  assert.equal(flattenChatComponentText([
    { text: 'Server says: ', extra: [{ text: 'move more slowly' }] },
    '!'
  ]), 'Server says: move more slowly!');
  assert.equal(flattenChatComponentText(null), '');
});
