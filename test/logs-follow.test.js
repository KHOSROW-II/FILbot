'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runFollow, parseArgs, matches } = require('../tools/logs-follow');

const APP = 'a'.repeat(32);
const SEGMENT_A = 'b'.repeat(32);
const SEGMENT_B = 'c'.repeat(32);
const SESSION = 'd'.repeat(32);
const TRACE = 'e'.repeat(32);

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-live-follow-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'minecraft', 'chat');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  async function active(segment, records = []) {
    const file = path.join(directory, 'chat-' + APP + '-' + segment + '.jsonl');
    await fs.writeFile(file, records.map(record => JSON.stringify(record)).join('\n') + (records.length ? '\n' : ''), { mode: 0o600 });
    return file;
  }
  return { root, directory, active };
}

function row(event, level = 'INFO', overrides = {}) {
  return {
    timestamp: '2026-12-08T10:00:00.000Z',
    level, subsystem: 'minecraft.chat', event,
    applicationId: APP, sessionId: SESSION, traceId: TRACE,
    operationId: 'f'.repeat(32), sequence: 1, context: { count: 1 },
    ...overrides
  };
}

function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

test('one-shot follow tails only active structured files and applies severity filters', async t => {
  const f = await fixture(t);
  await f.active(SEGMENT_A, [
    row('OLD_EVENT', 'INFO'),
    row('REQUEST_STARTED', 'WARN', { sequence: 2 }),
    row('REQUEST_FAILED', 'ERROR', { sequence: 3 })
  ]);
  await fs.mkdir(path.join(f.root, 'archive', 'minecraft', 'chat'), { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(f.root, 'archive', 'minecraft', 'chat', 'chat-v1-1800000000000-' + SEGMENT_B + '.jsonl'), JSON.stringify(row('SEALED_EVENT')) + '\n', { mode: 0o600 });
  const emitted = [];
  const stats = await runFollow({ root: f.root, once: true, tail: 2, filters: { minLevel: 'WARN' }, onRecord: record => emitted.push(record) });
  assert.deepEqual(emitted.map(record => record.event), ['REQUEST_STARTED', 'REQUEST_FAILED']);
  assert.equal(stats.files, 1);
  assert.equal(stats.matched, 2);
});

test('tail zero starts at the current end without replaying old records', async t => {
  const f = await fixture(t);
  await f.active(SEGMENT_A, [row('OLD_EVENT')]);
  const emitted = [];
  const stats = await runFollow({ root: f.root, once: true, tail: 0, onRecord: record => emitted.push(record) });
  assert.deepEqual(emitted, []);
  assert.equal(stats.files, 1);
});

test('partial JSONL records are emitted only after the newline arrives', async t => {
  const f = await fixture(t);
  const file = await f.active(SEGMENT_A);
  const complete = JSON.stringify(row('AFTER_APPEND', 'INFO', { sequence: 2 }));
  await fs.writeFile(file, complete.slice(0, 25), { mode: 0o600 });
  const controller = new AbortController();
  const emitted = [];
  const running = runFollow({ root: f.root, intervalMs: 50, tail: 1, signal: controller.signal, onRecord: record => emitted.push(record) });
  await wait(100);
  await fs.appendFile(file, complete.slice(25) + '\n');
  for (let index = 0; index < 30 && emitted.length === 0; index++) await wait(20);
  controller.abort();
  await running;
  assert.deepEqual(emitted.map(record => record.event), ['AFTER_APPEND']);
});

test('new rotation segment is discovered and read from its beginning', async t => {
  const f = await fixture(t);
  await f.active(SEGMENT_A, [row('BEFORE_FOLLOW')]);
  const controller = new AbortController();
  const emitted = [];
  const running = runFollow({ root: f.root, intervalMs: 50, tail: 0, signal: controller.signal, onRecord: record => emitted.push(record) });
  await wait(100);
  await f.active(SEGMENT_B, [row('AFTER_ROTATION', 'WARN', { sequence: 4 })]);
  for (let index = 0; index < 30 && emitted.length === 0; index++) await wait(20);
  controller.abort();
  await running;
  assert.deepEqual(emitted.map(record => record.event), ['AFTER_ROTATION']);
});

test('filters support subsystem groups and stable trace/session/operation identifiers', () => {
  const record = row('REQUEST_FAILED', 'ERROR', { subsystem: 'ai.requests' });
  assert.equal(matches(record, { subsystems: new Set(['ai']), minLevel: 'WARN', trace: TRACE, session: SESSION }), true);
  assert.equal(matches(record, { subsystems: new Set(['minecraft']) }), false);
  assert.equal(matches(record, { operation: '0'.repeat(32) }), false);
});

test('CLI argument validation rejects invalid identifiers, levels and unknown switches', () => {
  assert.throws(() => parseArgs(['--trace', 'not-an-id']), /Invalid identifier/);
  assert.throws(() => parseArgs(['--min-level', 'LOUD']), /Invalid --min-level/);
  assert.throws(() => parseArgs(['--unknown']), /Unknown option/);
  assert.throws(() => parseArgs(['--tail', '10001']), /--tail/);
  assert.equal(parseArgs(['--once', '--format', 'jsonl', '--subsystem', 'ai.requests']).format, 'jsonl');
});

test('malformed and oversized lines are bounded while newly discovered files are streamed', async t => {
  const f = await fixture(t);
  await fs.rm(f.directory, { recursive: true, force: true });
  const controller = new AbortController();
  const emitted = [];
  const running = runFollow({ root: f.root, intervalMs: 50, tail: 0, signal: controller.signal, onRecord: record => emitted.push(record) });
  await wait(100);
  await fs.mkdir(f.directory, { recursive: true, mode: 0o700 });
  const file = path.join(f.directory, 'chat-' + APP + '-' + SEGMENT_A + '.jsonl');
  await fs.writeFile(file, 'not-json\n' + 'x'.repeat(300 * 1024) + '\n' + JSON.stringify(row('VALID')) + '\n', { mode: 0o600 });
  for (let index = 0; index < 30 && emitted.length === 0; index++) await wait(20);
  controller.abort();
  const stats = await running;
  assert.deepEqual(emitted.map(record => record.event), ['VALID']);
  assert.equal(stats.malformedLines, 1);
  assert.equal(stats.oversizedLines, 1);
});
