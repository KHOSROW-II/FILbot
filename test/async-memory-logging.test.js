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

  const logger = createStructuredLogger({ directory: logRoot, defaultLevel: 'DEBUG' });
  const memory = createAsyncMemoryStore({
    directory: memoryRoot,
    server: scopeForServer('example.test', 25565),
    logger
  });
  let initialized = false;
  let loggerClosed = false;
  t.after(async () => {
    if (initialized) await memory.close();
    if (!loggerClosed) await logger.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  await memory.initialize();
  initialized = true;
  const result = await memory.put({
    category: 'observed_dimension',
    player: null,
    content: 'overworld',
    source: 'observation',
    confidence: 'observed',
    explicitlyConfirmed: false
  });
  assert.equal(result.state, 'fully_synchronized');
  await memory.close();
  initialized = false;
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
  assert.doesNotMatch(serialized, /PrivatePlayerName|overworld|observed_dimension/);
  assert.ok(records.some(record => record.context.count === 1));
  assert.ok(records.some(record => Number.isFinite(record.context.durationMs)));
  await logger.close();
  loggerClosed = true;
});
