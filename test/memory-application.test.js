'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createAsyncMemoryStore } = require('../src/social/async-memory-store');
const { scopeForServer } = require('../src/social/memory-store');
const { runMemoryCommand } = require('../src/social/memory-commands');
const { createSocialContext } = require('../src/social/social-context');
const { createSocialInitiative } = require('../src/social/initiative');
const { createServerObserver } = require('../src/social/server-observer');
const { parseAgentConfig } = require('../src/agents/config');
const claim = (player, value = 'teams') => ({ category: 'clan_mechanic', player: null, content: value, source: 'player:' + player, confidence: 'provisional', explicitlyConfirmed: true });
async function waitFor(fn, timeout = 8000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) { try { const result = await fn(); if (result) return result; } catch (_) {} await new Promise(resolve => setTimeout(resolve, 50)); }
  throw Error('Timed out waiting for application state');
}
async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-app-memory-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const scope = scopeForServer('127.0.0.1', 25678);
  const file = path.join(directory, scope + '.json'), lock = path.join(directory, '.filbot-memory.lock');
  return { directory, scope, file, lock, manager: () => createAsyncMemoryStore({ directory, server: scope }) };
}
test('local commands use async manager, require confirmation, export a consistent snapshot and await deletion', async t => {
  const f = await fixture(t), memory = f.manager(); t.after(() => memory.close().catch(() => {})); await memory.initialize();
  await memory.put(claim('Alice')); await memory.put(claim('Bob', 'individuals'));
  const logs = [], command = args => runMemoryCommand({ memory, args, log: (level, text) => logs.push({ level, text }) });
  await command(['status']); assert.match(logs.at(-1).text, /fully_synchronized/);
  await command(['list']); assert.equal(JSON.parse(logs.at(-1).text).length, 2);
  await command(['forget', 'Alice']); assert.match(logs.at(-1).text, /Usage/); assert.equal((await memory.list()).length, 2);
  await command(['export', 'CONFIRM']); const files = (await fs.readdir(f.directory)).filter(n => n.includes('.export-')); assert.equal(files.length, 1);
  assert.equal(JSON.parse(await fs.readFile(path.join(f.directory, files[0]), 'utf8')).records.length, 2);
  await command(['forget', 'Alice', 'CONFIRM']); assert.match(logs.at(-1).text, /removed/); assert.equal((await memory.list()).length, 1);
  await command(['clear', 'CONFIRM']); assert.match(logs.at(-1).text, /cleared/); assert.equal((await memory.list()).length, 0);
  assert.equal(JSON.parse(await fs.readFile(path.join(f.directory, files[0]), 'utf8')).records.length, 2);
  let resolve; const messages = [], pending = runMemoryCommand({ memory: { forgetPlayer: () => new Promise(r => { resolve = r; }) }, args: ['forget', 'Alice', 'CONFIRM'], log: (_, text) => messages.push(text) });
  assert.equal(messages.length, 0); resolve({ state: 'database_committed_json_pending' }); await pending; assert.match(messages[0], /mirror is pending/);
});
test('async memory is connected to social context and initiative without requiring authenticated UUIDs', async t => {
  const f = await fixture(t), memory = f.manager(); await memory.initialize(); t.after(() => memory.close().catch(() => {}));
  assert.equal(parseAgentConfig([], {}).socialIdentityPolicy, 'disabled');
  const social = createSocialContext({ memory });
  assert.equal(typeof social.prepare, 'function');
  assert.equal(typeof social.getConversationHistory, 'function');
  const initiative = createSocialInitiative({ memory, social, getMode: () => 'off', isAvailable: () => false, generate: async () => null, send: () => false });
  assert.equal(await initiative.canContact('Alice'), false);
  assert.throws(() => createServerObserver({ memory }), /paused/);
  const source = await fs.readFile(path.resolve('src/scripts/connect.js'), 'utf8');
  assert.match(source, /const socialContext = createSocialContext/);
  assert.match(source, /const socialInitiative = createSocialInitiative/);
  assert.match(source, /data\/social-memory/);
  assert.doesNotMatch(source, /createMemoryStore\s*\(/);
});
test('actual dashboard process initializes memory, handles commands, reconnects and closes on SIGTERM', { timeout: 25000 }, async t => {
  const f = await fixture(t); let memory = f.manager(); await memory.initialize(); await memory.put(claim('Alice')); await memory.put(claim('Bob')); await memory.close();
  const script = path.resolve('src/scripts/connect.js');
  const child = spawn(process.execPath, [script, '127.0.0.1', '25678', 'FILbot', '1.20.4', '0', '0', '', '--social-memory-dir', f.directory], { cwd: f.directory, env: { ...process.env, TERM: 'xterm', FILBOT_ALLOWED_SERVERS: '127.0.0.1:25678' }, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdout.resume(); child.stderr.resume();
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  const initialLock = await waitFor(async () => (await fs.stat(f.lock)).ino); assert.ok(initialLock);
  const send = text => child.stdin.write(text + '\r');
  let completed = false;
  for (let attempt = 0; attempt < 12 && !completed; attempt++) {
    send('ai memory forget Alice CONFIRM'); await new Promise(resolve => setTimeout(resolve, 300));
    const doc = JSON.parse(await fs.readFile(f.file, 'utf8')); completed = doc.records.length === 1 && doc.records[0].source === 'player:Bob';
  }
  assert.equal(completed, true, 'dashboard deletion must commit through the manager');
  send('ai memory status'); await new Promise(resolve => setTimeout(resolve, 100));
  send('ai memory list'); await new Promise(resolve => setTimeout(resolve, 100));
  send('ai memory export CONFIRM');
  await waitFor(async () => (await fs.readdir(f.directory)).some(name => name.includes('.export-')));
  const sessionDir = path.join(f.directory, 'logs', 'application', 'sessions');
  const sessionFile = await waitFor(async () => (await fs.readdir(sessionDir)).find(name => name.endsWith('.jsonl')));
  send('reconnect');
  const sessionStarts = await waitFor(async () => {
    const rows = (await fs.readFile(path.join(sessionDir, sessionFile), 'utf8')).trim().split('\n').map(JSON.parse).filter(row => row.event === 'SESSION_STARTED');
    return rows.length >= 2 ? rows : null;
  }, 7000);
  assert.notEqual(sessionStarts[0].sessionId, sessionStarts[1].sessionId);
  assert.equal(sessionStarts[0].applicationId, sessionStarts[1].applicationId);
  assert.equal((await fs.stat(f.lock)).ino, initialLock, 'reconnect must retain the application-scoped lock');
  send('ai memory clear CONFIRM'); await waitFor(async () => JSON.parse(await fs.readFile(f.file, 'utf8')).records.length === 0);
  child.kill('SIGTERM'); const [code, signal] = await once(child, 'exit'); assert.equal(signal, null); assert.equal(code, 0);
  await assert.rejects(fs.stat(f.lock), { code: 'ENOENT' }); memory = f.manager(); await memory.initialize(); assert.equal((await memory.list()).length, 0); await memory.close();
});
test('actual application preserves corrupt legacy data and refuses storage commands', { timeout: 15000 }, async t => {
  const f = await fixture(t); await fs.writeFile(f.file, '{broken', { mode: 0o600 });
  const child = spawn(process.execPath, [path.resolve('src/scripts/connect.js'), '127.0.0.1', '25678', 'FILbot', '1.20.4', '0', '0', '', '--social-memory-dir', f.directory], { cwd: f.directory, env: { ...process.env, TERM: 'xterm', FILBOT_ALLOWED_SERVERS: '127.0.0.1:25678' }, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdout.resume(); child.stderr.resume(); t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  await waitFor(async () => (await fs.readdir(path.join(f.directory, 'logs'))).length > 0);
  await new Promise(resolve => setTimeout(resolve, 500)); child.stdin.write('ai memory clear CONFIRM\r');
  await new Promise(resolve => setTimeout(resolve, 300)); assert.equal(await fs.readFile(f.file, 'utf8'), '{broken');
  await assert.rejects(fs.stat(path.join(f.directory, f.scope + '.sqlite')), { code: 'ENOENT' });
  child.kill('SIGTERM'); const [code] = await once(child, 'exit'); assert.equal(code, 1);
});
test('memory shutdown deadline is validated and follows CLI over environment over JSON', () => {
  assert.equal(parseAgentConfig([], {}).memoryShutdownTimeoutMs, 10000);
  const read = () => JSON.stringify({ memoryShutdownTimeoutMs: 2500 });
  assert.equal(parseAgentConfig(['--agent-config', 'settings'], {}, read).memoryShutdownTimeoutMs, 2500);
  assert.equal(parseAgentConfig(['--agent-config', 'settings'], { FILBOT_MEMORY_SHUTDOWN_TIMEOUT: '3000' }, read).memoryShutdownTimeoutMs, 3000);
  assert.equal(parseAgentConfig(['--agent-config', 'settings', '--memory-shutdown-timeout', '4000'], { FILBOT_MEMORY_SHUTDOWN_TIMEOUT: '3000' }, read).memoryShutdownTimeoutMs, 4000);
  assert.throws(() => parseAgentConfig(['--memory-shutdown-timeout', '1'], {}));
  assert.throws(() => parseAgentConfig(['--memory-shutdown-timeout', '120001'], {}));
});
