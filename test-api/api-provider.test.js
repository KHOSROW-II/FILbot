'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { loadEnvironment } = require('../src/bootstrap/environment');
const { parseAgentConfig } = require('../src/agents/config');
const { ProviderRegistry } = require('../src/ai/provider-registry');
const { createOllamaProvider } = require('../src/ai/providers/ollama');
const { createOpenAICompatibleProvider } = require('../src/ai/providers/openai-compatible');
const { createUsageLedger } = require('../src/ai/usage-ledger');
const { createTokenManager } = require('../src/ai/token-manager');
const { createRequestManager } = require('../src/ai/request-manager');

const optIn = process.env.FILBOT_TEST_API === '1';
let settings = null;
let skipReason = 'Set FILBOT_TEST_API=1 to opt into one real provider request.';
if (optIn) {
  try {
    loadEnvironment();
    settings = parseAgentConfig([], process.env);
    if (!settings.baseUrl || !settings.model || !Object.keys(settings.modelLimits).includes(settings.model)) {
      skipReason = 'Provider URL, model, or explicit model limits are missing from the local configuration.';
      settings = null;
    } else if (settings.apiKeyEnv && !process.env[settings.apiKeyEnv]) {
      skipReason = 'The configured provider credential is not available.';
      settings = null;
    }
  } catch (_) {
    skipReason = 'Local provider configuration could not be loaded or validated.';
  }
}

test('opt-in configured provider accepts one bounded synthetic generation request', {
  skip: settings ? false : skipReason
}, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-api-test-'));
  let ledger, manager, primaryError, cleanupError;
  try {
    ledger = createUsageLedger({ directory, initializationTimeoutMs: 10000 });
    const tokenManager = createTokenManager({ budgetMode: settings.aiBudgetMode, budgets: settings.aiBudgets, ledger });
    const registry = new ProviderRegistry();
    const providerOptions = {
      baseUrl: settings.baseUrl,
      timeoutMs: Math.max(1000, Math.min(settings.timeoutMs, 15000)),
      apiKey: settings.apiKeyEnv ? process.env[settings.apiKeyEnv] : ''
    };
    registry.register(settings.provider, settings.provider === 'ollama'
      ? createOllamaProvider(providerOptions)
      : createOpenAICompatibleProvider(providerOptions));
    manager = createRequestManager({
      invoke: (provider, request) => registry.generate(provider, request),
      tokenManager,
      modelLimits: settings.modelLimits,
      rateLimits: settings.aiRateLimits,
      maxAttempts: 1,
      maxQueued: 1,
      maxActive: 1,
      maxPerModel: 1,
      maxPerCategory: 1,
      queueTimeoutMs: Math.min(settings.timeoutMs, 15000),
      executionTimeoutMs: Math.min(settings.timeoutMs, 15000),
      overallTimeoutMs: Math.min(settings.timeoutMs, 15000)
    });
    await tokenManager.initialize();
    const result = await manager.generate(settings.provider, {
      model: settings.model,
      messages: [
        { role: 'system', content: 'Reply with a brief plain-text greeting.' },
        { role: 'user', content: 'Say hello.' }
      ],
      temperature: 0,
      structured: false,
      maxOutputTokens: 64
    }, { category: 'maintenance' });
    assert.equal(typeof result.text, 'string');
    assert.ok(result.text.trim().length > 0);
    assert.equal(result.provider, settings.provider);
    assert.ok(result.model);
    assert.equal(ledger.status().state, 'ready');
    const accounting = await ledger.summary(0);
    assert.ok(accounting.some(row => row.provider === settings.provider && row.model === settings.model));
    assert.ok(result.usage === null || (result.usage.promptTokens === null || Number.isSafeInteger(result.usage.promptTokens)));
    assert.ok(result.usage === null || (result.usage.completionTokens === null || Number.isSafeInteger(result.usage.completionTokens)));
    process.stdout.write(`Real provider response validated; API requests: 1; provider: ${settings.provider}; token usage: ${result.usage ? 'reported' : 'unreported'}.\n`);
  } catch (error) {
    primaryError = error;
  } finally {
    try { if (manager) await manager.close({ timeoutMs: 10000 }); } catch (error) { cleanupError = cleanupError || error; }
    try { if (ledger) await ledger.close({ timeoutMs: 10000 }); } catch (error) { cleanupError = cleanupError || error; }
    try { await fs.rm(directory, { recursive: true, force: true }); } catch (error) { cleanupError = cleanupError || error; }
  }
  if (primaryError) throw primaryError;
  if (cleanupError) throw cleanupError;
});
