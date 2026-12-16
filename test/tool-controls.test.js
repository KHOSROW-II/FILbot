'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createToolControls } = require('../src/ai/tool-controls');
const { ALL_TOOLS } = require('../src/ai/game-tools');

const catalogue = [
  { function: { name: 'inspect_world' } },
  { function: { name: 'build_blocks' } },
  { function: { name: 'run_server_command' } }
];

test('tool controls default to enabled and preserve the existing command-owner restriction', () => {
  const controls = createToolControls({ tools: catalogue });
  assert.equal(controls.isEnabled('inspect_world'), true);
  assert.equal(controls.isAllowed('inspect_world'), true);
  assert.equal(controls.getAccess('inspect_world'), 'public');
  assert.equal(controls.getAccess('run_server_command'), 'owner_only');
  assert.equal(controls.isAllowed('run_server_command'), false);
  assert.equal(controls.isAllowed('run_server_command', { isOwner: true }), true);
  assert.equal(controls.isKnown('unknown_tool'), false);
  assert.deepEqual(controls.filterDefinitions(catalogue).map(item => item.function.name),
    ['inspect_world', 'build_blocks']);

  assert.equal(controls.setEnabled('build_blocks', false), true);
  assert.deepEqual(controls.filterDefinitions(catalogue, { isOwner: true }).map(item => item.function.name),
    ['inspect_world', 'run_server_command']);
  assert.equal(controls.isEnabled('build_blocks'), false);
  assert.equal(controls.setEnabled('unknown_tool', true), false);
  assert.equal(controls.setEnabled('inspect_world', 'false'), false);
});

test('owner-only and public access modes are enforced and can be changed independently of enabled state', () => {
  const controls = createToolControls({ tools: catalogue });
  assert.equal(controls.setAccess('inspect_world', 'owner_only'), true);
  assert.equal(controls.isAllowed('inspect_world'), false);
  assert.equal(controls.isAllowed('inspect_world', { isOwner: true }), true);

  assert.equal(controls.setAccess('run_server_command', 'public'), true);
  assert.equal(controls.isAllowed('run_server_command'), true);
  assert.equal(controls.setEnabled('run_server_command', false), true);
  assert.equal(controls.isAllowed('run_server_command'), false, 'disabled must override public access');
  assert.equal(controls.isAllowed('run_server_command', { isOwner: true }), false);

  assert.deepEqual(controls.snapshot(), [
    { name: 'inspect_world', enabled: true, access: 'owner_only' },
    { name: 'build_blocks', enabled: true, access: 'public' },
    { name: 'run_server_command', enabled: false, access: 'public' }
  ]);
  assert.equal(controls.setAccess('inspect_world', 'everyone'), false);
  assert.equal(controls.setAccess('unknown_tool', 'public'), false);
});

test('bulk controls can disable every tool and selectively re-enable one', () => {
  const controls = createToolControls({ tools: catalogue });
  assert.equal(controls.setAll(false), true);
  assert.deepEqual(controls.snapshot().map(item => [item.name, item.enabled]), [
    ['inspect_world', false],
    ['build_blocks', false],
    ['run_server_command', false]
  ]);
  assert.equal(controls.filterDefinitions(catalogue, { isOwner: true }).length, 0);
  assert.equal(controls.setEnabled('inspect_world', true), true);
  assert.deepEqual(controls.filterDefinitions(catalogue).map(item => item.function.name), ['inspect_world']);
  assert.equal(controls.setAll(1), false);
});

test('tool controls persist enabled and access settings independently across restarts', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-tool-controls-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const firstPath = path.join(directory, 'bot-a', 'tools.json');
  const secondPath = path.join(directory, 'bot-b', 'tools.json');
  const first = createToolControls({ tools: catalogue, filePath: firstPath });
  const second = createToolControls({ tools: catalogue, filePath: secondPath });

  assert.equal(first.setEnabled('build_blocks', false), true);
  assert.equal(first.setAccess('inspect_world', 'owner_only'), true);
  assert.equal(second.isEnabled('build_blocks'), true);
  assert.equal(second.getAccess('inspect_world'), 'public');

  const restored = createToolControls({ tools: catalogue, filePath: firstPath });
  assert.equal(restored.isEnabled('build_blocks'), false);
  assert.equal(restored.getAccess('inspect_world'), 'owner_only');
  assert.equal(restored.getAccess('run_server_command'), 'owner_only');
  assert.equal(fs.statSync(firstPath).mode & 0o077, 0);
});

test('malformed persisted state falls back to safe tool defaults', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-tool-controls-invalid-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'tools.json');
  fs.writeFileSync(filePath, '{invalid');
  const controls = createToolControls({ tools: catalogue, filePath });
  assert.equal(controls.isEnabled('build_blocks'), true);
  assert.equal(controls.getAccess('run_server_command'), 'owner_only');
});

test('tool controls reject duplicate or malformed catalogue entries', () => {
  assert.throws(() => createToolControls({ tools: [...catalogue, catalogue[0]] }), /invalid or duplicate/);
  assert.throws(() => createToolControls({ tools: [{ function: { name: 'Bad Tool' } }] }), /invalid or duplicate/);
  assert.throws(() => createToolControls({ tools: catalogue, enabledByDefault: 'yes' }), /configuration/);
  assert.throws(() => createToolControls({ tools: catalogue, ownerOnlyTools: ['Bad Tool'] }), /configuration/);
});

test('the production Mineflayer tool catalogue has unique control identifiers and safe defaults', () => {
  const controls = createToolControls({ tools: ALL_TOOLS });
  assert.equal(controls.snapshot().length, ALL_TOOLS.length);
  assert.equal(controls.filterDefinitions(ALL_TOOLS, { isOwner: true }).length, ALL_TOOLS.length);
  assert.equal(controls.filterDefinitions(ALL_TOOLS).length, ALL_TOOLS.length - 1);
  assert.equal(controls.getAccess('run_server_command'), 'owner_only');
});
