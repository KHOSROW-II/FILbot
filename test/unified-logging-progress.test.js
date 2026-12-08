'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
const { loggingConfig } = require('../src/diagnostics/logging-config');
const { MovementLogger } = require('../src/diagnostics/movement-logger');

async function fixture(t) { const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-unified-')); t.after(() => fs.rm(dir, { recursive: true, force: true })); return dir; }
async function rows(file) { return (await fs.readFile(file, 'utf8')).trim().split('\n').map(JSON.parse); }
test('logging config is enabled by default, validates values, and prefers the new root', () => {
  const cfg = loggingConfig({}); assert.equal(cfg.directory, path.resolve('./logs')); assert.equal(cfg.maxFileEvents, 10000); assert.equal(cfg.movementSampleMs, 250);
  assert.equal(loggingConfig({ FILBOT_STRUCTURED_LOG_DIR: './old', FILBOT_LOG_ROOT: './new' }).directory, path.resolve('./new'));
  assert.equal(loggingConfig({ FILBOT_STRUCTURED_LOG_DIR: './old' }).directory, path.resolve('./old'));
  assert.throws(() => loggingConfig({ FILBOT_LOG_MAX_FILE_EVENTS: '0' }), /FILBOT_LOG_MAX_FILE_EVENTS/);
  assert.throws(() => loggingConfig({ FILBOT_LOG_MOVEMENT_ENABLED: 'yes' }), /FILBOT_LOG_MOVEMENT_ENABLED/);
  assert.throws(() => loggingConfig({ FILBOT_LOG_LEVEL: 'LOUD' }), /FILBOT_LOG_LEVEL/);
});
test('only allowlisted nested movement telemetry survives; cycles, names and secrets do not', async t => {
  const directory = await fixture(t), logger = createStructuredLogger({ directory });
  const cycle = { x: 5 }; cycle.position = cycle;
  logger.movement.info('MOVEMENT_PHYSICS_TICK', { movementSequence: 1, movement: {
    bot: { position: { x: 1, y: 64, z: -2, password: 'hunter2' }, velocity: { x: 0.1, y: -0.08, z: 0 }, controls: { forward: true, jump: false, authorization: 'secret' } },
    target: { username: 'private-player', position: cycle }, message: 'private message', token: 'secret'
  } });
  await logger.close(); const [row] = await rows(logger.status().subsystems.movement.file);
  assert.deepEqual(row.context.movement.bot.position, { x: 1, y: 64, z: -2 });
  assert.equal(row.context.movement.bot.velocity.y, -0.08); assert.equal(row.context.movement.bot.controls.forward, true);
  assert.doesNotMatch(JSON.stringify(row), /private|hunter2|secret/); assert.equal(row.subsystem, 'gameplay.movement');
});
test('retention runs at startup and periodically without deleting historical and unrecognized files', async t => {
  const directory = await fixture(t), archive = path.join(directory, 'archive', 'minecraft', 'chat'); await fs.mkdir(archive, { recursive: true });
  const clock = 1800000000000, old = `chat-${clock - 3 * 86400000}-${'a'.repeat(32)}.jsonl.gz`, recent = `chat-${clock - 1000}-${'b'.repeat(32)}.jsonl.gz`;
  await fs.writeFile(path.join(archive, old), 'old'); await fs.writeFile(path.join(archive, recent), 'recent'); await fs.writeFile(path.join(archive, 'unrecognized.jsonl.gz'), 'keep');
  await fs.writeFile(path.join(directory, 'session-old.jsonl'), 'legacy');
  const logger = createStructuredLogger({ directory, now: () => clock, retentionDays: 1, retentionIntervalMs: 20 });
  await logger.runRetention(); assert.equal(await fs.readFile(path.join(archive, old), 'utf8'), 'old');
  assert.equal(await fs.readFile(path.join(archive, recent), 'utf8'), 'recent');
  assert.equal(await fs.readFile(path.join(archive, 'unrecognized.jsonl.gz'), 'utf8'), 'keep');
  assert.equal(await fs.readFile(path.join(directory, 'session-old.jsonl'), 'utf8'), 'legacy');
  const late = `chat-${clock - 4 * 86400000}-${'c'.repeat(32)}.jsonl.gz`; await fs.writeFile(path.join(archive, late), 'late');
  const runs = logger.status().retention.runs; await new Promise(resolve => setTimeout(resolve, 90));
  assert.equal(await fs.readFile(path.join(archive, late), 'utf8'), 'late');
  assert.ok(logger.status().retention.runs > runs); assert.equal(logger.status().retention.removed, 0); await logger.close();
});
test('movement adapter samples frequent physics events but preserves server corrections and bounded queues', async t => {
  const directory = await fixture(t), engine = createStructuredLogger({ directory, maxFileEvents: 3, maxEvents: 8 });
  const bot = new EventEmitter(), client = new EventEmitter(); client.write = () => {}; bot._client = client;
  bot.entity = { position: { x: 1, y: 64, z: 2 }, velocity: { x: 0, y: 0, z: 0 } }; bot.players = {}; bot.getControlState = () => false;
  let time = 1000; const movement = new MovementLogger({ bot, logger: engine, now: () => time, sampleMs: 250 }); movement.start();
  for (let i = 0; i < 100; i++) bot.emit('physicsTick'); await Promise.resolve();
  client.emit('packet', { x: 2, y: 64, z: 2, teleportId: 7 }, { name: 'position', state: 'play' });
  time += 300; bot.emit('physicsTick'); await Promise.resolve(); movement.stop(); await movement.finished; await engine.close();
  const state = engine.status().subsystems.movement; assert.ok(state.rotations >= 1); assert.equal(state.queued, 0);
  const { discover, timeline } = require('../src/diagnostics/log-timeline'); const found = [], stats = { matched: 0, malformed: 0, partial: 0, archives: 0 };
  for await (const row of timeline(await discover(directory), {}, stats)) found.push(row);
  assert.equal(found.filter(row => row.event === 'MOVEMENT_PHYSICS_TICK').length, 2);
  assert.equal(found.filter(row => row.event === 'MOVEMENT_SERVER_POSITION_CORRECTION').length, 1);
  assert.ok(found.some(row => row.context.omittedSamples === 99));
  assert.ok(!found.some(row => JSON.stringify(row).includes('username')));
});

test('archive path failure retains the source and reports the failed write', async t => {
  const directory = await fixture(t), outside = path.join(directory, 'outside');
  await fs.mkdir(outside); await fs.mkdir(path.join(directory, 'archive', 'gameplay'), { recursive: true });
  await fs.symlink(outside, path.join(directory, 'archive', 'gameplay', 'movement'));
  const engine = createStructuredLogger({ directory, maxFileEvents: 1 });
  engine.movement.info('MOVEMENT_FIRST', { count: 1 }); await engine.flush();
  const file = engine.status().subsystems.movement.file, before = await fs.readFile(file, 'utf8');
  engine.movement.info('MOVEMENT_SECOND', { count: 2 }); await assert.rejects(engine.flush(), { code: 'LOG_FLUSH_FAILED' });
  assert.equal(await fs.readFile(file, 'utf8'), before); assert.equal(engine.status().subsystems.movement.error, 'WRITE_OR_ROTATION_FAILED');
  assert.ok(engine.status().subsystems.movement.dropped >= 1); assert.deepEqual(await fs.readdir(outside), []); await engine.close();
});

test('offline status reports disk totals and per-subsystem inventory', async t => {
  const directory = await fixture(t), logger = createStructuredLogger({ directory });
  logger.chat.info('MESSAGE_RECEIVED', { messageLength: 3 }); logger.ai.info('REQUEST_STARTED', {}); await logger.close();
  const { spawnSync } = require('node:child_process');
  const result = spawnSync(process.execPath, [path.resolve('tools/logs-status.js'), '--root', directory], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr); const inventory = JSON.parse(result.stdout);
  assert.equal(inventory.activeFiles, 2); assert.equal(inventory.subsystems['minecraft.chat'].activeFiles, 1);
  assert.equal(inventory.subsystems['ai.requests'].activeFiles, 1); assert.equal(inventory.totalBytes, inventory.activeBytes + inventory.archiveBytes);
});

test('chat component diagnostic reasons distinguish limits and unsupported content without persisting text', async t => {
  const { inspectChatText } = require('../src/social/bounded-chat-text');
  let deep = { text: 'private' }; for (let i = 0; i < 20; i++) deep = { text: '', extra: [deep] };
  assert.equal(inspectChatText(deep).reason, 'component_depth_limit');
  assert.equal(inspectChatText({ text: 'x'.repeat(2049) }).reason, 'formatted_text_too_long');
  assert.equal(inspectChatText({ text: '', extra: Array.from({ length: 300 }, () => ({ text: 'x' })) }).reason, 'component_node_limit');
  assert.equal(inspectChatText({ translate: 'chat.type.text', with: ['private'] }).reason, 'unsupported_component');
  assert.equal(inspectChatText({ text: null }).reason, 'invalid_component');
  const directory = await fixture(t), logger = createStructuredLogger({ directory, defaultLevel: 'DEBUG' });
  logger.chat.debug('MESSAGE_CLASSIFIED', { packetType: 'system', componentNodes: 4, reason: 'component_depth_limit', message: 'private' });
  await logger.close(); const [row] = await rows(logger.status().subsystems.chat.file);
  assert.deepEqual(row.context, { packetType: 'system', componentNodes: 4, reason: 'component_depth_limit' });
  assert.doesNotMatch(JSON.stringify(row), /private/);
});

test('retention ignores symlinks and hard links even when archive names look managed', async t => {
  const directory = await fixture(t), archive = path.join(directory, 'archive', 'minecraft', 'chat'); await fs.mkdir(archive, { recursive: true });
  const clock = 1800000000000, stamp = clock - 4 * 86400000, original = path.join(directory, 'user-data');
  await fs.writeFile(original, 'keep me');
  const hard = path.join(archive, `chat-${stamp}-${'d'.repeat(32)}.jsonl.gz`);
  const sym = path.join(archive, `chat-${stamp}-${'e'.repeat(32)}.jsonl.gz`);
  await fs.link(original, hard); await fs.symlink(original, sym);
  const logger = createStructuredLogger({ directory, now: () => clock, retentionDays: 1 });
  await logger.runRetention(); assert.equal(await fs.readFile(original, 'utf8'), 'keep me');
  assert.equal((await fs.lstat(hard)).nlink, 2); assert.equal((await fs.lstat(sym)).isSymbolicLink(), true);
  assert.equal(logger.status().retention.removed, 0); await logger.close();
});

test('movement sample microtasks are bounded and cannot leak into a restarted session', async t => {
  const directory = await fixture(t), engine = createStructuredLogger({ directory, maxEvents: 4096 });
  const bot = new EventEmitter(), client = new EventEmitter(); client.write = () => {}; bot._client = client;
  bot.entity = { position: { x: 1, y: 64, z: 2 }, velocity: { x: 0, y: 0, z: 0 } }; bot.players = {}; bot.getControlState = () => false;
  const movement = new MovementLogger({ bot, logger: engine, sampleMs: 0 }); movement.start();
  for (let i = 0; i < 10000; i++) bot.emit('physicsTick');
  movement.stop(); movement.start(); await Promise.resolve(); movement.stop(); await movement.finished; await engine.close();
  const file = engine.status().subsystems.movement.file; const records = await rows(file);
  assert.equal(records.filter(record => record.event === 'MOVEMENT_PHYSICS_TICK').length, 0);
});

test('low-priority floods reserve queue space for errors', async t => {
  const directory = await fixture(t), logger = createStructuredLogger({ directory, maxEvents: 8, maxBytes: 4096, defaultLevel: 'TRACE' });
  for (let i = 0; i < 100; i++) logger.movement.trace('SAMPLE', { count: i });
  assert.ok(logger.status().subsystems.movement.queued <= 7);
  assert.equal(logger.movement.error('MOVEMENT_FAILED', {}), true); await logger.close();
  const entries = await rows(logger.status().subsystems.movement.file);
  assert.ok(entries.some(row => row.event === 'MOVEMENT_FAILED')); assert.ok(logger.status().subsystems.movement.dropped > 0);
});

test('offline inventory reports corrupt, partial and legacy logs without modifying them', async t => {
  const directory = await fixture(t), sub = path.join(directory, 'minecraft', 'chat'), arch = path.join(directory, 'archive', 'minecraft', 'chat');
  await fs.mkdir(sub, { recursive: true }); await fs.mkdir(arch, { recursive: true });
  await fs.writeFile(path.join(sub, 'sample.jsonl'), '{"timestamp":"2026-01-01T00:00:00Z"}\ninvalid\npartial');
  await fs.writeFile(path.join(arch, 'bad.jsonl.gz'), 'not a gzip');
  await fs.writeFile(path.join(directory, 'session-old.jsonl'), '{"kind":"old"}\n');
  const { spawnSync } = require('node:child_process');
  const result = spawnSync(process.execPath, [path.resolve('tools/logs-status.js'), '--root', directory], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr); const value = JSON.parse(result.stdout);
  assert.equal(value.corruptFiles, 1); assert.equal(value.malformedLines, 1); assert.equal(value.incompleteLines, 1);
  assert.equal(value.legacyFiles, 1); assert.equal(value.legacyContentsInspected, false);
  assert.equal(await fs.readFile(path.join(arch, 'bad.jsonl.gz'), 'utf8'), 'not a gzip');
  assert.ok(value.limits.maxFileBytes > 0);
});
