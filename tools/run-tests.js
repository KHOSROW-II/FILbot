'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const testRoot = path.join(root, 'test');
function collect(directory, result = []) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) collect(file, result);
    else if (entry.isFile() && entry.name.endsWith('.test.js')) result.push(file);
  }
  return result;
}

const files = collect(testRoot);
if (!files.length) {
  process.stderr.write('No test suites found under test/.\n');
  process.exitCode = 1;
} else {
  const child = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...files], {
    cwd: root,
    stdio: 'inherit'
  });
  if (child.error) {
    process.stderr.write(`Unable to start Node test runner: ${child.error.message}\n`);
    process.exitCode = 1;
  } else process.exitCode = child.status === null ? 1 : child.status;
}
