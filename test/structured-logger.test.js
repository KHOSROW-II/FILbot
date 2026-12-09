'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
const { loggingConfig } = require('../src/diagnostics/logging-config');
const { createStorageCoordinator } = require('../src/diagnostics/storage-coordinator');
const { DatabaseSync } = require('node:sqlite');
const { ProviderRegistry } = require('../src/ai/provider-registry');
const gunzip = promisify(zlib.gunzip);
async function fixture(t, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-log-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return { directory, logger: createStructuredLogger({ directory, ...options }) };
}
async function directoryFixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-log-root-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}
async function events(logger, name) {
  const file = logger.status().subsystems[name].file;
  return (await fs.readFile(file, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
}
test('default logging root uses a dedicated structured subdirectory', () => {
  const config = loggingConfig({});
  assert.equal(config.directory, path.resolve('./logs/structured'));
});

test('separate JSONL files share correlation across asynchronous provider boundary without secrets', async t => {
  const { logger } = await fixture(t); const registry = new ProviderRegistry({ diagnostics: logger.ai });
  registry.register('ollama', { async generate() { await new Promise(resolve => setImmediate(resolve)); return { text: 'private response', usage: { promptTokens: 9, completionTokens: 2 } }; } });
  const secret = 'sk-private-token-EXAMPLE0123456789';
  await logger.withTrace(async () => {
    logger.chat.info('MESSAGE_RECEIVED', { messageLength: 19, message: 'private chat ' + secret, password: secret, nested: { authorization: secret } });
    const response = await registry.generate('ollama', { model: secret, messages: [{ role: 'user', content: 'private chat ' + secret }] });
    assert.equal(response.text, 'private response');
    logger.chat.info('REPLY_SENT', { sent: true, reply: response.text });
  });
  await logger.close(); const chat = await events(logger, 'chat'), ai = await events(logger, 'ai');
  assert.equal(chat.length, 2); assert.equal(ai.length, 2); assert.equal(chat[0].traceId, ai[0].traceId); assert.equal(chat[0].operationId, ai[1].operationId);
  assert.match(chat[0].timestamp, /^\d{4}-\d\d-\d\dT.*Z$/u); assert.equal(chat[0].level, 'INFO'); assert.notEqual(logger.status().subsystems.chat.file, logger.status().subsystems.ai.file);
  const combined = JSON.stringify([chat, ai]); assert.ok(!combined.includes(secret)); assert.ok(!combined.includes('private chat')); assert.ok(!combined.includes('private response'));
  assert.equal((await fs.stat(logger.status().subsystems.chat.file)).mode & 0o077, 0);
});
test('redacts exception text and arbitrary nested/circular objects', async t => {
  const { logger } = await fixture(t); const value = {}; value.circular = value;
  logger.errors.error('UNEXPECTED_ERROR', { error: new Error('password=hunter2 Bearer secret'), value, authorization: 'Bearer secret' });
  await logger.close(); const [entry] = await events(logger, 'errors');
  assert.equal(entry.error.message, '[redacted]'); assert.equal(entry.error.name, 'Error');
  assert.doesNotMatch(JSON.stringify(entry), /hunter2|Bearer|secret/u);
});
test('safe provider diagnostics retain parameter metadata but redact error body contents', async t => {
  const { logger } = await fixture(t);
  const error = Object.assign(new Error('secret prompt and bearer token'), {
    status: 400, providerErrorType: 'invalid_request_error',
    providerErrorCode: 'unsupported_value', providerErrorParam: 'reasoning_effort',
    providerRequestId: 'req_abc123', providerToolFailureReason: 'invalid_arguments_json'
  });
  logger.provider.error('REQUEST_FAILED', { provider: 'openai-compatible', httpStatus: 400, error });
  await logger.close();
  const [entry] = await events(logger, 'provider');
  assert.equal(entry.context.httpStatus, 400);
  assert.equal(entry.error.providerErrorType, 'invalid_request_error');
  assert.equal(entry.error.providerErrorCode, 'unsupported_value');
  assert.equal(entry.error.providerErrorParam, 'reasoning_effort');
  assert.equal(entry.error.providerRequestId, 'req_abc123');
  assert.equal(entry.error.providerToolFailureReason, 'invalid_arguments_json');
  assert.equal(entry.error.message, '[redacted]');
  assert.doesNotMatch(JSON.stringify(entry), /secret prompt|bearer token/);
});

test('bounded priority queue drops lower-priority entries and rotates compressed archives', async t => {
  const { logger, directory } = await fixture(t, { maxEvents: 3, maxFileBytes: 1024, defaultLevel: 'TRACE' });
  for (let i = 0; i < 100; i++) logger.movement.trace('POSITION_SAMPLE', { x: i });
  logger.movement.error('MOVEMENT_FAILED', { error: new Error('secret') });
  await assert.rejects(logger.flush(), { code: 'LOG_FLUSH_FAILED' }); assert.ok(logger.status().subsystems.movement.dropped > 0);
  for (let i = 0; i < 12; i++) { logger.movement.info('GOAL_CREATED', { x: i }); await logger.flush(); }
  await logger.close(); const archives = await fs.readdir(path.join(directory, 'archive', 'gameplay', 'movement'));
  assert.ok(archives.length > 0); const parsed = (await gunzip(await fs.readFile(path.join(directory, 'archive', 'gameplay', 'movement', archives[0])))).toString('utf8').trim().split('\n').map(JSON.parse);
  assert.ok(parsed.length > 0); assert.equal((await fs.stat(path.join(directory, 'archive', 'gameplay', 'movement', archives[0]))).mode & 0o077, 0);
});
test('invalid logging directory degrades without throwing into gameplay', async t => {
  const { directory } = await fixture(t); const target = path.join(directory, 'outside'); await fs.mkdir(target);
  const link = path.join(directory, 'link'); await fs.symlink(target, link);
  const logger = createStructuredLogger({ directory: link });
  assert.doesNotThrow(() => logger.connection.info('CONNECTION_ATTEMPT', {})); await assert.rejects(logger.flush(), { code: 'LOG_FLUSH_FAILED' });
  assert.equal(logger.status().subsystems.connection.error, 'LOG_UNSAFE_DIRECTORY'); assert.equal(logger.status().subsystems.connection.lastFailure.operation, 'create_or_append'); assert.equal(logger.status().subsystems.connection.dropped, 1); await assert.rejects(logger.close());
  assert.deepEqual(await fs.readdir(target), []);
});
test('actual dashboard emits connection and local-command logs, retains logger across reconnect, then closes', { timeout: 20000 }, async t => {
  const { spawn } = require('node:child_process'); const { once } = require('node:events');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-log-app-')); t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const logDir = path.join(directory, 'structured');
  const child = spawn(process.execPath, [path.resolve('src/scripts/connect.js'), '127.0.0.1', '25678', 'FILbot', '1.20.4', '0', '0', '', '--social-memory-dir', path.join(directory, 'memory')], {
    cwd: directory, env: { ...process.env, TERM: 'xterm', FILBOT_ALLOWED_SERVERS: '127.0.0.1:25678', FILBOT_STRUCTURED_LOG_DIR: logDir, FILBOT_LOG_PERFORMANCE_SAMPLE_MS: '1000' }, stdio: ['pipe', 'pipe', 'pipe']
  }); child.stdout.resume(); let loggerDiagnostics = ''; child.stderr.setEncoding('utf8'); child.stderr.on('data', chunk => { loggerDiagnostics += chunk.split('\n').filter(line => line.startsWith('[structured-log]')).join('\n').slice(-4000); }); t.after(async () => { if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited; } });
  async function waitFor(fn) { const until = Date.now() + 8000; while (Date.now() < until) { try { const value = await fn(); if (value) return value; } catch (_) {} await new Promise(resolve => setTimeout(resolve, 50)); } throw Error('dashboard log timeout; ' + loggerDiagnostics); }
  const connectionDir = path.join(logDir, 'minecraft', 'connection');
  const connectionFile = await waitFor(async () => (await fs.readdir(connectionDir)).find(name => name.startsWith('connection-')));
  await waitFor(async () => (await fs.readdir(path.join(logDir, 'storage', 'database'))).some(name => name.startsWith('database-')));
  child.stdin.write('ai memory status\r');
  await waitFor(async () => (await fs.readdir(path.join(logDir, 'storage', 'memory'))).some(name => name.startsWith('memory-')));
  await new Promise(resolve => setTimeout(resolve, 100));
  child.stdin.write('logging status\r');
  const dashDir = path.join(logDir, 'administration', 'dashboard');
  await waitFor(async () => (await fs.readdir(dashDir)).find(name => name.startsWith('dashboard-')));
  child.stdin.write('reconnect\r');
  await waitFor(async () => (await fs.readFile(path.join(connectionDir, connectionFile), 'utf8')).split('CONNECTION_ATTEMPT').length >= 3);
  const perfDir = path.join(logDir, 'application', 'performance');
  const perfFile = await waitFor(async () => (await fs.readdir(perfDir)).find(name => name.startsWith('performance-')));
  await waitFor(async () => (await fs.readFile(path.join(perfDir, perfFile), 'utf8')).includes('PERFORMANCE_SAMPLE'));
  child.kill('SIGTERM'); const [code] = await once(child, 'exit'); assert.equal(code, 0);
  assert.equal(loggerDiagnostics, '', 'the dashboard subprocess should not report logger persistence failures');
  const rows = (await fs.readFile(path.join(connectionDir, connectionFile), 'utf8')).trim().split('\n').map(JSON.parse);
  const attempts = rows.filter(row => row.event === 'CONNECTION_ATTEMPT'); assert.equal(attempts.length, 2); assert.notEqual(attempts[0].sessionId, attempts[1].sessionId); assert.equal(attempts[0].applicationId, attempts[1].applicationId);
  const files = await fs.readdir(path.join(logDir, 'application', 'system')); assert.ok(files.some(name => name.startsWith('system-')));
  const storageDir = path.join(logDir, 'storage'); const storageFiles = await fs.readdir(path.join(storageDir, 'memory'));
  const memory = (await fs.readFile(path.join(storageDir, 'memory', storageFiles.find(name => name.startsWith('memory-'))), 'utf8')).trim().split('\n').map(JSON.parse);
  const dashboardFiles = await fs.readdir(dashDir); const dashboard = (await fs.readFile(path.join(dashDir, dashboardFiles.find(name => name.startsWith('dashboard-'))), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(memory.some(row => dashboard.some(command => row.traceId && row.traceId === command.traceId)));
  assert.ok((await fs.readdir(path.join(storageDir, 'database'))).some(name => name.startsWith('database-')));
});
test('rotation preserves pre-segment historical archives and active files', async t => {
  const { logger, directory } = await fixture(t, { maxFileBytes: 1024, retentionDays: 1 });
  const archiveDir = path.join(directory, 'archive', 'gameplay', 'movement'); await fs.mkdir(archiveDir, { recursive: true, mode: 0o700 });
  const old = `movement-${Date.now() - 2 * 86400000}-${'a'.repeat(32)}.jsonl.gz`;
  await fs.writeFile(path.join(archiveDir, old), 'old'); await fs.writeFile(path.join(archiveDir, 'unrelated.jsonl.gz'), 'keep');
  for (let i = 0; i < 8; i++) { logger.movement.info('GOAL_CREATED', { x: i }); await logger.flush(); }
  assert.ok(logger.status().subsystems.movement.rotations > 0);
  assert.equal(await fs.readFile(path.join(archiveDir, old), 'utf8'), 'old');
  assert.equal(await fs.readFile(path.join(archiveDir, 'unrelated.jsonl.gz'), 'utf8'), 'keep');
  assert.ok(await fs.stat(logger.status().subsystems.movement.file)); await logger.close();
});
test('malformed caller objects cannot crash logging', async t => {
  const { logger } = await fixture(t); const hostile = new Proxy({}, { ownKeys() { throw Error('secret'); } });
  assert.doesNotThrow(() => logger.chat.info('MESSAGE_RECEIVED', hostile)); await logger.close();
});


test('AI request diagnostics retain approved lifecycle metadata and redact unsafe error details', async t => {
  const { logger } = await fixture(t);
  const error = Object.assign(new Error('private prompt and credential=secret'), { code: 'AI_LEDGER_INDETERMINATE' });
  logger.ai.warn('AI_REQUEST_PROVIDER_SETTLED', {
    provider: 'ollama', category: 'agent_decision', state: 'indeterminate',
    attempt: 2, durationMs: 120, inputTokens: 25, outputTokens: 7,
    usageSource: 'provider_reported', reservedTokens: 64, error
  });
  await logger.close();
  const [entry] = await events(logger, 'ai');
  assert.equal(entry.context.provider, 'ollama');
  assert.equal(entry.context.category, 'agent_decision');
  assert.equal(entry.context.state, 'indeterminate');
  assert.equal(entry.context.attempt, 2);
  assert.equal(entry.context.inputTokens, 25);
  assert.equal(entry.context.usageSource, 'provider_reported');
  assert.equal(entry.error.code, 'AI_LEDGER_INDETERMINATE');
  assert.equal(entry.error.message, '[redacted]');
  assert.doesNotMatch(JSON.stringify(entry), /private prompt|credential=secret/);
});

test('coordinated writers persist concurrent subsystem events and close leases and reservations', async t => {
  const directory = await directoryFixture(t);
  const logger = createStructuredLogger({ directory });
  for (let i = 0; i < 8; i++) {
    logger.system.info('APP_START', { count: i });
    logger.ai.info('AI_REQUEST_STARTED', { count: i });
  }
  await logger.close();
  assert.equal(logger.status().storage.coordinator, 'closed');
  assert.equal(logger.status().storage.writerLeaseAcquired, false);
  assert.equal(logger.status().storage.reservationCount, 0);
  const db = new DatabaseSync(path.join(directory, '.storage-coordinator', 'state.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leases').get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM actors WHERE state='closed'").get().n, 1);
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE state='committed'").get().n >= 2);
  } finally { db.close(); }
  for (const name of ['system', 'ai']) assert.equal((await events(logger, name)).length, 8);
});

test('coordinator reservation failures are visible and never reported as persisted', async t => {
  const directory = await directoryFixture(t);
  const logger = createStructuredLogger({ directory, coordinatorFactory(root) {
    const coordinator = createStorageCoordinator(root);
    return { ...coordinator, reserve: async () => { throw Object.assign(new Error('private storage detail'), { code: 'COORD_CAPACITY_EXCEEDED' }); } };
  } });
  assert.equal(logger.ai.info('AI_REQUEST_STARTED', { count: 1 }), true);
  await assert.rejects(logger.flush(), { code: 'LOG_FLUSH_FAILED' });
  const status = logger.status();
  assert.equal(status.subsystems.ai.durability.written, 0);
  assert.equal(status.subsystems.ai.durability.lostOrUncertain, 1);
  assert.equal(status.subsystems.ai.lastFailure.operation, 'create_or_append');
  assert.equal(status.subsystems.ai.lastFailure.errorCode, 'COORD_CAPACITY_EXCEEDED');
  assert.equal(status.subsystems.ai.lastFailure.reservationAcquired, false);
  assert.equal(status.subsystems.ai.lastFailure.retryAttempted, false);
  assert.doesNotMatch(JSON.stringify(status), /private storage detail/);
  await logger.close();
  assert.equal(logger.status().storage.coordinator, 'closed');
});

test('worker initialization failures reject recovery and release the logger lifecycle', async t => {
  const directory = await directoryFixture(t);
  const initError = Object.assign(new Error('private initialization detail'), { code: 'COORD_WORKER_FAILED' });
  const logger = createStructuredLogger({ directory, coordinatorFactory: () => ({ ready: Promise.reject(initError), close: async () => {} }) });
  assert.equal(logger.connection.info('CONNECTION_ATTEMPT', {}), true);
  await assert.rejects(logger.flush(), { code: 'LOG_FLUSH_FAILED' });
  const status = logger.status();
  assert.equal(status.recovery.state, 'failed');
  assert.equal(status.recovery.error.errorCode, 'COORD_WORKER_FAILED');
  assert.ok(status.failures.recent.some(failure => failure.operation === 'recover'));
  await assert.rejects(logger.close());
  assert.equal(logger.status().closed, true);
});

test('read-only logger roots expose the permission error and keep the fallback non-recursive', { skip: typeof process.getuid !== 'function' || process.getuid() === 0 }, async t => {
  const directory = await directoryFixture(t);
  await fs.chmod(directory, 0o500);
  t.after(() => fs.chmod(directory, 0o700).catch(() => {}));
  const logger = createStructuredLogger({ directory });
  logger.system.error('APP_START', {});
  await assert.rejects(logger.flush(), { code: 'LOG_FLUSH_FAILED' });
  const status = logger.status();
  assert.equal(status.recovery.state, 'failed');
  assert.equal(status.recovery.error.errorCode, 'EACCES');
  assert.ok(status.failures.total <= 3);
  assert.equal(status.failures.recent.at(-1).retryAttempted, false);
  await assert.rejects(logger.close());
});
