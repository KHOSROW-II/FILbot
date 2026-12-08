'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createExperienceMemory, normalizeRecord } = require('../src/cognition/experience-memory');

test('experience normalization rejects unsafe text and stores only typed decision context', () => {
  const record = normalizeRecord({
    kind: 'skill', skill: 'collect_log', outcome: 'failure', code: 'pathfinding',
    context: {
      gameMode: 'survival', dimension: 'overworld', healthBand: 'healthy', foodBand: 'low',
      threatNearby: true, dangerNearby: false,
      region: { dimension: 'overworld', chunkX: -1, chunkZ: 3 },
      playerName: 'Alice', chat: 'private message', inventoryHash: 'a'.repeat(16)
    }
  }, () => 10);
  assert.equal(record.context.gameMode, 'survival');
  assert.deepEqual(record.context.region, { dimension: 'overworld', chunkX: -1, chunkZ: 3 });
  assert.equal(Object.hasOwn(record.context, 'playerName'), false);
  assert.equal(Object.hasOwn(record.context, 'chat'), false);
  assert.equal(normalizeRecord({ kind: 'skill', skill: 'run_server_command', outcome: 'success' }), null);
  assert.equal(normalizeRecord({ kind: 'skill', skill: 'collect_log', outcome: 'success', context: { command: '/op Alice' } }).context.dimension, 'unknown');
});

test('experience memory persists, reloads, summarizes outcomes and stores discovered regions', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-experience-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'experiences.jsonl');
  const memory = createExperienceMemory({ filePath, now: () => 1000, maxRecords: 32, maxBytes: 32768 });
  await memory.initialize();
  for (const outcome of ['success', 'success', 'failure', 'success']) {
    assert.equal(await memory.record({
      kind: 'skill', skill: 'collect_log', outcome,
      context: { gameMode: 'survival', dimension: 'overworld', healthBand: 'healthy', foodBand: 'healthy' }
    }), true);
  }
  await memory.record({
    kind: 'region',
    region: { dimension: 'overworld', chunkX: -1, chunkZ: 4 },
    blocks: [{ name: 'oak_log', count: 4 }, { name: 'stone', count: 20 }]
  });
  await memory.flush();
  assert.equal(memory.status().state, 'ready');
  assert.equal(memory.lessons({ dimension: 'overworld' })[0].successRate, 0.75);
  assert.equal(memory.lessons()[0].confidence, 'medium');
  for (const outcome of ['failure', 'failure', 'success', 'failure']) {
    await memory.record({ kind: 'goal', goal: 'craft_table', outcome, context: { dimension: 'overworld', gameMode: 'survival' } });
  }
  assert.equal(memory.goalLessons({ dimension: 'overworld', gameMode: 'survival' })[0].goal, 'craft_table');
  assert.equal(memory.goalLessons({ dimension: 'overworld', gameMode: 'survival' })[0].successRate, 0.25);
  assert.equal(memory.recent({ kind: 'skill', limit: 2 }).length, 2);
  assert.equal(memory.knownRegions()[0].region.chunkX, -1);
  await memory.close();

  const reloaded = createExperienceMemory({ filePath });
  await reloaded.initialize();
  assert.equal(reloaded.recent({ limit: 20 }).length, 5);
  assert.equal(reloaded.lessons()[0].attempts, 4);
  await reloaded.close();
});

test('experience memory enforces bounded record retention and ignores malformed records', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-experience-limit-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'experiences.jsonl');
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(filePath, [
    JSON.stringify({ version: 1, kind: 'skill', skill: 'collect_log', outcome: 'success', at: 1, context: {} }),
    '{not-json}',
    JSON.stringify({ version: 1, kind: 'skill', skill: 'run_server_command', outcome: 'success', at: 2, context: {} })
  ].join('\n') + '\n');
  const memory = createExperienceMemory({ filePath, maxRecords: 32 });
  await memory.initialize();
  assert.equal(memory.status().records, 1);
  for (let i = 0; i < 40; i++) {
    await memory.record({ kind: 'goal', goal: 'craft_table', outcome: i % 2 ? 'success' : 'failure' });
  }
  assert.equal(memory.status().records, 32);
  await memory.flush();
  assert.ok((await fs.stat(filePath)).size < 32768);
  await memory.close();
});

test('memory-only mode works without filesystem writes', async () => {
  const memory = createExperienceMemory();
  await memory.initialize();
  assert.equal(await memory.record({ kind: 'goal', goal: 'craft_sticks', outcome: 'success' }), true);
  assert.equal(memory.recent().length, 1);
  await memory.close();
});
