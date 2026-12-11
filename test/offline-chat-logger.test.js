'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createOfflineChatLogger } = require('../src/diagnostics/offline-chat-logger');
const { createOfflineChatControl } = require('../src/diagnostics/offline-chat-control');

test('offline chat logger writes one JSON record per player and can be toggled', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-offline-chat-'));
  const logger = createOfflineChatLogger({ directory: root, server: 'mc.example.com:25565', enabled: false,
    now: () => Date.UTC(2026, 0, 1) });
  assert.equal((await logger.record({ player: 'Alice', message: 'hello' })).status, 'disabled');
  logger.setEnabled(true);
  assert.equal((await logger.record({ player: 'Alice', message: 'hello' })).status, 'written');
  assert.equal((await logger.record({ player: 'Bob', message: 'hi' })).status, 'written');
  await logger.flush();
  const files = await fs.readdir(root);
  assert.deepEqual(files.sort(), ['alice.jsonl', 'bob.jsonl']);
  const alice = await fs.readFile(path.join(root, 'alice.jsonl'), 'utf8');
  assert.deepEqual(alice.trim().split('\n').map(line => JSON.parse(line).message), ['hello']);
  assert.equal((await fs.stat(path.join(root, 'alice.jsonl'))).mode & 0o077, 0);
  await logger.close();
  assert.equal((await logger.record({ player: 'Alice', message: 'late' })).status, 'disabled');
  await fs.rm(root, { recursive: true, force: true });
});

test('offline chat logger rejects invalid identities and malformed messages', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-offline-chat-'));
  const logger = createOfflineChatLogger({ directory: root, server: 'test', enabled: true });
  assert.equal((await logger.record({ player: 'not a player', message: 'hello' })).status, 'invalid');
  assert.equal((await logger.record({ player: 'Alice', message: 'x'.repeat(2049) })).status, 'invalid');
  await logger.close();
  await fs.rm(root, { recursive: true, force: true });
});


test('offline chat control supports explicit on/off overrides across daily quota transitions', () => {
  let enabled = false;
  const changes = [];
  const logger = {
    setEnabled(value) { enabled = value; return true; },
    status() { return { enabled, closed: false }; }
  };
  const control = createOfflineChatControl({
    logger,
    automaticQuotaLoggingEnabled: true,
    onChange: change => changes.push(change)
  });

  assert.equal(control.status().active, false);
  assert.equal(control.onQuotaExhausted(), true);
  assert.equal(control.status().active, true);
  assert.equal(control.onQuotaReset(), true);
  assert.equal(control.status().active, false);

  assert.equal(control.setEnabled(true), true);
  assert.equal(control.status().manualOverride, true);
  assert.equal(control.onQuotaReset(), false, 'daily reset must not override explicit operator-on');
  assert.equal(control.status().active, true);

  assert.equal(control.setEnabled(false), true);
  assert.equal(control.status().manualOverride, false);
  assert.equal(control.onQuotaExhausted(), false, 'quota exhaustion must not override explicit operator-off');
  assert.equal(control.status().active, false);
  assert.deepEqual(changes.map(item => item.source), [
    'daily_quota_exhausted', 'daily_quota_reset', 'operator', 'operator'
  ]);
});

test('offline chat control keeps automatic quota logging disabled when configured off', () => {
  let enabled = false;
  const control = createOfflineChatControl({
    logger: {
      setEnabled(value) { enabled = value; return true; },
      status() { return { enabled }; }
    },
    automaticQuotaLoggingEnabled: false
  });
  assert.equal(control.onQuotaExhausted(), false);
  assert.equal(enabled, false);
  assert.equal(control.setEnabled(true), true);
  assert.equal(enabled, true, 'manual command remains available even when automatic quota logging is disabled');
});

