'use strict';

const CATEGORIES = new Set(['profile_analysis', 'interactive_chat', 'agent_decision', 'background', 'maintenance']);
const PROVIDER = /^[a-z0-9][a-z0-9._-]{1,63}$/u;
const MODEL = /^[^\x00-\x20\x7f]{1,128}$/u;
const REQUEST_ID = /^[a-f0-9]{32}$/u;
const MAX_PROMPT_BYTES = 256 * 1024;
const MAX_RESERVATIONS = 64;
const MAX_USED_IDS = 4096;
const MAX_BUCKETS = 512;
const DEFAULT_LIMITS = Object.freeze({ input: null, output: null, total: null, requests: null });
function fail(code, message) { const error = new Error(message); error.code = code; return error; }
function count(value) { return Number.isSafeInteger(value) && value >= 0 ? value : null; }
function normalizeUsage(usage) {
  const inputTokens = count(usage && usage.promptTokens);
  const outputTokens = count(usage && usage.completionTokens);
  const total = inputTokens !== null && outputTokens !== null && Number.isSafeInteger(inputTokens + outputTokens) ? inputTokens + outputTokens : null;
  return { inputTokens, outputTokens, totalTokens: total, usageSource: inputTokens !== null || outputTokens !== null ? 'provider_reported' : 'unknown' };
}
function estimateInput({ provider, model, messages, tools, tokenizer } = {}) {
  if (!PROVIDER.test(provider || '') || typeof model !== 'string' || !MODEL.test(model) || !Array.isArray(messages) || messages.length < 1 || messages.length > 128) throw fail('AI_INVALID_REQUEST', 'Invalid token estimation request.');
  let bytes = 0;
  let estimatedTokens = 0;
  const estimateTextTokens = text => {
    let ascii = 0, nonAscii = 0;
    for (const character of text) {
      if (character.codePointAt(0) <= 0x7f) ascii++;
      else nonAscii++;
    }
    // Approximate common GPT tokenization more closely than treating each UTF-8
    // byte as a token. The provider-reported usage replaces this estimate after
    // completion; this is intentionally a reservation estimate, not a tokenizer.
    return Math.ceil(ascii / 2.7) + Math.ceil(nonAscii * 1.35);
  };
  for (const message of messages) {
    if (!message || !['system', 'user', 'assistant', 'tool'].includes(message.role) || typeof message.content !== 'string' || message.content.length > MAX_PROMPT_BYTES) throw fail('AI_INVALID_REQUEST', 'Invalid token estimation message.');
    bytes += Buffer.byteLength(message.content, 'utf8') + Buffer.byteLength(message.role, 'utf8') + 16;
    estimatedTokens += estimateTextTokens(message.content) + estimateTextTokens(message.role) + 6;
    if (message.role === 'assistant' && message.tool_calls !== undefined) {
      if (!Array.isArray(message.tool_calls) || message.tool_calls.length < 1 || message.tool_calls.length > 8) throw fail('AI_INVALID_REQUEST', 'Invalid assistant tool calls.');
      let encoded;
      try { encoded = JSON.stringify(message.tool_calls); } catch (_) { throw fail('AI_INVALID_REQUEST', 'Invalid assistant tool calls.'); }
      bytes += Buffer.byteLength(encoded, 'utf8') + 16;
      estimatedTokens += estimateTextTokens(encoded) + 6;
    }
    if (message.role === 'tool') {
      if (typeof message.tool_call_id !== 'string' || typeof message.name !== 'string') throw fail('AI_INVALID_REQUEST', 'Invalid tool-result metadata.');
      bytes += Buffer.byteLength(message.tool_call_id, 'utf8') + Buffer.byteLength(message.name, 'utf8') + 16;
      estimatedTokens += estimateTextTokens(message.tool_call_id) + estimateTextTokens(message.name) + 6;
    }
    if (bytes > MAX_PROMPT_BYTES) throw fail('AI_INPUT_TOO_LARGE', 'Input exceeds the estimation bound.');
  }
  if (tools !== undefined && tools !== null) {
    if (!Array.isArray(tools) || tools.length > 8) throw fail('AI_INVALID_REQUEST', 'Invalid tools.');
    let serialized;
    try { serialized = JSON.stringify(tools); } catch (_) { throw fail('AI_INVALID_REQUEST', 'Invalid tools.'); }
    bytes += Buffer.byteLength(serialized, 'utf8') + 32;
    estimatedTokens += estimateTextTokens(serialized) + 12;
    if (bytes > MAX_PROMPT_BYTES) throw fail('AI_INPUT_TOO_LARGE', 'Input exceeds the estimation bound.');
  }
  if (tokenizer !== undefined) {
    if (typeof tokenizer !== 'function') throw fail('AI_INVALID_REQUEST', 'Invalid tokenizer.');
    const exact = tokenizer({ provider, model, messages, tools });
    if (count(exact) === null) throw fail('AI_INVALID_REQUEST', 'Tokenizer returned an invalid count.');
    return { inputTokens: exact, usageSource: 'tokenizer_exact' };
  }
  // Deliberately conservative character-class estimate. It is not a provider
  // tokenizer or a guaranteed upper bound for provider-side transformations.
  return { inputTokens: estimatedTokens + 8, usageSource: 'estimated' };
}
function limits(value) {
  if (value === undefined) return { ...DEFAULT_LIMITS };
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !Object.hasOwn(DEFAULT_LIMITS, k))) throw TypeError('Invalid AI usage budget');
  const result = { ...DEFAULT_LIMITS, ...value };
  if (Object.values(result).some(v => v !== null && count(v) === null)) throw TypeError('Invalid AI usage budget');
  return result;
}
function createTokenManager({ budgetMode = 'warn', budgets = {}, now = Date.now, warningThreshold = 0.8, ledger = null } = {}) {
  if (!['off', 'warn', 'strict'].includes(budgetMode) || typeof now !== 'function' || typeof warningThreshold !== 'number' || !Number.isFinite(warningThreshold) || warningThreshold <= 0 || warningThreshold > 1 || !budgets || typeof budgets !== 'object' || Array.isArray(budgets) || Object.keys(budgets).some(k => !['global', 'providers', 'models', 'categories'].includes(k)) ||
      (ledger !== null && (!ledger || typeof ledger.reserve !== 'function' || typeof ledger.settle !== 'function' || typeof ledger.summary !== 'function'))) throw TypeError('Invalid token manager configuration');
  function group(value, validator) {
    if (value === undefined) return {};
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 128 || Object.keys(value).some(k => !validator(k))) throw TypeError('Invalid AI usage budget scope');
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, limits(v)]));
  }
  const configured = { global: limits(budgets.global), providers: group(budgets.providers, x => PROVIDER.test(x)), models: group(budgets.models, x => MODEL.test(x)), categories: group(budgets.categories, x => CATEGORIES.has(x)) };
  const allBudgetScopes = [configured.global, ...Object.values(configured.providers), ...Object.values(configured.models), ...Object.values(configured.categories)];
  const hasConfiguredBudget = allBudgetScopes.some(scope => Object.values(scope).some(value => count(value) !== null));
  if (budgetMode === 'strict' && !hasConfiguredBudget) throw TypeError('Strict AI usage budget mode requires at least one explicit numeric budget cap');
  const reservations = new Map(), aggregates = new Map(), usedIds = new Set();
  let warningCount = 0, state = ledger ? 'uninitialized' : 'ready', fault = null, initPromise = null, activeDay = null;
  function day(value = now()) {
    if (!Number.isSafeInteger(value) || value < 0) throw fail('AI_CLOCK_INVALID', 'Invalid accounting clock');
    const current = new Date(value).toISOString().slice(0, 10);
    if (activeDay !== null && current < activeDay) {
      state = 'degraded';
      fault = fail('AI_CLOCK_INVALID', 'Accounting clock moved backward across a UTC day boundary.');
      throw fault;
    }
    if (activeDay !== current) {
      activeDay = current;
      for (const key of aggregates.keys()) if (!key.startsWith(current + '|')) aggregates.delete(key);
    }
    return current;
  }
  function dayStart(value = day()) { return Date.parse(value + 'T00:00:00.000Z'); }
  function keys(meta, d) { return [`${d}|global`, `${d}|provider|${meta.provider}`, `${d}|model|${meta.model}`, `${d}|category|${meta.category}`]; }
  function rules(meta) { return [configured.global, Object.hasOwn(configured.providers, meta.provider) ? configured.providers[meta.provider] : DEFAULT_LIMITS, Object.hasOwn(configured.models, meta.model) ? configured.models[meta.model] : DEFAULT_LIMITS, Object.hasOwn(configured.categories, meta.category) ? configured.categories[meta.category] : DEFAULT_LIMITS]; }
  function get(key) { return aggregates.get(key) || { input: 0, output: 0, total: 0, actualInput: 0, actualOutput: 0, unknownRequests: 0, completedRequests: 0, pendingRequests: 0 }; }
  function add(meta, requestDay, delta, known = null) {
    // Daily usage budgets only retain the active UTC day. Late settlement of
    // a previous-day request still removes its reservation but does not
    // recreate obsolete aggregate buckets.
    if (activeDay !== null && requestDay !== activeDay) return;
    for (const key of keys(meta, requestDay)) {
      const value = { ...get(key) };
      value.input += delta.input; value.output += delta.output; value.total += delta.input + delta.output;
      if (known) {
        value.actualInput += known.inputTokens || 0;
        value.actualOutput += known.outputTokens || 0;
        value.unknownRequests += Number(known.inputTokens === null || known.outputTokens === null);
        value.completedRequests++;
      }
      aggregates.set(key, value);
    }
  }
  function evaluate(meta, requestDay, input, output) {
    const amounts = { input, output, total: input + output, requests: 1 }, ks = keys(meta, requestDay), rs = rules(meta);
    const warnings = [], exceeded = [];
    ks.forEach((key, i) => {
      for (const field of Object.keys(amounts)) {
        const maximum = rs[i][field];
        if (maximum === null) continue;
        const aggregate = get(key);
        const projected = field === 'requests'
          ? aggregate.completedRequests + aggregate.pendingRequests + amounts.requests
          : aggregate[field] + amounts[field];
        if (projected >= maximum * warningThreshold) warnings.push({ scope: key.split('|')[1], field, exceeded: projected > maximum, projected, maximum });
        if (projected > maximum) exceeded.push({ scope: key.split('|')[1], field, projected, maximum });
      }
    });
    return { warnings, exceeded };
  }
  async function initialize() {
    if (initPromise) return initPromise;
    if (!ledger) { state = 'ready'; return status(); }
    if (state !== 'uninitialized') throw fail('AI_LEDGER_UNAVAILABLE', 'Token manager cannot initialize in its current state.');
    initPromise = (async () => {
      try {
        const ledgerState = ledger.status && ledger.status().state;
        if (ledgerState === 'new') await ledger.initialize();
        else if (ledgerState !== 'ready') throw fail('AI_LEDGER_UNAVAILABLE', 'Usage ledger is not ready.');
        const currentDay = day();
        const rows = await ledger.summary(dayStart(currentDay));
        for (const row of rows) {
          const meta = { provider: row.provider, model: row.model, category: row.category };
          for (const key of keys(meta, currentDay)) {
            const previous = get(key);
            aggregates.set(key, {
              input: previous.input + row.inputTokens,
              output: previous.output + row.outputTokens,
              total: previous.total + row.inputTokens + row.outputTokens,
              actualInput: previous.actualInput + row.actualInput,
              actualOutput: previous.actualOutput + row.actualOutput,
              unknownRequests: previous.unknownRequests + row.unknownRequests,
              completedRequests: previous.completedRequests + row.completedRequests,
              pendingRequests: previous.pendingRequests + row.pendingRequests
            });
          }
        }
        state = 'ready'; fault = null;
        return status();
      } catch (error) {
        state = 'degraded'; fault = error;
        throw error.code ? error : fail('AI_LEDGER_UNAVAILABLE', 'Could not hydrate token accounting from the usage ledger.');
      }
    })();
    return initPromise;
  }
  function reserve({ requestId, provider, model, category, inputTokens, outputTokens } = {}) {
    if (state !== 'ready') throw fail('AI_LEDGER_UNAVAILABLE', 'Token accounting is not initialized or is degraded.');
    if (!REQUEST_ID.test(requestId || '') || !PROVIDER.test(provider || '') || typeof model !== 'string' || !MODEL.test(model) || !CATEGORIES.has(category) || count(inputTokens) === null || count(outputTokens) === null || !Number.isSafeInteger(inputTokens + outputTokens)) throw fail('AI_INVALID_REQUEST', 'Invalid token reservation.');
    if (budgetMode === 'strict' && !ledger) throw fail('AI_LEDGER_UNAVAILABLE', 'Strict budgets require the durable usage ledger.');
    if (usedIds.has(requestId)) throw fail('AI_DUPLICATE_REQUEST', 'Request already has a token reservation.');
    if (reservations.size >= MAX_RESERVATIONS) throw fail('AI_ACCOUNTING_FULL', 'Token reservation capacity reached.');
    const timestamp = now();
    const requestDay = day(timestamp), meta = { provider, model, category }, ks = keys(meta, requestDay);
    if (aggregates.size + ks.filter(k => !aggregates.has(k)).length > MAX_BUCKETS) throw fail('AI_ACCOUNTING_FULL', 'Token aggregate capacity reached.');
    for (const key of ks) {
      const value = get(key);
      if (!Number.isSafeInteger(value.input + inputTokens) || !Number.isSafeInteger(value.output + outputTokens) ||
          !Number.isSafeInteger(value.total + inputTokens + outputTokens) ||
          !Number.isSafeInteger(value.completedRequests + value.pendingRequests + 1)) {
        throw fail('AI_ACCOUNTING_FULL', 'Token aggregate would overflow.');
      }
    }
    const evaluation = evaluate(meta, requestDay, inputTokens, outputTokens);
    const warnings = budgetMode === 'off' ? [] : evaluation.warnings;
    const exceeded = evaluation.exceeded;
    warningCount += warnings.length;
    if (budgetMode === 'strict' && exceeded.length) throw fail('AI_BUDGET_EXCEEDED', 'Configured daily AI usage budget would be exceeded.');
    add(meta, requestDay, { input: inputTokens, output: outputTokens });
    for (const key of ks) { const value = { ...get(key), pendingRequests: get(key).pendingRequests + 1 }; aggregates.set(key, value); }
    const entry = { meta, day: requestDay, input: inputTokens, output: outputTokens };
    reservations.set(requestId, entry);
    if (usedIds.size >= MAX_USED_IDS) usedIds.delete(usedIds.values().next().value);
    usedIds.add(requestId);
    let durable = Promise.resolve({ persisted: false });
    if (ledger) {
      durable = ledger.reserve({ requestId, timestamp, provider, model, category, reservedInput: inputTokens, reservedOutput: outputTokens }).catch(error => {
        if (reservations.get(requestId) === entry) {
          add(meta, requestDay, { input: -inputTokens, output: -outputTokens });
          for (const key of ks) { const value = { ...get(key), pendingRequests: Math.max(0, get(key).pendingRequests - 1) }; aggregates.set(key, value); }
          reservations.delete(requestId);
        }
        state = 'degraded'; fault = error;
        throw error;
      });
    }
    return { requestId, reservedInput: inputTokens, reservedOutput: outputTokens, day: requestDay, warnings, durable };
  }
  function reconcile(requestId, { usage = null, dispatched = true, state: finalState = null, durationMs = 0, attempts = dispatched ? 1 : 0 } = {}) {
    const entry = reservations.get(requestId);
    if (!entry || typeof dispatched !== 'boolean') throw fail('AI_RESERVATION_MISSING', 'Token reservation is missing.');
    if (!Number.isSafeInteger(durationMs) || durationMs < 0 || !Number.isInteger(attempts) || attempts < 0 || attempts > 100) throw fail('AI_INVALID_REQUEST', 'Invalid token settlement metadata.');
    const normalized = normalizeUsage(usage);
    const chargedInput = dispatched ? (normalized.inputTokens ?? entry.input) : 0;
    const chargedOutput = dispatched ? (normalized.outputTokens ?? entry.output) : 0;
    for (const key of keys(entry.meta, entry.day)) {
      const current = get(key);
      if (!Number.isSafeInteger(current.input - entry.input + chargedInput) || !Number.isSafeInteger(current.output - entry.output + chargedOutput) || !Number.isSafeInteger(current.total - entry.input - entry.output + chargedInput + chargedOutput)) throw fail('AI_ACCOUNTING_FULL', 'Token aggregate would overflow.');
    }
    const settlementState = finalState || (!dispatched ? 'cancelled' : (normalized.usageSource === 'unknown' ? 'indeterminate' : 'succeeded'));
    const finalize = () => {
      if (activeDay === entry.day) {
        add(entry.meta, entry.day, { input: chargedInput - entry.input, output: chargedOutput - entry.output }, dispatched ? normalized : null);
        for (const key of keys(entry.meta, entry.day)) {
          const current = { ...get(key), pendingRequests: Math.max(0, get(key).pendingRequests - 1) };
          aggregates.set(key, current);
        }
      }
      reservations.delete(requestId);
      return { ...normalized, requestId, chargedInput, chargedOutput, dispatched };
    };
    if (!ledger) return finalize();
    const durable = ledger.settle({
      requestId, state: settlementState,
      inputTokens: dispatched ? normalized.inputTokens : 0,
      outputTokens: dispatched ? normalized.outputTokens : 0,
      usageSource: dispatched ? normalized.usageSource : 'estimated',
      durationMs, attempts
    }).then(finalize, error => { state = 'degraded'; fault = error; throw error; });
    return { ...normalized, requestId, chargedInput, chargedOutput, dispatched, durable };
  }
  function ledgerStatus() {
    return ledger ? ledger.status() : {
      state: 'unavailable', pending: 0, queuedBytes: 0, queueLimit: 0,
      queueBytes: 0, lock: 'not_owned', lastError: null
    };
  }
  function recent(limit = 100) {
    if (!ledger || state !== 'ready') return Promise.reject(fail('AI_LEDGER_UNAVAILABLE', 'Usage history is unavailable because durable accounting is not ready.'));
    return ledger.recent(limit);
  }
  function closeLedger(options) {
    return ledger ? ledger.close(options) : Promise.resolve(null);
  }
  function status() {
    let current = null;
    try { current = day(); } catch (_) {}
    const data = {};
    if (current) for (const [key, value] of aggregates) if (key.startsWith(current + '|')) data[key.slice(11)] = { ...value };
    const global = current ? get(`${current}|global`) : null;
    return { state, budgetMode, ledger: ledger ? (ledgerStatus().state || 'unknown') : 'unavailable',
      persistent: Boolean(ledger && state === 'ready'), day: current, pendingReservations: reservations.size,
      ledgerPendingReservations: Math.max(0, (global && global.pendingRequests || 0) - reservations.size),
      warningCount, aggregateBucketCount: aggregates.size, fault: fault ? fault.code || 'AI_LEDGER_ERROR' : null, aggregates: data };
  }
  const manager = { initialize, estimateInput, normalizeUsage, reserve, reconcile, status, ledgerStatus, recent, closeLedger };
  if (ledger && typeof ledger.admitRate === 'function') {
    manager.admitRate = input => {
      if (state !== 'ready') return Promise.reject(fail('AI_LEDGER_UNAVAILABLE', 'Durable rate accounting is not initialized or is degraded.'));
      return ledger.admitRate(input);
    };
  }
  if (ledger && typeof ledger.settleRate === 'function') {
    manager.settleRate = input => {
      if (state !== 'ready') return Promise.reject(fail('AI_LEDGER_UNAVAILABLE', 'Durable rate accounting is not initialized or is degraded.'));
      return ledger.settleRate(input);
    };
  }
  return manager;
}
module.exports = { createTokenManager, estimateInput, normalizeUsage, MAX_PROMPT_BYTES };
