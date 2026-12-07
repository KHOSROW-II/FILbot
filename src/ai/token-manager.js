'use strict';

// Work-in-progress accounting primitives. Not yet wired into the application:
// strict admission deliberately fails closed until a durable ledger exists.
const CATEGORIES = new Set(['interactive_chat', 'agent_decision', 'background', 'maintenance']);
const PROVIDER = /^[a-z0-9][a-z0-9._-]{1,63}$/u;
const MODEL = /^[^\x00-\x20\x7f]{1,128}$/u;
const REQUEST_ID = /^[a-f0-9]{32}$/u;
const MAX_PROMPT_BYTES = 256 * 1024;
const MAX_RESERVATIONS = 64;
const MAX_BUCKETS = 512;
const DEFAULT_LIMITS = Object.freeze({ input: null, output: null, total: null });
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
  for (const message of messages) {
    if (!message || !['system', 'user', 'assistant', 'tool'].includes(message.role) || typeof message.content !== 'string' || message.content.length > MAX_PROMPT_BYTES) throw fail('AI_INVALID_REQUEST', 'Invalid token estimation message.');
    bytes += Buffer.byteLength(message.content, 'utf8') + Buffer.byteLength(message.role, 'utf8') + 16;
    if (bytes > MAX_PROMPT_BYTES) throw fail('AI_INPUT_TOO_LARGE', 'Input exceeds the estimation bound.');
  }
  if (tools !== undefined && tools !== null) {
    if (!Array.isArray(tools) || tools.length > 4) throw fail('AI_INVALID_REQUEST', 'Invalid tools.');
    let serialized;
    try { serialized = JSON.stringify(tools); } catch (_) { throw fail('AI_INVALID_REQUEST', 'Invalid tools.'); }
    bytes += Buffer.byteLength(serialized, 'utf8') + 32;
    if (bytes > MAX_PROMPT_BYTES) throw fail('AI_INPUT_TOO_LARGE', 'Input exceeds the estimation bound.');
  }
  if (tokenizer !== undefined) {
    if (typeof tokenizer !== 'function') throw fail('AI_INVALID_REQUEST', 'Invalid tokenizer.');
    const exact = tokenizer({ provider, model, messages, tools });
    if (count(exact) === null) throw fail('AI_INVALID_REQUEST', 'Tokenizer returned an invalid count.');
    return { inputTokens: exact, usageSource: 'tokenizer_exact' };
  }
  // One token per UTF-8 byte plus role/boundary/tool overhead is intentionally
  // conservative in common tokenizers, but is still an estimate, not a proven
  // upper bound for unknown models or provider-side prompt transformations.
  return { inputTokens: bytes + 32, usageSource: 'estimated' };
}
function limits(value) {
  if (value === undefined) return { ...DEFAULT_LIMITS };
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !Object.hasOwn(DEFAULT_LIMITS, k))) throw TypeError('Invalid token budget');
  const result = { ...DEFAULT_LIMITS, ...value };
  if (Object.values(result).some(v => v !== null && count(v) === null)) throw TypeError('Invalid token budget');
  return result;
}
function createTokenManager({ budgetMode = 'warn', budgets = {}, now = Date.now, warningThreshold = 0.8 } = {}) {
  if (!['off', 'warn', 'strict'].includes(budgetMode) || typeof now !== 'function' || typeof warningThreshold !== 'number' || !Number.isFinite(warningThreshold) || warningThreshold <= 0 || warningThreshold > 1 || !budgets || typeof budgets !== 'object' || Array.isArray(budgets) || Object.keys(budgets).some(k => !['global', 'providers', 'models', 'categories'].includes(k))) throw TypeError('Invalid token manager configuration');
  function group(value, validator) {
    if (value === undefined) return {};
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 128 || Object.keys(value).some(k => !validator(k))) throw TypeError('Invalid token budget scope');
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, limits(v)]));
  }
  const configured = { global: limits(budgets.global), providers: group(budgets.providers, x => PROVIDER.test(x)), models: group(budgets.models, x => MODEL.test(x)), categories: group(budgets.categories, x => CATEGORIES.has(x)) };
  const reservations = new Map(), aggregates = new Map(), usedIds = new Set(); let warningCount = 0;
  function day() { const value = now(); if (!Number.isSafeInteger(value) || value < 0) throw fail('AI_CLOCK_INVALID', 'Invalid accounting clock'); return new Date(value).toISOString().slice(0, 10); }
  function keys(meta, d) { return [`${d}|global`, `${d}|provider|${meta.provider}`, `${d}|model|${meta.model}`, `${d}|category|${meta.category}`]; }
  function rules(meta) { return [configured.global, Object.hasOwn(configured.providers, meta.provider) ? configured.providers[meta.provider] : DEFAULT_LIMITS, Object.hasOwn(configured.models, meta.model) ? configured.models[meta.model] : DEFAULT_LIMITS, Object.hasOwn(configured.categories, meta.category) ? configured.categories[meta.category] : DEFAULT_LIMITS]; }
  function get(key) { return aggregates.get(key) || { input: 0, output: 0, total: 0, actualInput: 0, actualOutput: 0, unknownRequests: 0, completedRequests: 0 }; }
  function projected(meta, requestDay, input, output) {
    const amounts = { input, output, total: input + output }, ks = keys(meta, requestDay), rs = rules(meta);
    return ks.flatMap((key, i) => Object.keys(amounts).filter(field => rs[i][field] !== null && get(key)[field] + amounts[field] >= rs[i][field] * warningThreshold).map(field => ({ scope: key.split('|')[1], field, exceeded: get(key)[field] + amounts[field] > rs[i][field] })));
  }
  function add(meta, requestDay, delta, known = null) {
    for (const key of keys(meta, requestDay)) {
      const value = { ...get(key) };
      value.input += delta.input; value.output += delta.output; value.total += delta.input + delta.output;
      if (known) { value.actualInput += known.inputTokens || 0; value.actualOutput += known.outputTokens || 0; value.unknownRequests += Number(known.inputTokens === null || known.outputTokens === null); value.completedRequests++; }
      aggregates.set(key, value);
    }
  }
  function reserve({ requestId, provider, model, category, inputTokens, outputTokens } = {}) {
    if (!REQUEST_ID.test(requestId || '') || !PROVIDER.test(provider || '') || typeof model !== 'string' || !MODEL.test(model) || !CATEGORIES.has(category) || count(inputTokens) === null || count(outputTokens) === null || !Number.isSafeInteger(inputTokens + outputTokens)) throw fail('AI_INVALID_REQUEST', 'Invalid token reservation.');
    if (budgetMode === 'strict') throw fail('AI_LEDGER_UNAVAILABLE', 'Strict token accounting requires the not-yet-integrated durable ledger.');
    if (usedIds.has(requestId)) throw fail('AI_DUPLICATE_REQUEST', 'Request already has a token reservation.');
    if (usedIds.size >= 1024) throw fail('AI_ACCOUNTING_FULL', 'In-memory duplicate-detection capacity reached.');
    if (reservations.size >= MAX_RESERVATIONS) throw fail('AI_ACCOUNTING_FULL', 'Token reservation capacity reached.');
    const requestDay = day(), meta = { provider, model, category }, ks = keys(meta, requestDay);
    if (aggregates.size + ks.filter(k => !aggregates.has(k)).length > MAX_BUCKETS) throw fail('AI_ACCOUNTING_FULL', 'Token aggregate capacity reached.');
    for (const key of ks) { const value = get(key); if (!Number.isSafeInteger(value.input + inputTokens) || !Number.isSafeInteger(value.output + outputTokens) || !Number.isSafeInteger(value.total + inputTokens + outputTokens)) throw fail('AI_ACCOUNTING_FULL', 'Token aggregate would overflow.'); }
    const warnings = budgetMode === 'off' ? [] : projected(meta, requestDay, inputTokens, outputTokens);
    warningCount += warnings.length;
    add(meta, requestDay, { input: inputTokens, output: outputTokens });
    reservations.set(requestId, { meta, day: requestDay, input: inputTokens, output: outputTokens }); usedIds.add(requestId);
    return { requestId, reservedInput: inputTokens, reservedOutput: outputTokens, day: requestDay, warnings };
  }
  function reconcile(requestId, { usage = null, dispatched = true } = {}) {
    const entry = reservations.get(requestId);
    if (!entry || typeof dispatched !== 'boolean') throw fail('AI_RESERVATION_MISSING', 'Token reservation is missing.');
    const normalized = normalizeUsage(usage);
    // Unknown provider processing is never treated as free; for each missing
    // component retain its reservation. Undispatched requests charge nothing.
    const chargedInput = dispatched ? (normalized.inputTokens ?? entry.input) : 0;
    const chargedOutput = dispatched ? (normalized.outputTokens ?? entry.output) : 0;
    for (const key of keys(entry.meta, entry.day)) {
      const current = get(key);
      if (!Number.isSafeInteger(current.input - entry.input + chargedInput) || !Number.isSafeInteger(current.output - entry.output + chargedOutput) || !Number.isSafeInteger(current.total - entry.input - entry.output + chargedInput + chargedOutput)) throw fail('AI_ACCOUNTING_FULL', 'Token aggregate would overflow.');
    }
    add(entry.meta, entry.day, { input: chargedInput - entry.input, output: chargedOutput - entry.output }, dispatched ? normalized : null);
    reservations.delete(requestId);
    return { ...normalized, requestId, chargedInput, chargedOutput, dispatched };
  }
  function status() {
    const current = day(), data = {};
    for (const [key, value] of aggregates) if (key.startsWith(current + '|')) data[key.slice(11)] = { ...value };
    return { budgetMode, ledger: 'unavailable', persistent: false, day: current, pendingReservations: reservations.size, warningCount, aggregates: data };
  }
  return { estimateInput, normalizeUsage, reserve, reconcile, status };
}
module.exports = { createTokenManager, estimateInput, normalizeUsage, MAX_PROMPT_BYTES };
