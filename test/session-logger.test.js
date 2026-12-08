'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const SessionLogger = require('../src/diagnostics/session-logger');
const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
async function records(file) { return (await fs.readFile(file, 'utf8')).trim().split('\n').map(JSON.parse); }
test('session adapter routes bounded summaries, packets and lifecycle to shared engine without private payloads', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-session-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const engine = createStructuredLogger({ directory, defaultLevel: 'DEBUG' });
  const sessionId = engine.newId();
  const logger = new SessionLogger({ logger: engine, sessionId, target: 'private-server', username: 'private-player' });
  logger.write({ kind: 'inbound', name: 'keep_alive', elapsedMs: 20, password: 'secret' });
  logger.write({ kind: 'outbound', name: 'chat', message: 'private chat' });
  logger.write({ kind: 'lifecycle', name: 'kick', reason: 'private reason' });
  logger.close('test_complete'); await logger.finished; await engine.close();
  const sessions = await records(logger.filePath), packets = await records(engine.status().subsystems.packets.file);
  const connection = await records(engine.status().subsystems.connection.file);
  assert.deepEqual(sessions.map(x => x.event), ['SESSION_STARTED', 'SESSION_SUMMARY', 'SESSION_ENDED']);
  assert.deepEqual(packets.map(x => x.event), ['PACKET_RECEIVED', 'PACKET_SENT']);
  assert.equal(connection[0].event, 'CONNECTION_EVENT');
  assert.equal(sessions[1].context.inboundCount, 1); assert.equal(sessions[1].context.outboundCount, 1);
  assert.equal(sessions[1].context.count, 3); assert.ok(sessions.every(x => x.sessionId === sessionId));
  assert.equal((await fs.stat(logger.filePath)).mode & 0o077, 0);
  assert.doesNotMatch(JSON.stringify([sessions, packets, connection]), /private-server|private-player|secret|private chat|private reason/);
  assert.deepEqual((await fs.readdir(directory)).sort(), ['.owners', 'application', 'minecraft']);
  const owners = path.join(directory, '.owners');
  assert.equal((await fs.stat(owners)).mode & 0o077, 0);
  for (const name of await fs.readdir(owners)) assert.doesNotMatch(await fs.readFile(path.join(owners, name), 'utf8'), /private-server|private-player|secret|private chat|private reason/);
});

test('reconnecting sessions share an application ID and use distinct session IDs', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-session-reconnect-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const engine = createStructuredLogger({ directory });
  const first = new SessionLogger({ logger: engine }); first.close(); await first.finished;
  const second = new SessionLogger({ logger: engine }); second.close(); await second.finished; await engine.close();
  const starts = (await records(first.filePath)).filter(x => x.event === 'SESSION_STARTED');
  assert.equal(starts.length, 2); assert.notEqual(starts[0].sessionId, starts[1].sessionId); assert.equal(starts[0].applicationId, starts[1].applicationId);
});

test('session adapter preserves bounded packet aggregates and meaningful safe transitions', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-session-groups-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const engine = createStructuredLogger({ directory, defaultLevel: 'DEBUG' });
  const logger = new SessionLogger({ logger: engine });
  logger.write({ kind: 'inbound', name: 'position', detail: { username: 'private' } });
  logger.write({ kind: 'outbound', name: 'keep_alive' });
  logger.write({ kind: 'inbound', name: 'chunk_data' });
  logger.write({ kind: 'inbound', name: 'secret-custom-packet' });
  logger.write({ kind: 'follow', name: 'target_lost', detail: { username: 'private' } });
  logger.write({ kind: 'pathfinder', name: 'path_update', detail: { status: 'noPath', pathLength: 2, followTarget: 'private' } });
  logger.close(); await logger.finished; await engine.close();
  const summary = (await records(logger.filePath)).find(x => x.event === 'SESSION_SUMMARY');
  assert.equal(summary.context.inboundCount, 3); assert.equal(summary.context.outboundCount, 1);
  for (const key of ['movementPacketCount', 'keepalivePacketCount', 'worldPacketCount', 'otherPacketCount']) assert.equal(summary.context[key], 1);
  const follow = await records(engine.status().subsystems.follow.file), paths = await records(engine.status().subsystems.pathfinding.file);
  assert.equal(follow[0].event, 'FOLLOW_TARGET_LOST'); assert.equal(paths[0].event, 'PATHFINDER_PATH_UPDATE');
  assert.deepEqual(paths[0].context, { pathLength: 2, status: 'noPath' });
  assert.doesNotMatch(JSON.stringify([summary, follow, paths]), /private|secret-custom-packet/);
});
