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
  assert.deepEqual(records.map(record => record.sequence), [1, 2, 3, 4, 5]);
  assert.equal(records[0].name, 'start');
  assert.equal(records[1].packet, 'keep_alive');
  assert.equal(records[3].kind, 'summary');
  assert.equal(records[4].reason, 'test_complete');
  assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
  fs.rmSync(directory, { recursive: true, force: true });
});


test('writes a final packet and event summary before the session end record', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-summary-'));
  const logger = new SessionLogger({ directory });
  logger.write({ kind: 'inbound', name: 'keep_alive', state: 'play', elapsedMs: 20 });
  logger.write({ kind: 'outbound', name: 'keep_alive', state: 'play', elapsedMs: 21 });
  logger.write({ kind: 'inbound', name: 'kick_disconnect', state: 'play', elapsedMs: 45 });
  const filePath = logger.filePath;
  logger.close('kicked');
  await new Promise(resolve => logger.stream.on('finish', resolve));
  const records = fs.readFileSync(filePath, 'utf8').trim().split(/\\r?\\n/).map(line => JSON.parse(line));
  const summary = records.find(record => record.kind === 'summary');
  assert.deepEqual(summary.packetTotals, { inbound: 2, outbound: 1 });
  assert.equal(summary.packetTop.inbound.some(item => item.name === 'kick_disconnect'), true);
  assert.deepEqual(summary.lastPackets.map(item => item.name), ['keep_alive', 'keep_alive', 'kick_disconnect']);
  assert.equal(records.at(-1).name, 'end');
  fs.rmSync(directory, { recursive: true, force: true });
});
