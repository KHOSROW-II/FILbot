'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTokenManager, estimateInput, normalizeUsage } = require('../src/ai/token-manager');
const id = n => n.toString(16).padStart(32, '0');
const reservation = (n, extra = {}) => ({ requestId: id(n), provider: 'ollama', model: 'model-a', category: 'interactive_chat', inputTokens: 100, outputTokens: 50, ...extra });
test('normalizes provider counts without mistaking invalid or partial usage for totals', () => {
  assert.deepEqual(normalizeUsage({ promptTokens: 12, completionTokens: 9 }), { inputTokens: 12, outputTokens: 9, totalTokens: 21, usageSource: 'provider_reported' });
  assert.deepEqual(normalizeUsage({ promptTokens: 7, completionTokens: -1 }), { inputTokens: 7, outputTokens: null, totalTokens: null, usageSource: 'provider_reported' });
  assert.deepEqual(normalizeUsage({ promptTokens: NaN, completionTokens: 1.5 }), { inputTokens: null, outputTokens: null, totalTokens: null, usageSource: 'unknown' });
  assert.equal(normalizeUsage({ promptTokens: Number.MAX_SAFE_INTEGER, completionTokens: 1 }).totalTokens, null);
});
test('estimates bounded messages, overhead, tool definitions and supports an injected tokenizer', () => {
  const request = { provider: 'ollama', model: 'model-a', messages: [{ role: 'system', content: 'system' }, { role: 'user', content: 'سلام' }] };
  const basic = estimateInput(request); assert.equal(basic.usageSource, 'estimated');
  const large = estimateInput({ provider: 'ollama', model: 'model-a', messages: [{ role: 'system', content: 's'.repeat(3000) }] });
  assert.ok(large.inputTokens < 1500, 'UTF-8 bytes must not be treated as one token each');
  assert.ok(estimateInput({ ...request, tools: [{ name: 'test' }] }).inputTokens > basic.inputTokens);
  assert.deepEqual(estimateInput({ ...request, tokenizer: () => 42 }), { inputTokens: 42, usageSource: 'tokenizer_exact' });
  assert.throws(() => estimateInput({ ...request, tokenizer: () => -1 }), { code: 'AI_INVALID_REQUEST' });
  assert.throws(() => estimateInput({ ...request, messages: [{ role: 'user', content: 'a'.repeat(262145) }] }), { code: 'AI_INVALID_REQUEST' });
});
test('reservations retain uncertainty on dispatch and reconcile reported actual counts', () => {
  const m = createTokenManager(); m.reserve(reservation(1)); m.reserve(reservation(2));
  let report = m.status().aggregates.global; assert.equal(report.total, 300);
  const result = m.reconcile(id(1), { usage: { promptTokens: 60, completionTokens: 20 } });
  assert.equal(result.chargedInput, 60); assert.equal(result.chargedOutput, 20); assert.equal(result.totalTokens, 80);
  const unknown = m.reconcile(id(2), { usage: { promptTokens: 90 }, dispatched: true }); assert.equal(unknown.outputTokens, null); assert.equal(unknown.chargedOutput, 50);
  report = m.status().aggregates.global; assert.equal(report.total, 220); assert.equal(report.actualInput, 150); assert.equal(report.actualOutput, 20); assert.equal(report.unknownRequests, 1);
  assert.throws(() => m.reserve(reservation(1)), { code: 'AI_DUPLICATE_REQUEST' });
});
test('undispatched cancellation releases reservations and strict mode fails closed without a ledger', () => {
  const m = createTokenManager(); m.reserve(reservation(1)); m.reconcile(id(1), { dispatched: false });
  assert.equal(m.status().aggregates.global.total, 0); assert.equal(m.status().pendingReservations, 0);
  const strict = createTokenManager({ budgetMode: 'strict', budgets: { global: { total: 200 } } });
  assert.throws(() => strict.reserve(reservation(2)), { code: 'AI_LEDGER_UNAVAILABLE' }); assert.equal(strict.status().pendingReservations, 0);
});
test('warning scopes, UTC accounting windows and reservations are independent', () => {
  let timestamp = Date.UTC(2026, 11, 7, 23, 59); const m = createTokenManager({ now: () => timestamp, budgets: { global: { total: 200 }, models: { 'model-a': { input: 100 } }, categories: { interactive_chat: { output: 40 } } } });
  const first = m.reserve(reservation(1)); assert.equal(first.warnings.length, 2); assert.equal(first.day, '2026-12-07');
  timestamp = Date.UTC(2026, 11, 8); assert.equal(m.status().aggregates.global, undefined);
  m.reconcile(id(1), { usage: { promptTokens: 10, completionTokens: 5 } });
  assert.equal(m.status().aggregates.global, undefined); m.reserve(reservation(2)); assert.equal(m.status().aggregates.global.total, 150);
});
test('capacity and invalid inputs reject without mutating accounting', () => {
  const m = createTokenManager();
  assert.throws(() => m.reserve(reservation(1, { inputTokens: -1 })), { code: 'AI_INVALID_REQUEST' });
  for (let i = 1; i <= 64; i++) m.reserve(reservation(i));
  assert.throws(() => m.reserve(reservation(65)), { code: 'AI_ACCOUNTING_FULL' }); assert.equal(m.status().pendingReservations, 64);
  assert.throws(() => m.reconcile(id(99)), { code: 'AI_RESERVATION_MISSING' });
});


test('accounting stays bounded without stopping after 1024 completed process requests', () => {
  const m = createTokenManager();
  for (let n = 1; n <= 1500; n++) {
    m.reserve(reservation(n));
    m.reconcile(id(n), { usage: { promptTokens: 1, completionTokens: 1 } });
  }
  assert.equal(m.status().pendingReservations, 0);
  assert.equal(m.status().aggregates.global.total, 3000);
});

test('off budget mode records usage without emitting budget warnings', () => {
  const m = createTokenManager({ budgetMode: 'off', budgets: { global: { total: 10 } } });
  const result = m.reserve(reservation(999, { inputTokens: 100, outputTokens: 100 }));
  assert.deepEqual(result.warnings, []);
  assert.equal(m.status().aggregates.global.total, 200);
});


test('strict mode refuses to run without an explicit numeric token cap', () => {
  assert.throws(() => createTokenManager({ budgetMode: 'strict' }), /explicit numeric budget cap/);
  assert.throws(() => createTokenManager({ budgetMode: 'strict', budgets: { global: { total: null } } }), /explicit numeric budget cap/);
  assert.doesNotThrow(() => createTokenManager({ budgetMode: 'strict', budgets: { categories: { interactive_chat: { total: 0 } } } }));
});


test('daily token aggregates remain bounded across long-running UTC day rollovers', () => {
  let timestamp = Date.UTC(2026, 0, 1);
  const m = createTokenManager({ now: () => timestamp });
  for (let n = 1; n <= 180; n++) {
    const idValue = id(n);
    const reserved = m.reserve(reservation(n));
    assert.equal(reserved.day, new Date(timestamp).toISOString().slice(0, 10));
    m.reconcile(idValue, { usage: { promptTokens: 1, completionTokens: 1 } });
    if (n < 180) timestamp += 86400000;
  }
  assert.equal(m.status().aggregates.global.total, 2);
  assert.equal(m.status().pendingReservations, 0);
  timestamp += 86400000;
  assert.equal(m.status().day, new Date(timestamp).toISOString().slice(0, 10));
  assert.equal(m.status().aggregates.global, undefined);
  assert.equal(m.status().aggregateBucketCount, 0);
});

test('late settlement from a previous UTC day cannot recreate obsolete aggregate buckets', () => {
  let timestamp = Date.UTC(2026, 0, 1, 23, 59);
  const m = createTokenManager({ now: () => timestamp });
  m.reserve(reservation(1));
  timestamp += 120000;
  m.reserve(reservation(2));
  assert.equal(m.status().aggregates.global.total, 150);
  assert.equal(m.status().aggregateBucketCount, 4);
  m.reconcile(id(1), { usage: { promptTokens: 90, completionTokens: 10 } });
  assert.equal(m.status().aggregates.global.total, 150);
  assert.equal(m.status().pendingReservations, 1);
  assert.equal(m.status().aggregateBucketCount, 4);
});


test('accounting fails closed if the system clock moves backward to an earlier UTC day', () => {
  let timestamp = Date.UTC(2026, 0, 2, 0, 5);
  const m = createTokenManager({ now: () => timestamp });
  m.reserve(reservation(1));
  m.reconcile(id(1), { usage: { promptTokens: 10, completionTokens: 5 } });
  timestamp = Date.UTC(2026, 0, 1, 23, 55);
  assert.throws(() => m.reserve(reservation(2)), { code: 'AI_CLOCK_INVALID' });
  assert.equal(m.status().state, 'degraded');
  assert.equal(m.status().fault, 'AI_CLOCK_INVALID');
});


test('reservation timestamp and UTC budget bucket use the same clock reading at midnight', async () => {
  let readings = [Date.UTC(2026, 0, 1), Date.UTC(2026, 0, 1)];
  let reserveTimestamp = null, ledgerState = 'new';
  const ledger = {
    status: () => ({ state: ledgerState }),
    async initialize() { ledgerState = 'ready'; },
    async summary() { return []; },
    async reserve(input) { reserveTimestamp = input.timestamp; },
    async settle() {}
  };
  const m = createTokenManager({ ledger, now: () => readings.length ? readings.shift() : Date.UTC(2026, 0, 1) });
  await m.initialize();
  readings = [Date.UTC(2026, 0, 1, 23, 59, 59), Date.UTC(2026, 0, 2, 0, 0, 1)];
  const result = m.reserve(reservation(7001));
  await result.durable;
  assert.equal(result.day, '2026-01-01');
  assert.equal(new Date(reserveTimestamp).toISOString().slice(0, 10), result.day);
});

test('strict provider budgets enforce daily request counts independently and reset at UTC midnight', async () => {
  let timestamp = Date.UTC(2026, 0, 1, 23, 59);
  let ledgerState = 'new';
  const ledger = {
    status: () => ({ state: ledgerState }),
    initialize: async () => { ledgerState = 'ready'; return { state: 'ready' }; },
    summary: async () => [],
    reserve: async () => ({ persisted: true }),
    settle: async () => ({ persisted: true })
  };
  const manager = createTokenManager({
    budgetMode: 'strict',
    budgets: { providers: { 'api-one': { requests: 1 } } },
    ledger,
    now: () => timestamp
  });
  await manager.initialize();
  const first = manager.reserve(reservation(1001, { provider: 'api-one' }));
  await first.durable;
  const settled = manager.reconcile(id(1001), { usage: { promptTokens: 10, completionTokens: 5 }, dispatched: true });
  await settled.durable;
  assert.throws(() => manager.reserve(reservation(1002, { provider: 'api-one' })), { code: 'AI_BUDGET_EXCEEDED' });
  assert.doesNotThrow(() => manager.reserve(reservation(1003, { provider: 'api-two' })));
  timestamp = Date.UTC(2026, 0, 2, 0, 1);
  assert.doesNotThrow(() => manager.reserve(reservation(1004, { provider: 'api-one' })));
});
