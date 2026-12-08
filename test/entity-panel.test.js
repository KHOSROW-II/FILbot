'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getNearbyEntityRows } = require('../src/terminal/entity-panel');

test('entity panel includes nearby useful entities and limits radius and row count', () => {
  const bot = { entity: { id: 1, position: { x: 0, y: 64, z: 0 } }, entities: {} };
  for (let i = 0; i < 30; i++) bot.entities[i + 2] = {
    id: i + 2, type: i % 2 ? 'mob' : 'object', name: i % 2 ? 'zombie' : 'item_frame',
    position: { x: i / 2, y: 64, z: 0 }
  };
  bot.entities[100] = { id: 100, type: 'mob', name: 'distant', position: { x: 80, y: 64, z: 0 } };
  const result = getNearbyEntityRows(bot, { radius: 20, limit: 8 });
  assert.equal(result.rows.length, 8);
  assert.equal(result.total, 30);
  assert.equal(result.radius, 20);
  assert.ok(result.rows.some(row => row.text.includes('item_frame')));
  assert.ok(result.rows.every(row => !row.text.includes('distant')));
});

test('entity panel handles missing world positions without exposing an unbounded list', () => {
  assert.deepEqual(getNearbyEntityRows({ entities: {} }), { rows: [], total: 0, radius: 24 });
});
