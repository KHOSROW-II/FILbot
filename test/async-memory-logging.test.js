'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
const { createAsyncMemoryStore } = require('../src/social/async-memory-store');
const { scopeForServer } = require('../src/social/memory-store');

test('memory lifecycle emits correlated, privacy-safe diagnostics without memory content or player names', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-memory-diagnostics-'));
  const logRoot = path.join(root, 'logs');
  const memoryRoot = path.join(root, 'memory');
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const logger = createStructuredLogger({ directory: logRoot, defaultLevel: 'DEBUG' });
  const memory = createAsyncMemoryStore({
    directory: memoryRoot,
    server: scopeForServer('example.test', 25565),
    logger
  });

  await memory.initialize();
  const result = await memory.put({
    category: 'clan_mechanic',
    player: null,
    content: 'teams',
    source: 'player:PrivatePlayerName',
    confidence: 'provisional',
    explicitlyConfirmed: true
  });
  assert.equal(result.state, 'fully_synchronized');
  await memory.close();
  await logger.flush();

  const file = logger.status().subsystems.memory.file;
  const records = (await fs.readFile(file, 'utf8')).trim().split('\n').map(JSON.parse);
  const events = records.map(record => record.event);
  for (const expected of [
    'INITIALIZATION_STARTED',
    'INITIALIZATION_COMPLETED',
    'PERSISTENCE_STARTED',
    'DATABASE_COMMIT_COMPLETED',
    'MIRROR_SYNCHRONIZED'
  ]) assert.ok(events.includes(expected), 'missing ' + expected);

  const transaction = records.filter(record =>
    ['PERSISTENCE_STARTED', 'DATABASE_COMMIT_COMPLETED', 'MIRROR_SYNCHRONIZED'].includes(record.event));
  assert.equal(new Set(transaction.map(record => record.traceId)).size, 1);
  assert.equal(new Set(transaction.map(record => record.operationId)).size, 1);
  assert.ok(transaction.every(record => record.traceId && record.operationId));
  const serialized = JSON.stringify(records);
  assert.doesNotMatch(serialized, /PrivatePlayerName|teams|clan_mechanic/);
  assert.ok(records.some(record => record.context.count === 1));
  assert.ok(records.some(record => Number.isFinite(record.context.durationMs)));
  await logger.close();
});
