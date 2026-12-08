'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { assertOperatorAcceptance, PLACEHOLDER } = require('../src/policy/operator-acknowledgement');

test('operator policy requires a standalone TRUE and a removed placeholder', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-policy-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'DATA_POLICY.txt');
  assert.throws(() => assertOperatorAcceptance(filename), /missing or unreadable/u);
  fs.writeFileSync(filename, 'Read this policy\n' + PLACEHOLDER + '\n');
  assert.throws(() => assertOperatorAcceptance(filename), /not been accepted/u);
  fs.writeFileSync(filename, 'Read this policy\nTRUE\n');
  assert.equal(assertOperatorAcceptance(filename), true);
  fs.writeFileSync(filename, 'Read this policy\nTRUEISH\n');
  assert.throws(() => assertOperatorAcceptance(filename), /not been accepted/u);
});

test('operator policy rejects symlinks', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-policy-link-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const target = path.join(directory, 'target.txt');
  const link = path.join(directory, 'DATA_POLICY.txt');
  fs.writeFileSync(target, 'TRUE\n');
  fs.symlinkSync(target, link);
  assert.throws(() => assertOperatorAcceptance(link), /regular, non-symlink/u);
});
