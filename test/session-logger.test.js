'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const SessionLogger = require('../src/diagnostics/session-logger');

test('writes ordered JSONL session records with private file permissions', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-logs-'));
  const logger = new SessionLogger({ directory, target: 'localhost:25565', username: 'test-bot', version: '1.20.4' });
  logger.write({ kind: 'packet', direction: 'inbound', packet: 'keep_alive' });
  logger.write({ kind: 'lifecycle', name: 'kick', reason: 'verification failed' });
  const filePath = logger.filePath;
  logger.close('test_complete');
  await new Promise(resolve => logger.stream.on('finish', resolve));

  const records = fs.readFileSync(filePath, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.deepEqual(records.map(record => record.sequence), [1, 2, 3, 4]);
  assert.equal(records[0].name, 'start');
  assert.equal(records[1].packet, 'keep_alive');
  assert.equal(records[3].reason, 'test_complete');
  assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
  fs.rmSync(directory, { recursive: true, force: true });
});
