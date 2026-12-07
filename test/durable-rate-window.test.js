'use strict';

// This integration test defines the post-restart admission contract using the
// real SQLite worker. It intentionally fails until durable rate accounting is
// implemented; do not interpret the current process-local window as durable.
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
  } finally { await instance.manager.close(); await instance.ledger.close(); }
  assert.equal(result, undefined, 'the restarted manager must not dispatch while the previous attempt is in the window');
  assert.ok(error && ['AI_QUEUE_TIMEOUT', 'AI_RATE_LIMIT_TIMEOUT'].includes(error.code));
  assert.equal(calls, 1);
});
