'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createOfflineChatLogger } = require('../src/diagnostics/offline-chat-logger');

test('offline chat logger writes one JSON record per player and can be toggled', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-offline-chat-'));
  const logger = createOfflineChatLogger({ directory: root, server: 'mc.example.com:25565', enabled: false,
    now: () => Date.UTC(2026, 0, 1) });
  assert.equal((await logger.record({ player: 'Alice', message: 'hello' })).status, 'disabled');
  logger.setEnabled(true);
  assert.equal((await logger.record({ player: 'Alice', message: 'hello' })).status, 'written');
  assert.equal((await logger.record({ player: 'Bob', message: 'hi' })).status, 'written');
  await logger.flush();
  const files = await fs.readdir(path.join(root, 'offline-logs-does-not-exist')).catch(() => []);
  assert.deepEqual(files, []);
  const dirs = await fs.readdir(root);
  assert.equal(dirs.length, 1);
  const serverDir = path.join(root, dirs[0]);
  const alice = await fs.readFile(path.join(serverDir, 'alice.jsonl'), 'utf8');
  assert.deepEqual(alice.trim().split('\n').map(line => JSON.parse(line).message), ['hello']);
  assert.equal((await fs.stat(path.join(serverDir, 'alice.jsonl'))).mode & 0o077, 0);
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
