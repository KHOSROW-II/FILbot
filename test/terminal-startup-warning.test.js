'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

test('TUI launcher suppresses the SQLite experimental warning without disabling other warning types', () => {
  const launcher = fs.readFileSync(path.resolve(__dirname, '../start'), 'utf8');
  assert.ok(
    launcher.includes('node --disable-warning=ExperimentalWarning src/scripts/connect.js'),
    'the interactive launcher must disable only ExperimentalWarning output'
  );

  const result = spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', '-e', "require('node:sqlite')"],
    { encoding: 'utf8' }
  );

  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /ExperimentalWarning: SQLite is an experimental feature/);
});
