'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createToolControls } = require('../src/ai/tool-controls');
const { ALL_TOOLS } = require('../src/ai/game-tools');

const catalogue = [
  { function: { name: 'inspect_world' } },
  { function: { name: 'build_blocks' } },
  { function: { name: 'run_server_command' } }
];

test('tool controls default to enabled and filter only known enabled definitions', () => {
  const controls = createToolControls({ tools: catalogue });
  assert.equal(controls.isEnabled('inspect_world'), true);
  assert.equal(controls.isEnabled('build_blocks'), true);
  assert.equal(controls.isKnown('unknown_tool'), false);
  assert.deepEqual(controls.filterDefinitions(catalogue), catalogue);

  assert.equal(controls.setEnabled('build_blocks', false), true);
  assert.deepEqual(controls.filterDefinitions(catalogue).map(item => item.function.name),
    ['inspect_world', 'run_server_command']);
  assert.equal(controls.isEnabled('build_blocks'), false);
  assert.equal(controls.setEnabled('unknown_tool', true), false);
  assert.equal(controls.setEnabled('inspect_world', 'false'), false);
});

test('bulk controls can disable every tool and selectively re-enable one', () => {
  const controls = createToolControls({ tools: catalogue });
  assert.equal(controls.setAll(false), true);
  assert.deepEqual(controls.snapshot(), [
    { name: 'inspect_world', enabled: false },
    { name: 'build_blocks', enabled: false },
    { name: 'run_server_command', enabled: false }
  ]);
  assert.equal(controls.filterDefinitions(catalogue).length, 0);
  assert.equal(controls.setEnabled('inspect_world', true), true);
  assert.deepEqual(controls.filterDefinitions(catalogue).map(item => item.function.name), ['inspect_world']);
  assert.equal(controls.setAll(1), false);
});

test('tool controls reject duplicate or malformed catalogue entries', () => {
  assert.throws(() => createToolControls({ tools: [...catalogue, catalogue[0]] }), /invalid or duplicate/);
  assert.throws(() => createToolControls({ tools: [{ function: { name: 'Bad Tool' } }] }), /invalid or duplicate/);
  assert.throws(() => createToolControls({ tools: catalogue, enabledByDefault: 'yes' }), /configuration/);
});

test('the production Mineflayer tool catalogue has unique control identifiers', () => {
  const controls = createToolControls({ tools: ALL_TOOLS });
  assert.equal(controls.snapshot().length, ALL_TOOLS.length);
  assert.equal(controls.filterDefinitions(ALL_TOOLS).length, ALL_TOOLS.length);
});
