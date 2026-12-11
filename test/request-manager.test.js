'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createUsageLedger } = require('../src/ai/usage-ledger');
const { createRequestManager } = require('../src/ai/request-manager');
const { createTokenManager } = require('../src/ai/token-manager');
const request = (text = 'hello') => ({ model: 'model-a', maxOutputTokens: 30, messages: [{ role: 'system', content: 'safety' }, { role: 'user', content: text }] });
function fixture(invoke, options = {}) {
  const tokenManager = createTokenManager();
  const manager = createRequestManager({ invoke, tokenManager, modelLimits: { 'model-a': { context: 4096, maxInput: 4000, maxOutput: 100 } }, ...options });
  return { manager, tokenManager };
}
const response = () => ({ text: 'ok', usage: { promptTokens: 8, completionTokens: 2 } });
const tick = () => new Promise(resolve => setImmediate(resolve));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(predicate, message) {
  const deadline = Date.now() + 3000;
  while (!predicate() && Date.now() < deadline) await delay(5);
  assert.ok(predicate(), message || 'Timed out waiting for test condition');
}
test('bounded global and per-model concurrency with prompt-free status', async () => {
  const releases = []; let running = 0, max = 0;
  const { manager } = fixture(async () => { running++; max = Math.max(max, running); await new Promise(r => releases.push(r)); running--; return response(); }, { maxActive: 2, maxPerModel: 1, maxQueued: 3, maxPerCategory: 3 });
  const first = manager.submit('ollama', request('private text')); await waitFor(() => releases.length === 1, 'first request did not dispatch');
  const second = manager.submit('ollama', request()); const third = manager.submit('ollama', request());
  assert.equal(manager.status().active.length, 1); assert.equal(manager.status().queued.length, 2); assert.doesNotMatch(JSON.stringify(manager.status()), /private text/);
  releases.shift()(); await first.promise; await waitFor(() => releases.length === 1, 'second request did not dispatch'); assert.equal(max, 1);
  releases.shift()(); await second.promise; await waitFor(() => releases.length === 1, 'third request did not dispatch'); releases.shift()(); await third.promise;
  assert.equal(manager.status().stats.succeeded, 3); await manager.close();
});
test('queued cancellation prevents provider calls and releases its reservation', async () => {
  let release, calls = 0; const { manager, tokenManager } = fixture(async () => { calls++; await new Promise(r => { release = r; }); return response(); }, { maxActive: 1, maxPerModel: 1 });
  const a = manager.submit('ollama', request()); await waitFor(() => typeof release === 'function', 'first request did not dispatch'); const b = manager.submit('ollama', request());
  const cancelled = assert.rejects(b.promise, { code: 'AI_CANCELLED' }); assert.equal(manager.cancel(b.requestId), true); await cancelled;
  await waitFor(() => tokenManager.status().pendingReservations === 1, 'cancelled reservation did not settle'); assert.equal(calls, 1); release(); await a.promise; await manager.close();
});
test('provider ignoring abort retains active slot and reservation until its real result', async () => {
  let release, calls = 0; const { manager, tokenManager } = fixture(async () => { calls++; await new Promise(r => { release = r; }); return response(); }, { maxActive: 1, maxPerModel: 1, executionTimeoutMs: 20 });
  const a = manager.submit('ollama', request()); await assert.rejects(a.promise, { code: 'AI_REQUEST_TIMEOUT' });
  assert.equal(manager.status().active.length, 1); assert.equal(tokenManager.status().pendingReservations, 1);
  const b = manager.submit('ollama', request()); await delay(5); assert.equal(calls, 1);
  release(); await waitFor(() => calls === 2, 'second request did not dispatch'); release(); await b.promise; assert.equal(tokenManager.status().pendingReservations, 0); await manager.close();
});
test('request manager preserves tool-call identifiers and result metadata for provider round trips', async () => {
  let actual;
  const { manager } = fixture(async (_provider, request) => { actual = request; return response(); });
  const input = {
    model: 'model-a', maxOutputTokens: 30,
    messages: [
      { role: 'system', content: 'safety' },
      { role: 'user', content: 'inspect' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'filbot-1-1', type: 'function', function: { name: 'inspect_world', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'filbot-1-1', name: 'inspect_world', content: '{"status":"ok"}' },
      { role: 'user', content: 'what did you find?' }
    ],
    tools: [{ type: 'function', function: { name: 'inspect_world', description: 'Read world.', parameters: { type: 'object', properties: {} } } }]
  };
  await manager.submit('ollama', input).promise;
  assert.equal(actual.messages[2].tool_calls[0].id, 'filbot-1-1');
  assert.equal(actual.messages[3].tool_call_id, 'filbot-1-1');
  assert.equal(actual.messages[3].name, 'inspect_world');
  await manager.close();
});


test('context reduction may prune old chat turns while retaining current tool definitions', async () => {
  let actual;
  const { manager } = fixture(async (_provider, request) => { actual = request; return response(); }, {
    modelLimits: { 'model-a': { context: 500, maxInput: 470, maxOutput: 30 } }
  });
  const tools = [{ type: 'function', function: {
    name: 'inspect_world', description: 'Read the live world state.',
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false }
  } }];
  await manager.submit('ollama', {
    model: 'model-a',
    maxOutputTokens: 30,
    tools,
    messages: [
      { role: 'system', content: 'safety' },
      { role: 'user', content: 'old conversation '.repeat(40) },
      { role: 'assistant', content: 'old answer '.repeat(30) },
      { role: 'user', content: 'latest request' }
    ]
  }).promise;
  assert.equal(actual.messages.at(-1).content, 'latest request');
  assert.doesNotMatch(JSON.stringify(actual.messages), /old conversation|old answer/);
  assert.deepEqual(actual.tools, tools);
  await manager.close();
});

test('context reduction never prunes a tool-call exchange even when current tools are supplied', async () => {
  const { manager } = fixture(async () => response(), {
    modelLimits: { 'model-a': { context: 200, maxInput: 180, maxOutput: 30 } }
  });
  assert.throws(() => manager.submit('ollama', {
    model: 'model-a', maxOutputTokens: 30,
    tools: [{ type: 'function', function: { name: 'inspect_world', parameters: { type: 'object', properties: {} } } }],
    messages: [
      { role: 'system', content: 'safety' },
      { role: 'user', content: 'first' },
      { role: 'assistant', content: '', tool_calls: [{ id: 'filbot-1-1', type: 'function', function: { name: 'inspect_world', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'filbot-1-1', name: 'inspect_world', content: 'result '.repeat(80) },
      { role: 'user', content: 'latest' }
    ]
  }), { code: 'AI_CONTEXT_LIMIT' });
  await manager.close();
});

test('context reduction preserves system and latest user; missing or impossible limits reject', async () => {
  let actual; const { manager } = fixture(async (_, request) => { actual = request; return response(); }, { modelLimits: { 'model-a': { context: 200, maxInput: 180, maxOutput: 30 } } });
  const input = { model: 'model-a', maxOutputTokens: 30, messages: [{ role: 'system', content: 'safety' }, { role: 'user', content: 'old conversation '.repeat(10) }, { role: 'assistant', content: 'old answer' }, { role: 'user', content: 'latest' }] };
  await manager.submit('ollama', input).promise; assert.equal(actual.messages[0].content, 'safety'); assert.equal(actual.messages.at(-1).content, 'latest'); assert.ok(actual.messages.length < input.messages.length);
  assert.doesNotMatch(JSON.stringify(actual.messages), /old conversation|old answer/);
  assert.throws(() => manager.submit('ollama', { ...request('x'.repeat(300)) }), { code: 'AI_CONTEXT_LIMIT' });
  assert.throws(() => manager.submit('ollama', { ...request(), model: 'unknown' }), { code: 'AI_MODEL_LIMITS_REQUIRED' }); await manager.close();
});
test('queue capacity, pause and bounded shutdown fail safely', async () => {
  let release; const { manager } = fixture(async () => { await new Promise(r => { release = r; }); return response(); }, { maxActive: 1, maxPerModel: 1, maxQueued: 1, maxPerCategory: 1 });
  const a = manager.submit('ollama', request()); const aResult = assert.rejects(a.promise, { code: 'AI_CANCELLED' }); await waitFor(() => typeof release === 'function', 'first request did not dispatch');
  const b = manager.submit('ollama', request()); const bResult = assert.rejects(b.promise, { code: 'AI_CANCELLED' });
  assert.throws(() => manager.submit('ollama', request()), { code: 'AI_QUEUE_FULL' }); manager.pause(); assert.throws(() => manager.submit('ollama', request()), { code: 'AI_ADMISSION_PAUSED' });
  await assert.rejects(manager.close({ timeoutMs: 20 }), { code: 'AI_SHUTDOWN_TIMEOUT' }); await Promise.all([aResult, bResult]); release(); await tick();
});
test('priority aging admits an older background request before new interactive traffic', async () => {
  const order = [], gates = []; const { manager } = fixture(async (_, request) => { order.push(request.messages.at(-1).content); await new Promise(resolve => gates.push(resolve)); return response(); }, { maxActive: 1, maxPerModel: 1, agingMs: 1 });
  const a = manager.submit('ollama', request('first')); await waitFor(() => gates.length === 1, 'first request did not dispatch'); const b = manager.submit('ollama', request('background'), { category: 'background' });
  await delay(85); const c = manager.submit('ollama', request('interactive')); gates.shift()(); await a.promise; await waitFor(() => gates.length === 1, 'background request did not dispatch'); assert.deepEqual(order, ['first', 'background']); gates.shift()(); await b.promise; await waitFor(() => gates.length === 1, 'interactive request did not dispatch'); gates.shift()(); await c.promise; await manager.close();
});


test('profile analysis always outranks aged interactive chat in the shared AI queue', async () => {
  const order = [], gates = [];
  const { manager } = fixture(async (_, input) => {
    order.push(input.messages.at(-1).content);
    await new Promise(resolve => gates.push(resolve));
    return response();
  }, { maxActive: 1, maxPerModel: 1, agingMs: 1, queueTimeoutMs: 5000 });
  const first = manager.submit('ollama', request('first'));
  await waitFor(() => gates.length === 1, 'first request did not dispatch');
  const chat = manager.submit('ollama', request('player-chat'), { category: 'interactive_chat' });
  await delay(100);
  const profile = manager.submit('ollama', request('profile-analysis'), { category: 'profile_analysis' });
  gates.shift()();
  await first.promise;
  await waitFor(() => gates.length === 1, 'profile analysis did not dispatch');
  assert.deepEqual(order, ['first', 'profile-analysis']);
  gates.shift()();
  await profile.promise;
  await waitFor(() => gates.length === 1, 'interactive chat did not dispatch');
  assert.deepEqual(order, ['first', 'profile-analysis', 'player-chat']);
  gates.shift()();
  await chat.promise;
  await manager.close();
});

test('profile analysis has reserved queue admission when interactive traffic fills the normal queue', async () => {
  const order = [], gates = [];
  const { manager } = fixture(async (_, input) => {
    order.push(input.messages.at(-1).content);
    await new Promise(resolve => gates.push(resolve));
    return response();
  }, { maxActive: 1, maxPerModel: 1, maxQueued: 2, maxPerCategory: 4, queueTimeoutMs: 5000 });

  const active = manager.submit('ollama', request('active'));
  await waitFor(() => gates.length === 1, 'active request did not dispatch');
  const firstChat = manager.submit('ollama', request('chat-one'), { category: 'interactive_chat' });
  const secondChat = manager.submit('ollama', request('chat-two'), { category: 'interactive_chat' });
  assert.equal(manager.status().queued.length, 2);
  assert.throws(() => manager.submit('ollama', request('chat-three'), { category: 'interactive_chat' }), { code: 'AI_QUEUE_FULL' });

  const profile = manager.submit('ollama', request('profile'), { category: 'profile_analysis' });
  assert.equal(manager.status().queued.length, 3, 'one extra bounded slot is reserved for profile analysis');

  gates.shift()();
  await active.promise;
  await waitFor(() => gates.length === 1, 'reserved profile job did not dispatch');
  assert.deepEqual(order, ['active', 'profile']);
  gates.shift()();
  await profile.promise;
  await waitFor(() => gates.length === 1, 'first chat job did not dispatch');
  gates.shift()();
  await firstChat.promise;
  await waitFor(() => gates.length === 1, 'second chat job did not dispatch');
  gates.shift()();
  await secondChat.promise;
  await manager.close();
});

test('application-style generate path durably reserves, settles and hydrates token usage across restart', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-ai-accounting-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let ledger = createUsageLedger({ directory });
  const tokenManager = createTokenManager({ ledger, budgetMode: 'strict', budgets: { global: { total: 5000 } } });
  await tokenManager.initialize();
  const manager = createRequestManager({
    invoke: async () => ({ text: 'ok', usage: { promptTokens: 8, completionTokens: 2 } }),
    tokenManager,
    modelLimits: { 'model-a': { context: 4096, maxInput: 4000, maxOutput: 100 } }
  });
  const result = await manager.generate('ollama', request(), { category: 'interactive_chat' });
  assert.equal(result.text, 'ok');
  const [row] = await ledger.recent();
  assert.equal(row.state, 'succeeded');
  assert.equal(row.inputTokens, 8);
  assert.equal(row.outputTokens, 2);
  assert.equal(tokenManager.status().persistent, true);
  assert.equal(tokenManager.status().aggregates.global.total, 10);
  await manager.close();
  await ledger.close();

  ledger = createUsageLedger({ directory });
  const restored = createTokenManager({ ledger, budgetMode: 'strict', budgets: { global: { total: 5000 } } });
  await restored.initialize();
  assert.equal(restored.status().aggregates.global.total, 10);
  assert.equal(restored.status().aggregates.global.actualInput, 8);
  assert.equal(restored.status().aggregates.global.actualOutput, 2);
  await ledger.close();
});

test('429 responses retry only with explicit Retry-After and retain one request reservation', async () => {
  let calls = 0;
  const { manager, tokenManager } = fixture(async () => {
    calls++;
    if (calls === 1) { const error = new Error('rate limited'); error.status = 429; error.retryAfterMs = 5; throw error; }
    return response();
  });
  const result = await manager.generate('ollama', request(), { category: 'agent_decision' });
  assert.equal(result.text, 'ok');
  assert.equal(calls, 2);
  assert.equal(manager.status().stats.retried, 1);
  assert.equal(manager.status().stats.rate_limited, 1);
  assert.equal(tokenManager.status().pendingReservations, 0);
  await manager.close();
});


test('undispatched cancellation is not charged after ledger restart', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-ai-cancel-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  let ledger = createUsageLedger({ directory });
  const tokenManager = createTokenManager({ ledger, budgetMode: 'strict', budgets: { global: { total: 5000 } } });
  await tokenManager.initialize();
  let release;
  const manager = createRequestManager({
    invoke: async () => { await new Promise(resolve => { release = resolve; }); return response(); },
    tokenManager,
    modelLimits: { 'model-a': { context: 4096, maxInput: 4000, maxOutput: 100 } },
    maxActive: 1,
    maxPerModel: 1
  });
  const first = manager.generate('ollama', request('active'), { category: 'interactive_chat' });
  await waitFor(() => typeof release === 'function', 'first request did not dispatch');
  const second = manager.submit('ollama', request('queued'), { category: 'background' });
  const cancelled = assert.rejects(second.promise, { code: 'AI_CANCELLED' });
  assert.equal(manager.cancel(second.requestId), true);
  await cancelled;
  release();
  await first;
  await waitFor(() => tokenManager.status().pendingReservations === 0, 'cancelled reservation did not settle');
  assert.equal(tokenManager.status().pendingReservations, 0);
  assert.equal(tokenManager.status().aggregates.global.pendingRequests, 0);
  await manager.close();
  const rows = await ledger.recent();
  const cancelledRow = rows.find(row => row.requestId === second.requestId);
  assert.equal(cancelledRow.state, 'cancelled');
  assert.equal(cancelledRow.inputTokens, 0);
  assert.equal(cancelledRow.outputTokens, 0);
  await ledger.close();

  ledger = createUsageLedger({ directory });
  const restored = createTokenManager({ ledger, budgetMode: 'strict', budgets: { global: { total: 5000 } } });
  await restored.initialize();
  const aggregate = restored.status().aggregates.global;
  assert.equal(aggregate.total, 10);
  assert.equal(aggregate.pendingRequests, 0);
  assert.equal(aggregate.completedRequests, 1);
  assert.equal(aggregate.unknownRequests, 0);
  await ledger.close();
});


test('a single request larger than the configured TPM window is rejected before reservation', () => {
  const { manager, tokenManager } = fixture(async () => response(), { rateLimits: { global: { tokensPerMinute: 20 } } });
  assert.throws(() => manager.submit('ollama', request()), { code: 'AI_RATE_LIMIT_REQUEST_TOO_LARGE' });
  assert.equal(tokenManager.status().pendingReservations, 0);
});

test('provider circuit breaker opens after repeated transient failures', async () => {
  const { manager } = fixture(async () => { const error = new Error('temporary provider failure'); error.status = 503; throw error; },
    { circuitBreakerThreshold: 2, circuitBreakerCooldownMs: 1000, queueTimeoutMs: 20, overallTimeoutMs: 100 });
  await assert.rejects(manager.generate('ollama', request('one')), { message: 'temporary provider failure' });
  await assert.rejects(manager.generate('ollama', request('two')), { message: 'temporary provider failure' });
  const breaker = manager.status().providers.ollama;
  assert.ok(breaker.openUntil > Date.now());
  await assert.rejects(manager.generate('ollama', request('three')), { code: 'AI_QUEUE_TIMEOUT' });
  await manager.close();
});


test('provider-reported token usage releases conservative local TPM reservation for the next chat', async () => {
  let calls = 0;
  const { manager } = fixture(async () => { calls++; return response(); }, {
    rateLimits: { global: { tokensPerMinute: 100 } },
    queueTimeoutMs: 100,
    overallTimeoutMs: 500
  });
  await manager.generate('ollama', request('first'));
  await manager.generate('ollama', request('second'));
  assert.equal(calls, 2, 'the second request should use the first request actual usage, not its maximum reservation');
  await manager.close();
});

test('request manager settles the durable TPM admission with provider-reported usage', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-ai-rate-settlement-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const ledger = createUsageLedger({ directory });
  const tokenManager = createTokenManager({ ledger, budgetMode: 'warn' });
  await tokenManager.initialize();
  let calls = 0;
  const manager = createRequestManager({
    invoke: async () => { calls++; return response(); },
    tokenManager,
    modelLimits: { 'model-a': { context: 4096, maxInput: 4000, maxOutput: 100 } },
    rateLimits: { global: { requestsPerMinute: null, tokensPerMinute: 100 } },
    queueTimeoutMs: 100,
    overallTimeoutMs: 500
  });
  await manager.generate('ollama', request('first'));
  await manager.generate('ollama', request('second'));
  assert.equal(calls, 2, 'the durable SQLite TPM event must be reconciled before the second admission');
  await manager.close();
  await ledger.close();
});

test('cached prompt tokens are excluded from the rolling TPM event but retained in usage accounting', async () => {
  let calls = 0;
  const { manager, tokenManager } = fixture(async () => {
    calls++;
    return { text: 'ok', usage: { promptTokens: 80, completionTokens: 10, cachedPromptTokens: 70 } };
  }, {
    rateLimits: { global: { tokensPerMinute: 100 } },
    queueTimeoutMs: 100,
    overallTimeoutMs: 500
  });
  await manager.generate('ollama', request('first'));
  await manager.generate('ollama', request('second'));
  assert.equal(calls, 2, 'cached prompt tokens must not consume the local Groq TPM window');
  assert.equal(tokenManager.status().aggregates.global.total, 180,
    'daily accounting still records the full provider-reported prompt and completion tokens');
  await manager.close();
});

test('queue timeout preserves the exact local rate-limit blocker in request history', async () => {
  const { manager } = fixture(async () => response(), {
    rateLimits: { global: { requestsPerMinute: 1 } },
    queueTimeoutMs: 25,
    overallTimeoutMs: 150
  });
  await manager.generate('ollama', request('first'));
  const queued = manager.submit('ollama', request('second'));
  await assert.rejects(queued.promise, { code: 'AI_QUEUE_TIMEOUT' });
  const row = manager.status().recent.find(item => item.requestId === queued.requestId);
  assert.equal(row.blockedBy, 'local_rate_limit');
  assert.ok(row.queueWaitMs >= 20);
  assert.ok(row.retryInMs > 0);
  assert.equal(manager.status().capacity.queueTimeoutMs, 25);
  await manager.close();
});

test('request lifecycle emits privacy-safe diagnostics without prompt or response content', async () => {
  const events = [];
  const diagnostics = Object.fromEntries(['info', 'warn', 'error'].map(level => [level, (event, context) => events.push({ level, event, context })]));
  const { manager } = fixture(async () => ({ text: 'PRIVATE RESPONSE', usage: { promptTokens: 8, completionTokens: 2 } }), { diagnostics });
  await manager.generate('ollama', request('PRIVATE PROMPT'), { category: 'interactive_chat' });
  const names = events.map(row => row.event);
  assert.ok(names.includes('AI_REQUEST_QUEUED'));
  assert.ok(names.includes('AI_REQUEST_DISPATCHED'));
  assert.ok(names.includes('AI_REQUEST_PROVIDER_SETTLED'));
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE PROMPT|PRIVATE RESPONSE/);
  const settled = events.find(row => row.event === 'AI_REQUEST_PROVIDER_SETTLED');
  assert.equal(settled.context.provider, 'ollama');
  assert.equal(settled.context.category, 'interactive_chat');
  assert.equal(settled.context.inputTokens, 8);
  assert.equal(settled.context.outputTokens, 2);
  await manager.close();
});


test('accounting degradation pauses queued dispatch and rejects new admissions', async () => {
  const underlying = createTokenManager();
  let accountingState = 'ready', providerCalls = 0;
  const tokenManager = {
    estimateInput: underlying.estimateInput,
    reserve: value => underlying.reserve(value),
    reconcile: (...args) => underlying.reconcile(...args),
    status: () => ({ ...underlying.status(), state: accountingState, ledger: accountingState === 'ready' ? 'unavailable' : 'degraded' })
  };
  const manager = createRequestManager({
    invoke: async () => { providerCalls++; return response(); },
    tokenManager,
    modelLimits: { 'model-a': { context: 4096, maxInput: 4000, maxOutput: 100 } }
  });
  const queued = manager.submit('ollama', request(), { category: 'background' });
  accountingState = 'degraded';
  await waitFor(() => manager.status().paused, 'accounting degradation did not pause dispatch');
  assert.equal(providerCalls, 0);
  assert.equal(manager.status().paused, true);
  assert.throws(() => manager.submit('ollama', request()), { code: 'AI_LEDGER_UNAVAILABLE' });
  const cancelled = assert.rejects(queued.promise, { code: 'AI_CANCELLED' });
  await manager.close();
  await cancelled;
  assert.equal(providerCalls, 0);
});


test('rate-window event capacity does not discard live events or undercount requests', async () => {
  let calls = 0;
  const { manager } = fixture(async () => { calls++; return response(); }, {
    maxRateEvents: 2, maxActive: 1, maxPerModel: 1, queueTimeoutMs: 20, overallTimeoutMs: 100
  });
  await manager.generate('ollama', request('one'));
  await manager.generate('ollama', request('two'));
  await assert.rejects(manager.generate('ollama', request('three')), { code: 'AI_QUEUE_TIMEOUT' });
  assert.equal(calls, 2);
  assert.equal(manager.status().stats.timed_out, 1);
  await manager.close();
});


test('dispatched cancellation keeps cancelled state while recording late provider-reported usage', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-ai-late-success-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const ledger = createUsageLedger({ directory });
  const tokenManager = createTokenManager({ ledger, budgetMode: 'warn' });
  await tokenManager.initialize();
  let release;
  const events = [];
  const diagnostics = Object.fromEntries(['info', 'warn', 'error'].map(level => [level, (event, context) => events.push({ level, event, context })]));
  const manager = createRequestManager({
    invoke: async () => { await new Promise(resolve => { release = resolve; }); return response(); },
    tokenManager,
    diagnostics,
    modelLimits: { 'model-a': { context: 4096, maxInput: 4000, maxOutput: 100 } },
    maxActive: 1,
    maxPerModel: 1
  });
  const requestInfo = manager.submit('ollama', request(), { category: 'interactive_chat' });
  const dispatchDeadline = Date.now() + 2000;
  while (!release && Date.now() < dispatchDeadline) await delay(5);
  assert.equal(typeof release, 'function');
  const cancelled = assert.rejects(requestInfo.promise, { code: 'AI_CANCELLED' });
  assert.equal(manager.cancel(requestInfo.requestId), true);
  await cancelled;
  release();
  const deadline = Date.now() + 2000;
  while (manager.status().active.length && Date.now() < deadline) await delay(5);
  assert.equal(manager.status().active.length, 0);
  const [row] = await ledger.recent();
  assert.equal(row.state, 'cancelled');
  assert.equal(row.inputTokens, 8);
  assert.equal(row.outputTokens, 2);
  assert.equal(row.usageSource, 'provider_reported');
  const settledEvent = events.find(item => item.event === 'AI_REQUEST_PROVIDER_SETTLED');
  assert.equal(settledEvent.context.state, 'cancelled');
  assert.equal(settledEvent.context.usageSource, 'provider_reported');
  const [summary] = await ledger.summary(0);
  assert.equal(summary.actualInput, 8);
  assert.equal(summary.actualOutput, 2);
  assert.equal(summary.unknownRequests, 0);
  await manager.close();
  await ledger.close();
});

test('dispatched cancellation with unknown provider usage remains counted as uncertain', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-ai-late-unknown-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const ledger = createUsageLedger({ directory });
  const tokenManager = createTokenManager({ ledger, budgetMode: 'warn' });
  await tokenManager.initialize();
  let invoked = false;
  const manager = createRequestManager({
    invoke: async (_provider, input) => new Promise((_, reject) => {
      invoked = true;
      input.signal.addEventListener('abort', () => reject(Object.assign(new Error('provider aborted'), { code: 'AI_CANCELLED' })), { once: true });
    }),
    tokenManager,
    modelLimits: { 'model-a': { context: 4096, maxInput: 4000, maxOutput: 100 } },
    maxActive: 1,
    maxPerModel: 1
  });
  const requestInfo = manager.submit('ollama', request(), { category: 'interactive_chat' });
  const dispatchDeadline = Date.now() + 2000;
  while (!invoked && Date.now() < dispatchDeadline) await delay(5);
  assert.equal(invoked, true);
  const cancelled = assert.rejects(requestInfo.promise, { code: 'AI_CANCELLED' });
  assert.equal(manager.cancel(requestInfo.requestId), true);
  await cancelled;
  const deadline = Date.now() + 2000;
  while (manager.status().active.length && Date.now() < deadline) await delay(5);
  assert.equal(manager.status().active.length, 0);
  const [row] = await ledger.recent();
  assert.equal(row.state, 'cancelled');
  assert.equal(row.inputTokens, null);
  assert.equal(row.outputTokens, null);
  assert.equal(row.usageSource, 'unknown');
  const [summary] = await ledger.summary(0);
  assert.equal(summary.unknownRequests, 1);
  await manager.close();
  await ledger.close();
});
