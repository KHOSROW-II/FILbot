'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('TUI launcher redirects Node warnings away from Blessed without discarding them', () => {
  const launcher = fs.readFileSync(path.resolve(__dirname, '../start'), 'utf8');
  assert.ok(
    launcher.includes('node --redirect-warnings=logs/node-warnings.log src/scripts/connect.js'),
    'the interactive launcher must redirect warning output to its log file'
  );

  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-warning-test-'));
  const warningFile = path.join(temporaryDirectory, 'node-warnings.log');
  try {
    const result = spawnSync(
      process.execPath,
      [`--redirect-warnings=${warningFile}`, '-e', "require('node:sqlite')"],
      { encoding: 'utf8' }
    );

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.match(
      fs.readFileSync(warningFile, 'utf8'),
      /ExperimentalWarning: SQLite is an experimental feature/
    );
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});
