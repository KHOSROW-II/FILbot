'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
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
test('bounded global and per-model concurrency with prompt-free status', async () => {
  const releases = []; let running = 0, max = 0;
  const { manager } = fixture(async () => { running++; max = Math.max(max, running); await new Promise(r => releases.push(r)); running--; return response(); }, { maxActive: 2, maxPerModel: 1, maxQueued: 3, maxPerCategory: 3 });
  const first = manager.submit('ollama', request('private text')); await tick();
  const second = manager.submit('ollama', request()); const third = manager.submit('ollama', request());
  assert.equal(manager.status().active.length, 1); assert.equal(manager.status().queued.length, 2); assert.doesNotMatch(JSON.stringify(manager.status()), /private text/);
  releases.shift()(); await first.promise; await tick(); assert.equal(max, 1);
  releases.shift()(); await second.promise; await tick(); releases.shift()(); await third.promise;
  assert.equal(manager.status().stats.succeeded, 3); await manager.close();
});
test('queued cancellation prevents provider calls and releases its reservation', async () => {
  let release, calls = 0; const { manager, tokenManager } = fixture(async () => { calls++; await new Promise(r => { release = r; }); return response(); }, { maxActive: 1, maxPerModel: 1 });
  const a = manager.submit('ollama', request()); await tick(); const b = manager.submit('ollama', request());
  const cancelled = assert.rejects(b.promise, { code: 'AI_CANCELLED' }); assert.equal(manager.cancel(b.requestId), true); await cancelled;
  assert.equal(tokenManager.status().pendingReservations, 1); assert.equal(calls, 1); release(); await a.promise; await manager.close();
});
test('provider ignoring abort retains active slot and reservation until its real result', async () => {
  let release, calls = 0; const { manager, tokenManager } = fixture(async () => { calls++; await new Promise(r => { release = r; }); return response(); }, { maxActive: 1, maxPerModel: 1, executionTimeoutMs: 20 });
  const a = manager.submit('ollama', request()); await assert.rejects(a.promise, { code: 'AI_REQUEST_TIMEOUT' });
  assert.equal(manager.status().active.length, 1); assert.equal(tokenManager.status().pendingReservations, 1);
  const b = manager.submit('ollama', request()); await delay(5); assert.equal(calls, 1);
  release(); await tick(); await tick(); assert.equal(calls, 2); release(); await b.promise; assert.equal(tokenManager.status().pendingReservations, 0); await manager.close();
});
test('context reduction preserves system and latest user; missing or impossible limits reject', async () => {
  let actual; const { manager } = fixture(async (_, request) => { actual = request; return response(); }, { modelLimits: { 'model-a': { context: 200, maxInput: 180, maxOutput: 30 } } });
  const input = { model: 'model-a', maxOutputTokens: 30, messages: [{ role: 'system', content: 'safety' }, { role: 'user', content: 'old conversation '.repeat(10) }, { role: 'assistant', content: 'old answer' }, { role: 'user', content: 'latest' }] };
  await manager.submit('ollama', input).promise; assert.equal(actual.messages[0].content, 'safety'); assert.equal(actual.messages.at(-1).content, 'latest'); assert.ok(actual.messages.length < input.messages.length);
  assert.throws(() => manager.submit('ollama', { ...request('x'.repeat(300)) }), { code: 'AI_CONTEXT_LIMIT' });
  assert.throws(() => manager.submit('ollama', { ...request(), model: 'unknown' }), { code: 'AI_MODEL_LIMITS_REQUIRED' }); await manager.close();
});
test('queue capacity, pause and bounded shutdown fail safely', async () => {
  let release; const { manager } = fixture(async () => { await new Promise(r => { release = r; }); return response(); }, { maxActive: 1, maxPerModel: 1, maxQueued: 1, maxPerCategory: 1 });
  const a = manager.submit('ollama', request()); const aResult = assert.rejects(a.promise, { code: 'AI_CANCELLED' }); await tick();
  const b = manager.submit('ollama', request()); const bResult = assert.rejects(b.promise, { code: 'AI_CANCELLED' });
  assert.throws(() => manager.submit('ollama', request()), { code: 'AI_QUEUE_FULL' }); manager.pause(); assert.throws(() => manager.submit('ollama', request()), { code: 'AI_ADMISSION_PAUSED' });
  await assert.rejects(manager.close({ timeoutMs: 20 }), { code: 'AI_SHUTDOWN_TIMEOUT' }); await Promise.all([aResult, bResult]); release(); await tick();
});
test('priority aging admits an older background request before new interactive traffic', async () => {
  const order = [], gates = []; const { manager } = fixture(async (_, request) => { order.push(request.messages.at(-1).content); await new Promise(resolve => gates.push(resolve)); return response(); }, { maxActive: 1, maxPerModel: 1, agingMs: 1 });
  const a = manager.submit('ollama', request('first')); await tick(); const b = manager.submit('ollama', request('background'), { category: 'background' });
  await delay(85); const c = manager.submit('ollama', request('interactive')); gates.shift()(); await a.promise; await tick(); assert.deepEqual(order, ['first', 'background']); gates.shift()(); await b.promise; await tick(); gates.shift()(); await c.promise; await manager.close();
});

test('can schedule bounded requests without inventing an unknown model context window', async () => {
  const tokenManager = createTokenManager({ budgetMode: 'off' });
  const manager = createRequestManager({ invoke: async () => response(), tokenManager });
  const task = manager.submit('ollama', request());
  const result = await task.promise;
  assert.equal(result.text, 'ok');
  assert.equal(manager.status().stats.succeeded, 1);
  assert.equal(tokenManager.status().pendingReservations, 0);
  await manager.close();
});
