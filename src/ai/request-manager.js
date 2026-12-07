'use strict';

// Process-level bounded scheduler used by the managed application registry.
// No durable ledger, retry, rolling-window limit or circuit breaker is wired yet.
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const CATEGORIES = Object.freeze({ interactive_chat: 100, agent_decision: 70, background: 30, maintenance: 10 });
const VALID_STATES = Object.freeze({
  created: ['validated', 'rejected'], validated: ['queued', 'rejected'], queued: ['admitted', 'cancelled', 'timed_out'],
  admitted: ['running', 'cancelled'], running: ['succeeded', 'failed', 'cancelled', 'timed_out'],
  succeeded: [], failed: [], cancelled: [], timed_out: [], rejected: []
});
function failure(code, message) { const e = new Error(message); e.code = code; return e; }
function integer(value, min, max) { return Number.isInteger(value) && value >= min && value <= max; }
function createRequestManager({ invoke, tokenManager, modelLimits = {}, maxQueued = 32, maxActive = 4, maxPerModel = 2,
  maxPerCategory = 16, queueTimeoutMs = 15000, executionTimeoutMs = 15000, overallTimeoutMs = 30000, agingMs = 1000 } = {}) {
  if (typeof invoke !== 'function' || !tokenManager || typeof tokenManager.estimateInput !== 'function' || typeof tokenManager.reserve !== 'function' || typeof tokenManager.reconcile !== 'function' ||
      !integer(maxQueued, 1, 128) || !integer(maxActive, 1, 32) || !integer(maxPerModel, 1, maxActive) || !integer(maxPerCategory, 1, maxQueued) ||
      !integer(queueTimeoutMs, 1, 120000) || !integer(executionTimeoutMs, 1, 120000) || !integer(overallTimeoutMs, 1, 300000) || !integer(agingMs, 1, 60000) ||
      !modelLimits || typeof modelLimits !== 'object' || Array.isArray(modelLimits) || Object.keys(modelLimits).length > 128) throw TypeError('Invalid AI request manager configuration');
  for (const [name, limit] of Object.entries(modelLimits)) {
    if (!name || name.length > 128 || !limit || typeof limit !== 'object' || Array.isArray(limit) || Object.keys(limit).some(k => !['context', 'maxInput', 'maxOutput', 'margin'].includes(k)) ||
        !integer(limit.context, 1, 10000000) || !integer(limit.maxInput, 1, limit.context) || !integer(limit.maxOutput, 1, limit.context) || !integer(limit.margin ?? 0, 0, limit.context)) throw TypeError('Invalid model context limit');
  }
  const queue = [], active = new Map(), history = [], pairCounts = new Map();
  let accepting = true, paused = false, pumpScheduled = false, seq = 0, closePromise = null;
  const stats = { succeeded: 0, failed: 0, cancelled: 0, timed_out: 0, rejected: 0 };
  function transition(job, state) {
    if (!VALID_STATES[job.state] || !VALID_STATES[job.state].includes(state)) throw Error('Invalid AI request transition');
    job.state = state; job.updatedAt = Date.now();
  }
  function report(job) {
    return { requestId: job.id, provider: job.provider, model: job.model, category: job.category, state: job.state,
      createdAt: job.createdAt, queuedAt: job.queuedAt || null, dispatchedAt: job.dispatchedAt || null,
      completedAt: job.completedAt || null, attempts: job.attempts, queueWaitMs: job.queueWaitMs, providerMs: job.providerMs };
  }
  function storeHistory(job) {
    history.push(report(job)); if (history.length > 128) history.shift();
  }
  function settleCaller(job, error, result) {
    if (job.settled) return;
    job.settled = true; job.completedAt = Date.now();
    if (error) job.reject(error); else job.resolve(result);
  }
  function clearJobTimers(job) {
    clearTimeout(job.queueTimer); clearTimeout(job.executionTimer); clearTimeout(job.overallTimer);
    if (job.signal && job.abortListener) job.signal.removeEventListener('abort', job.abortListener);
  }
  function cancel(job, state = 'cancelled') {
    if (job.state === 'queued') {
      const index = queue.indexOf(job); if (index >= 0) queue.splice(index, 1);
      transition(job, state); clearJobTimers(job); tokenManager.reconcile(job.id, { dispatched: false });
      stats[state]++; settleCaller(job, failure(state === 'timed_out' ? 'AI_QUEUE_TIMEOUT' : 'AI_CANCELLED', 'AI request did not dispatch.'));
      storeHistory(job); job.request = null; schedule(); return true;
    }
    if (job.state === 'running') {
      transition(job, state); clearJobTimers(job); job.controller.abort();
      stats[state]++; settleCaller(job, failure(state === 'timed_out' ? 'AI_REQUEST_TIMEOUT' : 'AI_CANCELLED', 'AI request was interrupted after dispatch; usage is uncertain.'));
      // Keep the active slot and reservation until the provider promise
      // actually settles. Ignoring an abort cannot cause a concurrency burst.
      return true;
    }
    return false;
  }
  function schedule() {
    if (pumpScheduled) return; pumpScheduled = true;
    setImmediate(() => { pumpScheduled = false; pump(); });
  }
  function eligible() {
    const now = performance.now(); let best = -1, score = -Infinity;
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i]; if ((pairCounts.get(item.pair) || 0) >= maxPerModel) continue;
      const priority = CATEGORIES[item.category] + Math.floor((now - item.enqueuedMono) / agingMs);
      if (priority > score) { score = priority; best = i; }
    }
    return best;
  }
  function pump() {
    while (accepting && !paused && active.size < maxActive && queue.length) {
      const index = eligible(); if (index < 0) break;
      const [job] = queue.splice(index, 1); clearTimeout(job.queueTimer);
      transition(job, 'admitted'); transition(job, 'running'); job.attempts++;
      job.dispatchedAt = Date.now(); job.queueWaitMs = Math.max(0, performance.now() - job.enqueuedMono); job.startedMono = performance.now();
      job.controller = new AbortController(); active.set(job.id, job); pairCounts.set(job.pair, (pairCounts.get(job.pair) || 0) + 1);
      job.executionTimer = setTimeout(() => cancel(job, 'timed_out'), executionTimeoutMs);
      Promise.resolve().then(() => {
        if (job.controller.signal.aborted) throw failure('AI_CANCELLED', 'Request cancelled before provider invocation.');
        return invoke(job.provider, { ...job.request, signal: job.controller.signal });
      }).then(
        result => finish(job, null, result), error => finish(job, error)
      );
    }
  }
  function finish(job, error, result) {
    job.providerMs = Math.max(0, performance.now() - job.startedMono);
    // Late provider results may supply real usage even after caller timeout.
    try { tokenManager.reconcile(job.id, { usage: result && result.usage, dispatched: true }); }
    catch (accountingError) { error = error || accountingError; }
    if (job.state === 'running') {
      const state = error ? 'failed' : 'succeeded'; transition(job, state); stats[state]++;
      settleCaller(job, error || null, result);
    }
    clearJobTimers(job); active.delete(job.id);
    const remaining = pairCounts.get(job.pair) - 1; if (remaining) pairCounts.set(job.pair, remaining); else pairCounts.delete(job.pair);
    storeHistory(job); job.request = null; schedule();
  }
  function prepare(provider, input, category) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['model', 'messages', 'tools', 'maxOutputTokens', 'temperature', 'structured'].includes(k)) || typeof provider !== 'string' || typeof input.model !== 'string' || !Object.hasOwn(CATEGORIES, category)) throw failure('AI_INVALID_REQUEST', 'Invalid request metadata.');
    const limit = Object.hasOwn(modelLimits, input.model) ? modelLimits[input.model] : null;
    if (Object.keys(modelLimits).length > 0 && !limit) throw failure('AI_MODEL_LIMITS_REQUIRED', 'No explicit context limit is configured for this model.');
    const outputLimit = limit ? limit.maxOutput : 4096;
    if (!integer(input.maxOutputTokens, 1, outputLimit)) throw failure('AI_OUTPUT_LIMIT', 'Invalid output token limit.');
    if (!Array.isArray(input.messages)) throw failure('AI_INVALID_REQUEST', 'Missing messages.');
    let messages = input.messages.map(item => item && { role: item.role, content: item.content });
    const latestUser = messages.findLastIndex(item => item && item.role === 'user');
    if (latestUser < 0 || !messages.some(item => item && item.role === 'system')) throw failure('AI_INVALID_REQUEST', 'System and latest user messages are required.');
    let estimate = tokenManager.estimateInput({ provider, model: input.model, messages, tools: input.tools });
    // Context pruning is enabled only when the operator supplies real limits
    // for the selected model. Never invent a model context window.
    if (limit) {
      const fits = () => estimate.inputTokens <= limit.maxInput && estimate.inputTokens + input.maxOutputTokens + (limit.margin || 0) <= limit.context;
      while (!fits()) {
        if (input.tools && input.tools.length || messages.some(item => item.role === 'tool')) throw failure('AI_CONTEXT_LIMIT', 'Tool history cannot be safely pruned.');
        const latest = messages.findLastIndex(item => item.role === 'user');
        const index = messages.findIndex((item, i) => item.role !== 'system' && i < latest);
        if (index < 0) throw failure('AI_CONTEXT_LIMIT', 'System and latest user input do not fit.');
        messages.splice(index, 1); estimate = tokenManager.estimateInput({ provider, model: input.model, messages, tools: input.tools });
      }
    }
    let tools;
    if (input.tools !== undefined) {
      const encoded = JSON.stringify(input.tools);
      if (typeof encoded !== 'string' || Buffer.byteLength(encoded) > 8000) throw failure('AI_INVALID_REQUEST', 'Tool definitions are too large.');
      tools = JSON.parse(encoded);
    }
    if (input.temperature !== undefined && !Number.isFinite(input.temperature)) throw failure('AI_INVALID_REQUEST', 'Invalid temperature.');
    if (input.structured !== undefined && typeof input.structured !== 'boolean') throw failure('AI_INVALID_REQUEST', 'Invalid structured flag.');
    return { messages, estimate, tools };
  }
  function submit(provider, request, { category = 'interactive_chat', signal = null } = {}) {
    if (!accepting || paused) throw failure('AI_ADMISSION_PAUSED', 'AI request admission is paused.');
    if (signal && (typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) throw failure('AI_INVALID_REQUEST', 'Invalid cancellation signal.');
    if (signal && signal.aborted) throw failure('AI_CANCELLED', 'AI request was cancelled before admission.');
    if (queue.length >= maxQueued || queue.filter(item => item.category === category).length >= maxPerCategory) { stats.rejected++; throw failure('AI_QUEUE_FULL', 'AI request queue is full.'); }
    let prepared; try { prepared = prepare(provider, request, category); } catch (error) { stats.rejected++; throw error; }
    const id = crypto.randomBytes(16).toString('hex');
    tokenManager.reserve({ requestId: id, provider, model: request.model, category, inputTokens: prepared.estimate.inputTokens, outputTokens: request.maxOutputTokens });
    const job = { id, provider, model: request.model, category, state: 'created', createdAt: Date.now(), attempts: 0, queueWaitMs: null, providerMs: null,
      pair: provider + '\0' + request.model, request: { model: request.model, messages: prepared.messages, ...(prepared.tools === undefined ? {} : { tools: prepared.tools }), maxOutputTokens: request.maxOutputTokens, temperature: request.temperature, structured: request.structured }, signal, settled: false, sequence: ++seq };
    transition(job, 'validated'); transition(job, 'queued'); job.queuedAt = Date.now(); job.enqueuedMono = performance.now();
    const promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
    queue.push(job); job.queueTimer = setTimeout(() => cancel(job, 'timed_out'), queueTimeoutMs);
    job.overallTimer = setTimeout(() => cancel(job, 'timed_out'), overallTimeoutMs);
    if (signal) { job.abortListener = () => cancel(job); signal.addEventListener('abort', job.abortListener, { once: true }); if (signal.aborted) job.abortListener(); }
    schedule(); return { requestId: id, promise };
  }
  function cancelById(id) { return cancel(queue.find(job => job.id === id) || active.get(id) || { state: 'missing' }); }
  function cancelByCategory(category) { let n = 0; for (const job of [...queue, ...active.values()]) if (job.category === category && cancel(job)) n++; return n; }
  function cancelAll() { let n = 0; for (const job of [...queue, ...active.values()]) if (cancel(job)) n++; return n; }
  function status() { return { accepting, paused, queued: queue.map(report), active: [...active.values()].map(report), recent: history.map(x => ({ ...x })), stats: { ...stats } }; }
  function pause() { paused = true; }
  function resume() { if (!accepting) return false; paused = false; schedule(); return true; }
  function close({ timeoutMs = 5000 } = {}) {
    if (!integer(timeoutMs, 1, 120000)) return Promise.reject(TypeError('Invalid AI shutdown timeout'));
    if (closePromise) return closePromise;
    accepting = false; cancelAll();
    closePromise = new Promise((resolve, reject) => {
      const started = performance.now();
      const tick = () => {
        if (!active.size) return resolve();
        if (performance.now() - started >= timeoutMs) return reject(failure('AI_SHUTDOWN_TIMEOUT', 'Provider requests did not settle; token usage remains unknown.'));
        setTimeout(tick, Math.min(10, timeoutMs));
      };
      tick();
    });
    return closePromise;
  }
  return { submit, cancel: cancelById, cancelByCategory, cancelAll, pause, resume, status, close };
}
module.exports = { createRequestManager };
