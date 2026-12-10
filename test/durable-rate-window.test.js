'use strict';

// Durable rate admission is exercised through the real SQLite worker and the
// production request manager, including restart, retries, atomicity and migration.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createUsageLedger } = require('../src/ai/usage-ledger');
const { createTokenManager } = require('../src/ai/token-manager');
const { createRequestManager } = require('../src/ai/request-manager');

const request = {
  model: 'local-model', maxOutputTokens: 10,
  messages: [{ role: 'system', content: 'system' }, { role: 'user', content: 'user' }]
};

test('the token manager is the single runtime facade for durable writes, rate admission and history', { timeout: 10000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-accounting-facade-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const ledger = createUsageLedger({ directory });
  const tokens = createTokenManager({ ledger });
  await tokens.initialize();

  const requestId = 'a'.repeat(32);
  const reservation = tokens.reserve({
    requestId, provider: 'ollama', model: 'local-model', category: 'interactive_chat',
    inputTokens: 24, outputTokens: 16
  });
  await reservation.durable;

  const admission = await tokens.admitRate({
    timestamp: Date.now(), provider: 'ollama', reservedTokens: 40,
    globalLimits: { requestsPerMinute: 1, tokensPerMinute: null },
    providerLimits: null
  });
  assert.equal(admission.admitted, true);
  assert.equal(tokens.ledgerStatus().state, 'ready');

  const pending = await tokens.recent(10);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].requestId, requestId);
  assert.equal(pending[0].state, 'reserved');

  const settlement = tokens.reconcile(requestId, {
    usage: { promptTokens: 20, completionTokens: 12 }, dispatched: true,
    state: 'succeeded', durationMs: 120, attempts: 1
  });
  await settlement.durable;
  const [settled] = await tokens.recent(10);
  assert.equal(settled.state, 'succeeded');
  assert.equal(settled.inputTokens, 20);
  assert.equal(settled.outputTokens, 12);
  await tokens.closeLedger();
  assert.equal(tokens.ledgerStatus().state, 'closed');
});

test('the token manager is the single runtime facade for durable writes, rate admission and history', { timeout: 10000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-accounting-facade-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const ledger = createUsageLedger({ directory });
  const tokens = createTokenManager({ ledger });
  await tokens.initialize();

  const requestId = 'a'.repeat(32);
  const reservation = tokens.reserve({
    requestId, provider: 'ollama', model: 'local-model', category: 'interactive_chat',
    inputTokens: 24, outputTokens: 16
  });
  await reservation.durable;

  const admission = await tokens.admitRate({
    timestamp: Date.now(), provider: 'ollama', reservedTokens: 40,
    globalLimits: { requestsPerMinute: 1, tokensPerMinute: null },
    providerLimits: null
  });
  assert.equal(admission.admitted, true);
  assert.equal(tokens.ledgerStatus().state, 'ready');

  const pending = await tokens.recent(10);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].requestId, requestId);
  assert.equal(pending[0].state, 'reserved');

  const settlement = tokens.reconcile(requestId, {
    usage: { promptTokens: 20, completionTokens: 12 }, dispatched: true,
    state: 'succeeded', durationMs: 120, attempts: 1
  });
  await settlement.durable;
  const [settled] = await tokens.recent(10);
  assert.equal(settled.state, 'succeeded');
  assert.equal(settled.inputTokens, 20);
  assert.equal(settled.outputTokens, 12);
  await tokens.closeLedger();
  assert.equal(tokens.ledgerStatus().state, 'closed');
});

test('a dispatch before restart still consumes the global one-minute request window', { timeout: 10000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-durable-rate-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let calls = 0;
  async function lifetime() {
    const ledger = createUsageLedger({ directory });
    const tokens = createTokenManager({ ledger });
    await tokens.initialize();
    const manager = createRequestManager({
      invoke: async () => { calls++; return { text: 'ok', usage: { promptTokens: 1, completionTokens: 1 } }; },
      tokenManager: tokens,
      modelLimits: { 'local-model': { context: 4096, maxInput: 3000, maxOutput: 100 } },
      rateLimits: { global: { requestsPerMinute: 1 } },
      queueTimeoutMs: 200, executionTimeoutMs: 1000, overallTimeoutMs: 1000
    });
    return { manager, ledger };
  }
  let instance = await lifetime();
  try { await instance.manager.generate('ollama', request); }
  finally { await instance.manager.close(); await instance.ledger.close(); }
  instance = await lifetime();
  let result, error;
  try {
    try { result = await instance.manager.generate('ollama', request); } catch (caught) { error = caught; }
    const [blocked] = await instance.ledger.recent();
    assert.equal(blocked.state, 'failed');
    assert.equal(blocked.attempts, 0, 'a rejected rate admission is not a provider attempt');
  } finally { await instance.manager.close(); await instance.ledger.close(); }
  assert.equal(result, undefined, 'the restarted manager must not dispatch while the previous attempt is in the window');
  assert.ok(error && ['AI_QUEUE_TIMEOUT', 'AI_RATE_LIMIT_TIMEOUT'].includes(error.code));
  assert.equal(calls, 1);
});


test('durable rate admission is atomic across concurrent attempts', { timeout: 10000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-rate-atomic-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const ledger = createUsageLedger({ directory });
  await ledger.initialize();
  try {
    const timestamp = Date.now();
    const input = {
      timestamp, provider: 'ollama', reservedTokens: 10,
      globalLimits: { requestsPerMinute: 1, tokensPerMinute: null },
      providerLimits: null
    };
    const results = await Promise.all([
      ledger.admitRate(input),
      ledger.admitRate(input),
      ledger.admitRate(input)
    ]);
    assert.equal(results.filter(result => result.admitted).length, 1);
    assert.ok(results.filter(result => !result.admitted).every(result => result.retryAfterMs > 0));
  } finally {
    await ledger.close();
  }
});

test('each provider retry consumes a durable rate-window event', { timeout: 10000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-rate-retry-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const ledger = createUsageLedger({ directory });
  const tokens = createTokenManager({ ledger });
  await tokens.initialize();
  let calls = 0;
  const manager = createRequestManager({
    invoke: async () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error('rate limited'), { status: 429, retryAfterMs: 1 });
      return { text: 'ok', usage: { promptTokens: 1, completionTokens: 1 } };
    },
    tokenManager: tokens,
    modelLimits: { 'local-model': { context: 4096, maxInput: 3000, maxOutput: 100 } },
    rateLimits: { global: { requestsPerMinute: 2 } },
    maxAttempts: 2, queueTimeoutMs: 1000, executionTimeoutMs: 2000, overallTimeoutMs: 3000
  });
  try {
    const result = await manager.generate('ollama', request);
    assert.equal(result.text, 'ok');
    assert.equal(calls, 2);
    const third = await ledger.admitRate({
      timestamp: Date.now(), provider: 'ollama', reservedTokens: 1,
      globalLimits: { requestsPerMinute: 2, tokensPerMinute: null },
      providerLimits: null
    });
    assert.equal(third.admitted, false, 'both the original call and its retry must consume the window');
  } finally {
    await manager.close();
    await ledger.close();
  }
});

test('version-1 ledgers migrate with a one-minute fail-closed cooldown', { timeout: 10000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-rate-migrate-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'ai-usage.sqlite');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(filename);
  db.exec(`CREATE TABLE requests (
    request_id TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, provider TEXT NOT NULL,
    model TEXT NOT NULL, category TEXT NOT NULL, reserved_input INTEGER NOT NULL,
    reserved_output INTEGER NOT NULL, state TEXT NOT NULL, input_tokens INTEGER,
    output_tokens INTEGER, usage_source TEXT, duration_ms INTEGER, attempts INTEGER
  ); PRAGMA application_id=1179208789; PRAGMA user_version=1`);
  db.close();
  await fs.chmod(filename, 0o600);

  const ledger = createUsageLedger({ directory });
  await ledger.initialize();
  try {
    const timestamp = Date.now();
    const input = {
      timestamp, provider: 'ollama', reservedTokens: 10,
      globalLimits: { requestsPerMinute: 1, tokensPerMinute: null },
      providerLimits: null
    };
    const blocked = await ledger.admitRate(input);
    assert.equal(blocked.admitted, false);
    assert.ok(blocked.retryAfterMs > 0 && blocked.retryAfterMs <= 60000);
    const afterCooldown = await ledger.admitRate({ ...input, timestamp: timestamp + 60001 });
    assert.equal(afterCooldown.admitted, true);
  } finally {
    await ledger.close();
  }
});

test('durable rate accounting rejects a backwards wall clock', { timeout: 10000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-rate-clock-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const ledger = createUsageLedger({ directory });
  await ledger.initialize();
  const timestamp = Date.now();
  const input = {
    timestamp, provider: 'ollama', reservedTokens: 10,
    globalLimits: { requestsPerMinute: 1, tokensPerMinute: null },
    providerLimits: null
  };
  await ledger.admitRate(input);
  await assert.rejects(ledger.admitRate({ ...input, timestamp: timestamp - 1 }), { code: 'AI_LEDGER_CLOCK_ROLLBACK' });
  assert.equal(ledger.status().state, 'degraded');
  await assert.rejects(ledger.close());
});
