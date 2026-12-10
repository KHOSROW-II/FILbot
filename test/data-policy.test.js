'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { assertOperatorAcceptance, PLACEHOLDER } = require('../src/policy/operator-acknowledgement');

test('local operator acceptance requires a standalone TRUE and a removed placeholder', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-policy-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'DATA_POLICY.txt');
  const noEnvironmentAcknowledgement = {};

  assert.throws(() => assertOperatorAcceptance(filename, fs, noEnvironmentAcknowledgement), /missing or unreadable/u);
  fs.writeFileSync(filename, 'Read this policy\n' + PLACEHOLDER + '\n');
  assert.throws(() => assertOperatorAcceptance(filename, fs, noEnvironmentAcknowledgement), /has not been accepted/u);
  fs.writeFileSync(filename, 'Read this policy\nTRUE\n');
  assert.equal(assertOperatorAcceptance(filename, fs, noEnvironmentAcknowledgement), true);
  fs.writeFileSync(filename, 'Read this policy\nTRUEISH\n');
  assert.throws(() => assertOperatorAcceptance(filename, fs, noEnvironmentAcknowledgement), /has not been accepted/u);
});

test('deployment environment acknowledgement accepts the unchanged public policy', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-policy-env-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'DATA_POLICY.txt');

  fs.writeFileSync(filename, 'Read this policy\n' + PLACEHOLDER + '\n');
  assert.throws(
    () => assertOperatorAcceptance(filename, fs, { FILBOT_DATA_POLICY_ACKNOWLEDGED: 'false' }),
    /has not been accepted/u
  );
  assert.equal(
    assertOperatorAcceptance(filename, fs, { FILBOT_DATA_POLICY_ACKNOWLEDGED: 'true' }),
    true
  );
  assert.equal(
    assertOperatorAcceptance(filename, fs, { FILBOT_DATA_POLICY_ACKNOWLEDGED: ' TRUE ' }),
    true
  );

  fs.rmSync(filename);
  assert.throws(
    () => assertOperatorAcceptance(filename, fs, { FILBOT_DATA_POLICY_ACKNOWLEDGED: 'true' }),
    /missing or unreadable/u
  );
});

test('operator policy rejects symlinks even when environment acknowledgement is set', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-policy-link-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const target = path.join(directory, 'target.txt');
  const link = path.join(directory, 'DATA_POLICY.txt');
  fs.writeFileSync(target, 'TRUE\n');
  fs.symlinkSync(target, link);
  assert.throws(
    () => assertOperatorAcceptance(link, fs, { FILBOT_DATA_POLICY_ACKNOWLEDGED: 'true' }),
    /regular, non-symlink/u
  );
});
