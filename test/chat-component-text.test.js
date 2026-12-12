'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { flattenChatComponentText } = require('../src/behavior/chat-component-text');
const { inspectChatText } = require('../src/social/bounded-chat-text');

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

test('bounded chat inspection unwraps typed protocol NBT components without bypassing limits', () => {
  const component = {
    type: 'compound',
    value: {
      text: { type: 'string', value: '' },
      extra: {
        type: 'list',
        value: {
          type: 'compound',
          value: [
            { text: { type: 'string', value: '[VIP] Alice: ' }, color: { type: 'string', value: 'gold' } },
            { text: { type: 'string', value: 'hello everyone' }, bold: { type: 'byte', value: 1 } }
          ]
        }
      }
    }
  };

  const inspected = inspectChatText(component);
  assert.equal(inspected.text, '[VIP] Alice: hello everyone');
  assert.equal(inspected.reason, null);
  assert.equal(inspectChatText(component, { maxDepth: 3 }).reason, 'component_depth_limit');
  assert.equal(inspectChatText(component, { maxNodes: 4 }).reason, 'component_node_limit');
});
