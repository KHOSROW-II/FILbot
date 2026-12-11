'use strict';

const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { AsyncLocalStorage } = require('node:async_hooks');
const CATEGORIES = Object.freeze({ profile_analysis: 1000000, interactive_chat: 100, agent_decision: 70, background: 30, maintenance: 10 });
const MAX_RATE_EVENTS = 65536;
const VALID_STATES = Object.freeze({
  created: ['validated', 'rejected'], validated: ['queued', 'rejected'],
  queued: ['admitted', 'cancelled', 'timed_out', 'rejected'],
  admitted: ['running', 'cancelled'], running: ['succeeded', 'failed', 'cancelled', 'timed_out'],
  succeeded: [], failed: [], cancelled: [], timed_out: [], rejected: []
});
function failure(code, message) { const e = new Error(message); e.code = code; return e; }
function integer(value, min, max) { return Number.isInteger(value) && value >= min && value <= max; }
function delayWithSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(failure('AI_CANCELLED', 'AI request was cancelled.'));
    const timer = setTimeout(done, ms);
    function done() { signal.removeEventListener('abort', abort); resolve(); }
    function abort() { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(failure('AI_CANCELLED', 'AI request was cancelled.')); }
    signal.addEventListener('abort', abort, { once: true });
  });
}
function validateRateLimits(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !['global', 'providers'].includes(k))) throw TypeError('Invalid AI rate limits');
  function item(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some(k => !['requestsPerMinute', 'tokensPerMinute'].includes(k))) throw TypeError('Invalid AI rate limit scope');
    for (const n of Object.values(v)) if (n !== null && !integer(n, 1, 100000000)) throw TypeError('Invalid AI rate limit value');
    return { requestsPerMinute: v.requestsPerMinute ?? null, tokensPerMinute: v.tokensPerMinute ?? null };
  }
  const providers = value.providers || {};
  if (!providers || typeof providers !== 'object' || Array.isArray(providers) || Object.keys(providers).length > 128 ||
      Object.keys(providers).some(k => !/^[a-z0-9][a-z0-9._-]{1,63}$/u.test(k))) throw TypeError('Invalid provider rate limits');
  return { global: item(value.global || {}), providers: Object.fromEntries(Object.entries(providers).map(([k, v]) => [k, item(v)])) };
}
function createRequestManager({ invoke, tokenManager, diagnostics = null, modelLimits = {}, maxQueued = 32, maxActive = 4, maxPerModel = 2, maxRateEvents = MAX_RATE_EVENTS,
  maxPerCategory = 16, queueTimeoutMs = 15000, executionTimeoutMs = 15000, overallTimeoutMs = 30000,
  agingMs = 100, rateLimits = {}, maxAttempts = 2, circuitBreakerThreshold = 3, circuitBreakerCooldownMs = 30000 } = {}) {
  if (typeof invoke !== 'function' || !tokenManager || typeof tokenManager.estimateInput !== 'function' || typeof tokenManager.reserve !== 'function' || typeof tokenManager.reconcile !== 'function' ||
      (diagnostics !== null && (!diagnostics || typeof diagnostics.info !== 'function' || typeof diagnostics.warn !== 'function' || typeof diagnostics.error !== 'function')) ||
      !integer(maxQueued, 1, 128) || !integer(maxActive, 1, 32) || !integer(maxPerModel, 1, maxActive) || !integer(maxPerCategory, 1, maxQueued) ||
      !integer(queueTimeoutMs, 1, 120000) || !integer(executionTimeoutMs, 1, 120000) || !integer(overallTimeoutMs, 1, 300000) || !integer(agingMs, 1, 60000) ||
      !integer(maxAttempts, 1, 3) || !integer(maxRateEvents, 1, MAX_RATE_EVENTS) || !integer(circuitBreakerThreshold, 1, 20) || !integer(circuitBreakerCooldownMs, 1000, 300000) ||
      !modelLimits || typeof modelLimits !== 'object' || Array.isArray(modelLimits) || Object.keys(modelLimits).length > 128) throw TypeError('Invalid AI request manager configuration');
  for (const [name, limit] of Object.entries(modelLimits)) {
    if (!name || name.length > 128 || !limit || typeof limit !== 'object' || Array.isArray(limit) || Object.keys(limit).some(k => !['context', 'maxInput', 'maxOutput', 'margin'].includes(k)) ||
        !integer(limit.context, 1, 10000000) || !integer(limit.maxInput, 1, limit.context) || !integer(limit.maxOutput, 1, limit.context) || !integer(limit.margin ?? 0, 0, limit.context)) throw TypeError('Invalid model context limit');
  }
  const configuredRates = validateRateLimits(rateLimits);
  const queue = [], active = new Map(), history = [], pairCounts = new Map(), rateEvents = [], breakers = new Map(), pendingReservations = new Set();
  let pendingSettlements = 0;
  let accepting = true, paused = false, pumpScheduled = false, seq = 0, closePromise = null, rateTimer = null;
  const stats = { succeeded: 0, failed: 0, cancelled: 0, timed_out: 0, rejected: 0, rate_limited: 0, retried: 0 };
  function diagnostic(level, event, context = {}) {
    try { if (diagnostics && typeof diagnostics[level] === 'function') diagnostics[level](event, context); } catch (_) {}
  }
  function accountingReady() {
    if (typeof tokenManager.status !== 'function') return true;
    try {
      const status = tokenManager.status();
      return status.state === 'ready' && (status.ledger === 'ready' || status.ledger === 'unavailable');
    } catch (_) { return false; }
  }
  function transition(job, state) {
    if (!VALID_STATES[job.state] || !VALID_STATES[job.state].includes(state)) throw Error('Invalid AI request transition');
    job.state = state; job.updatedAt = Date.now();
  }
  function queueBlockInfo(job) {
    if (!job.ready) return { reason: 'usage_reservation_persistence', delayMs: null };
    if ((pairCounts.get(job.pair) || 0) >= maxPerModel) return { reason: 'provider_model_concurrency', delayMs: null };
    if (active.size >= maxActive) return { reason: 'global_concurrency', delayMs: null };
    const breaker = breakerDelay(job.provider);
    if (breaker > 0) return { reason: 'provider_circuit_breaker', delayMs: Math.ceil(breaker) };
    if (!Number.isFinite(breaker)) return { reason: 'provider_half_open_probe', delayMs: null };
    const rate = rateDelay(job);
    if (rate > 0) return { reason: 'local_rate_limit', delayMs: Math.ceil(rate) };
    return { reason: 'scheduler', delayMs: 0 };
  }
  function report(job) {
    const queued = job.state === 'queued';
    const block = queued ? queueBlockInfo(job) : null;
    return { requestId: job.id, provider: job.provider, model: job.model, category: job.category, state: job.state,
      createdAt: job.createdAt, queuedAt: job.queuedAt || null, dispatchedAt: job.dispatchedAt || null,
      completedAt: job.completedAt || null, attempts: job.attempts,
      queueWaitMs: job.queueWaitMs ?? (queued ? Math.max(0, Math.round(performance.now() - job.enqueuedMono)) : null),
      providerMs: job.providerMs, reservationReady: job.ready,
      blockedBy: job.queueBlockReason || (block && block.reason) || null,
      retryInMs: job.queueBlockDelayMs ?? (block && block.delayMs) };
  }
  function storeHistory(job) { history.push(report(job)); if (history.length > 128) history.shift(); }
  function settleCaller(job, error, result) {
    if (job.settled) return;
    job.settled = true; job.completedAt = Date.now();
    if (error) job.reject(error); else job.resolve(result);
  }
  function clearJobTimers(job) {
    clearTimeout(job.queueTimer); clearTimeout(job.executionTimer); clearTimeout(job.overallTimer);
    if (job.signal && job.abortListener) job.signal.removeEventListener('abort', job.abortListener);
  }
  function schedule() {
    if (pumpScheduled) return;
    pumpScheduled = true;
    setImmediate(() => { pumpScheduled = false; pump(); });
  }
  function providerBreaker(provider) {
    let value = breakers.get(provider);
    if (!value) { value = { failures: 0, openUntil: 0, halfOpenBusy: false, lastFailureAt: null, lastSuccessAt: null }; breakers.set(provider, value); }
    return value;
  }
  function breakerDelay(provider, claim = false) {
    const value = breakers.get(provider);
    if (!value || !value.openUntil) return 0;
    const remaining = value.openUntil - Date.now();
    if (remaining > 0) return remaining;
    if (value.halfOpenBusy) return Number.POSITIVE_INFINITY;
    if (claim) value.halfOpenBusy = true;
    return 0;
  }
  function rateDelay(job) {
    const now = Date.now(), cutoff = now - 60000;
    while (rateEvents.length && rateEvents[0].at <= cutoff) rateEvents.shift();
    const scopes = [configuredRates.global, configuredRates.providers[job.provider]].filter(Boolean);
    // Do not discard still-live events to stay within memory bounds: doing so
    // would undercount the sliding window and silently weaken configured caps.
    let delay = rateEvents.length >= maxRateEvents
      ? Math.max(0, rateEvents[0].at + 60001 - now)
      : 0;
    for (const scope of scopes) {
      if (scope.requestsPerMinute !== null) {
        const events = rateEvents.filter(e => scope === configuredRates.global || e.provider === job.provider);
        if (events.length >= scope.requestsPerMinute) delay = Math.max(delay, events[events.length - scope.requestsPerMinute].at + 60001 - now);
      }
      if (scope.tokensPerMinute !== null) {
        const events = rateEvents.filter(e => scope === configuredRates.global || e.provider === job.provider);
        const used = events.reduce((sum, e) => sum + e.tokens, 0);
        if (used + job.reservedTokens > scope.tokensPerMinute) {
          let remaining = used;
          for (const event of events) { remaining -= event.tokens; if (remaining + job.reservedTokens <= scope.tokensPerMinute) { delay = Math.max(delay, event.at + 60001 - now); break; } }
        }
      }
    }
    return Math.max(0, delay);
  }
  function armRateWake(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return;
    if (rateTimer) clearTimeout(rateTimer);
    rateTimer = setTimeout(() => { rateTimer = null; schedule(); }, Math.min(ms, 60000));
  }
  function eligible() {
    const now = performance.now(); let best = -1, score = -Infinity, wake = Number.POSITIVE_INFINITY;
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      if (!item.ready || (pairCounts.get(item.pair) || 0) >= maxPerModel) continue;
      const breaker = breakerDelay(item.provider);
      if (breaker > 0) { wake = Math.min(wake, breaker); continue; }
      if (!Number.isFinite(breaker)) continue;
      const rate = rateDelay(item);
      if (rate > 0) { wake = Math.min(wake, rate); continue; }
      const priority = CATEGORIES[item.category] + Math.floor((now - item.enqueuedMono) / agingMs);
      if (priority > score) { score = priority; best = i; }
    }
    if (best < 0 && Number.isFinite(wake)) armRateWake(wake);
    return best;
  }
  function hasRateCaps(job) {
    const provider = configuredRates.providers[job.provider];
    return [configuredRates.global, provider].some(scope => scope &&
      (scope.requestsPerMinute !== null || scope.tokensPerMinute !== null));
  }
  async function waitForRateCapacity(job) {
    for (;;) {
      if (job.controller.signal.aborted) throw failure('AI_CANCELLED', 'AI request cancelled before provider invocation.');
      let wait = rateDelay(job);
      if (wait > 0) {
        if (Date.now() + wait >= job.deadlineAt) throw failure('AI_RATE_LIMIT_TIMEOUT', 'Request deadline expires before rate capacity becomes available.');
        diagnostic('info', 'AI_RATE_WAIT', { provider: job.provider, category: job.category, state: 'queued', delayMs: wait, reservedTokens: job.reservedTokens });
        await delayWithSignal(wait, job.controller.signal);
        continue;
      }
      let admissionId = null;
      if (typeof tokenManager.admitRate === 'function' && hasRateCaps(job)) {
        admissionId = crypto.randomBytes(16).toString('hex');
        const decision = await tokenManager.admitRate({
          requestId: admissionId,
          timestamp: Date.now(),
          provider: job.provider,
          reservedTokens: job.reservedTokens,
          globalLimits: configuredRates.global,
          providerLimits: configuredRates.providers[job.provider] || null
        });
        if (!decision || typeof decision.admitted !== 'boolean') throw failure('AI_LEDGER_UNAVAILABLE', 'Durable rate admission returned an invalid result.');
        if (!decision.admitted) {
          wait = decision.retryAfterMs;
          if (!integer(wait, 1, 120001)) throw failure('AI_LEDGER_UNAVAILABLE', 'Durable rate admission returned an invalid retry interval.');
          if (Date.now() + wait >= job.deadlineAt) throw failure('AI_RATE_LIMIT_TIMEOUT', 'Request deadline expires before durable rate capacity becomes available.');
          diagnostic('info', 'AI_RATE_WAIT', { provider: job.provider, category: job.category, state: 'queued', delayMs: wait, reservedTokens: job.reservedTokens, durable: true, reason: decision.reason || 'rate_limit' });
          await delayWithSignal(wait, job.controller.signal);
          continue;
        }
      }
      if (job.controller.signal.aborted) throw failure('AI_CANCELLED', 'AI request cancelled before provider invocation.');
      // The local cache keeps same-process queue scheduling efficient. The
      // SQLite admission above is authoritative and records every retry too.
      const event = { at: Date.now(), provider: job.provider, tokens: job.reservedTokens };
      rateEvents.push(event);
      job.lastRateEvent = event;
      job.lastRateAdmissionId = typeof admissionId === 'string' ? admissionId : null;
      return;
    }
  }
  async function invokeWithRetry(job) {
    for (;;) {
      await waitForRateCapacity(job);
      if (job.controller.signal.aborted) throw failure('AI_CANCELLED', 'AI request cancelled before provider invocation.');
      try {
        job.attempts++;
        job.providerInvoked = true;
        return await invoke(job.provider, { ...job.request, signal: job.controller.signal });
      } catch (error) {
        if (error && error.status === 429) stats.rate_limited++;
        const wait = Number.isSafeInteger(error && error.retryAfterMs) ? error.retryAfterMs : 0;
        if (!error || error.status !== 429 || wait < 1 || job.attempts >= maxAttempts) throw error;
        if (wait > 60000 || Date.now() + wait >= job.deadlineAt) throw error;
        stats.retried++;
        diagnostic('warn', 'AI_REQUEST_RETRY_SCHEDULED', { provider: job.provider, category: job.category, reason: 'rate_limit', attempt: job.attempts + 1, delayMs: wait });
        await delayWithSignal(wait, job.controller.signal);
      }
    }
  }
  function updateBreaker(job, error) {
    const value = providerBreaker(job.provider);
    if (!error) {
      value.failures = 0; value.openUntil = 0; value.halfOpenBusy = false; value.lastSuccessAt = Date.now(); return;
    }
    value.halfOpenBusy = false;
    if (job.state === 'cancelled' || job.state === 'timed_out' || (typeof error.code === 'string' && error.code.startsWith('AI_'))) return;
    const status = Number.isInteger(error.status) ? error.status : null;
    const transient = status === 429 || status === 408 || status >= 500 || status === null;
    if (!transient) { value.failures = 0; value.openUntil = 0; return; }
    value.failures++; value.lastFailureAt = Date.now();
    if (value.failures >= circuitBreakerThreshold && value.openUntil <= Date.now()) {
      value.openUntil = Date.now() + circuitBreakerCooldownMs;
      diagnostic('error', 'AI_PROVIDER_CIRCUIT_OPEN', { provider: job.provider, state: 'open', failureCount: value.failures, delayMs: circuitBreakerCooldownMs, error });
    }
  }
  async function finalizeReservation(job, dispatched, result, error) {
    const tokenResult = tokenManager.reconcile(job.id, {
      usage: result && result.usage, dispatched,
      state: !dispatched ? (job.state === 'timed_out' ? 'timed_out' : (job.state === 'cancelled' ? 'cancelled' : 'failed')) :
        (job.state === 'cancelled' || job.state === 'timed_out' ? job.state : (error ? 'indeterminate' : 'succeeded')),
      durationMs: Math.max(0, Math.round(job.providerMs || 0)),
      attempts: dispatched ? job.attempts : 0
    });
    if (tokenResult && tokenResult.durable) await tokenResult.durable;
    return tokenResult;
  }
  async function cancelQueued(job, state) {
    const block = queueBlockInfo(job);
    job.queueBlockReason = block.reason;
    job.queueBlockDelayMs = block.delayMs;
    const index = queue.indexOf(job); if (index >= 0) queue.splice(index, 1);
    transition(job, state); clearJobTimers(job); stats[state]++; storeHistory(job);
    diagnostic(state === 'timed_out' ? 'warn' : 'info', state === 'timed_out' ? 'AI_REQUEST_QUEUE_TIMEOUT' : 'AI_REQUEST_CANCELLED_BEFORE_DISPATCH', {
      provider: job.provider, model: job.model, category: job.category, state,
      reason: state === 'timed_out' ? 'queue_timeout' : 'cancelled', blockedBy: block.reason,
      retryInMs: block.delayMs, queueWaitMs: Math.max(0, Math.round(performance.now() - job.enqueuedMono)),
      queueDepth: queue.length, activeCount: active.size, pendingReservations: pendingReservations.size,
      maxActive, maxPerModel, configuredRateLimits: configuredRates });
    settleCaller(job, failure(state === 'timed_out' ? 'AI_QUEUE_TIMEOUT' : 'AI_CANCELLED', 'AI request did not dispatch.'));
    if (job.ready) {
      pendingSettlements++;
      try { await finalizeReservation(job, false, null, null); }
      catch (_) { /* Keep the ledger degraded; never pretend the release committed. */ }
      finally { pendingSettlements--; }
    } else {
      job.cancelAfterReservation = true;
    }
    job.request = null; schedule();
  }
  function cancel(job, state = 'cancelled') {
    if (!job || job.state === 'missing') return false;
    return job.runInContext ? job.runInContext(() => cancelInContext(job, state)) : cancelInContext(job, state);
  }
  function cancelInContext(job, state) {
    if (job.state === 'queued') { void cancelQueued(job, state); return true; }
    if (job.state === 'running') {
      transition(job, state); clearJobTimers(job); job.controller.abort();
      stats[state]++;
      diagnostic(state === 'timed_out' ? 'warn' : 'info', 'AI_REQUEST_CANCELLED_AFTER_DISPATCH', { provider: job.provider, category: job.category, state, reason: state === 'timed_out' ? 'request_timeout' : 'cancelled', attempt: job.attempts, activeCount: active.size });
      settleCaller(job, failure(state === 'timed_out' ? 'AI_REQUEST_TIMEOUT' : 'AI_CANCELLED', 'AI request was interrupted after dispatch; usage remains reserved until provider settlement.'));
      return true;
    }
    return false;
  }
  async function finish(job, error, result) {
    job.providerMs = Math.max(0, performance.now() - job.startedMono);
    updateBreaker(job, error);
    let accountingError = null, accounting = null;
    let cachedPromptTokens = null, actualTokens = null;
    try {
      accounting = await finalizeReservation(job, Boolean(job.providerInvoked), result, error);
      cachedPromptTokens = result && result.usage && Number.isSafeInteger(result.usage.cachedPromptTokens)
        ? Math.min(accounting && Number.isSafeInteger(accounting.inputTokens) ? accounting.inputTokens : 0, result.usage.cachedPromptTokens) : 0;
      const billableInputTokens = accounting && Number.isSafeInteger(accounting.inputTokens)
        ? Math.max(0, accounting.inputTokens - cachedPromptTokens) : null;
      actualTokens = accounting && accounting.usageSource === 'provider_reported' &&
        Number.isSafeInteger(billableInputTokens) && Number.isSafeInteger(accounting.outputTokens)
        ? billableInputTokens + accounting.outputTokens : null;
      if (actualTokens !== null && job.lastRateEvent) {
        // Replace the conservative pre-dispatch reservation with the exact
        // provider-reported usage. Keep the reservation when usage is unknown.
        job.lastRateEvent.tokens = actualTokens;
        if (job.lastRateAdmissionId && typeof tokenManager.settleRate === 'function') {
          await tokenManager.settleRate({ requestId: job.lastRateAdmissionId, usedTokens: actualTokens });
        }
      }
    } catch (failureError) { accountingError = failureError; }
    if (accountingError) {
      paused = true;
      diagnostic('error', 'AI_USAGE_SETTLEMENT_FAILED', { provider: job.provider, category: job.category, state: 'indeterminate', attempt: job.attempts, durationMs: Math.max(0, Math.round(job.providerMs || 0)), error: accountingError });
    }
    else diagnostic(error ? 'warn' : 'info', 'AI_REQUEST_PROVIDER_SETTLED', { provider: job.provider, category: job.category, state: job.state === 'cancelled' || job.state === 'timed_out' ? job.state : (accounting && accounting.usageSource === 'unknown' ? 'indeterminate' : (error ? 'indeterminate' : 'succeeded')), usageSource: accounting && accounting.usageSource, attempt: job.attempts, durationMs: Math.max(0, Math.round(job.providerMs || 0)), inputTokens: accounting && accounting.inputTokens, outputTokens: accounting && accounting.outputTokens,
      cachedPromptTokens: Number.isSafeInteger(cachedPromptTokens) ? cachedPromptTokens : null, rateWindowTokens: job.lastRateEvent && actualTokens !== null ? actualTokens : null,
      reservedTokens: job.reservedTokens, queueWaitMs: Math.max(0, Math.round(job.queueWaitMs || 0)), error });
    if (job.state === 'running') {
      const finalError = accountingError || error;
      const state = finalError ? 'failed' : 'succeeded'; transition(job, state); stats[state]++;
      settleCaller(job, finalError || null, result);
    }
    clearJobTimers(job); active.delete(job.id);
    const remaining = (pairCounts.get(job.pair) || 1) - 1;
    if (remaining) pairCounts.set(job.pair, remaining); else pairCounts.delete(job.pair);
    storeHistory(job); job.request = null; schedule();
  }
  function pump() {
    if (!accountingReady()) {
      if (!paused) diagnostic('error', 'AI_ACCOUNTING_DEGRADED', { state: 'degraded', pendingPersistence: pendingReservations.size + pendingSettlements });
      paused = true;
      return;
    }
    while (accepting && !paused && active.size < maxActive && queue.length) {
      const index = eligible(); if (index < 0) break;
      const [job] = queue.splice(index, 1); clearTimeout(job.queueTimer);
      const breakerWait = breakerDelay(job.provider);
      if (breakerWait > 0 || !Number.isFinite(breakerWait)) { queue.unshift(job); if (Number.isFinite(breakerWait)) armRateWake(breakerWait); break; }
      const rate = rateDelay(job);
      if (rate > 0) { queue.unshift(job); armRateWake(rate); break; }
      // Claim the single half-open probe only after all other admission checks pass.
      const breakerClaim = breakerDelay(job.provider, true);
      if (breakerClaim > 0 || !Number.isFinite(breakerClaim)) { queue.unshift(job); if (Number.isFinite(breakerClaim)) armRateWake(breakerClaim); break; }
      job.runInContext(() => {
        transition(job, 'admitted'); transition(job, 'running'); job.attempts = 0;
        job.dispatchedAt = Date.now(); job.queueWaitMs = Math.max(0, performance.now() - job.enqueuedMono); job.startedMono = performance.now();
        job.controller = new AbortController(); active.set(job.id, job); pairCounts.set(job.pair, (pairCounts.get(job.pair) || 0) + 1);
        diagnostic('info', 'AI_REQUEST_DISPATCHED', { provider: job.provider, category: job.category, state: 'running', attempt: job.attempts, activeCount: active.size, queueDepth: queue.length, reservedTokens: job.reservedTokens, queueWaitMs: Math.max(0, Math.round(job.queueWaitMs)) });
        job.executionTimer = setTimeout(() => cancel(job, 'timed_out'), executionTimeoutMs);
        void invokeWithRetry(job).then(result => finish(job, null, result), error => finish(job, error));
      });
    }
  }
  function prepare(provider, input, category) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['model', 'messages', 'tools', 'maxOutputTokens', 'temperature', 'structured'].includes(k)) ||
        typeof provider !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/u.test(provider) || typeof input.model !== 'string' || !Object.hasOwn(CATEGORIES, category)) throw failure('AI_INVALID_REQUEST', 'Invalid request metadata.');
    const limit = Object.hasOwn(modelLimits, input.model) ? modelLimits[input.model] : null;
    if (!limit) throw failure('AI_MODEL_LIMITS_REQUIRED', 'Explicit model limits are required.');
    if (!integer(input.maxOutputTokens, 1, limit.maxOutput)) throw failure('AI_OUTPUT_LIMIT', 'Invalid output token limit.');
    if (!Array.isArray(input.messages) || input.messages.length < 1 || input.messages.length > 128) throw failure('AI_INVALID_REQUEST', 'Missing or excessive messages.');
    let messages = input.messages.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
      const clean = { role: item.role, content: item.content };
      if (item.role === 'assistant' && item.tool_calls !== undefined) {
        if (!Array.isArray(item.tool_calls) || !item.tool_calls.length || item.tool_calls.length > 8) return null;
        clean.tool_calls = item.tool_calls.map(call => {
          const fn = call && call.function;
          if (!call || typeof call.id !== 'string' || !/^filbot-[1-9][0-9]*-[1-9][0-9]*$/u.test(call.id) ||
              call.type !== 'function' || !fn || typeof fn.name !== 'string' ||
              !/^[a-z][a-z0-9_]{1,63}$/u.test(fn.name) ||
              typeof fn.arguments !== 'string' || fn.arguments.length > 4096) return null;
          let args;
          try { args = JSON.parse(fn.arguments); } catch (_) { return null; }
          if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
          return { id: call.id, type: 'function', function: { name: fn.name, arguments: fn.arguments } };
        });
        if (clean.tool_calls.some(call => call === null)) return null;
      }
      if (item.role === 'tool') {
        if (typeof item.tool_call_id !== 'string' || !/^filbot-[1-9][0-9]*-[1-9][0-9]*$/u.test(item.tool_call_id) ||
            typeof item.name !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/u.test(item.name)) return null;
        clean.tool_call_id = item.tool_call_id;
        clean.name = item.name;
      }
      return clean;
    });
    if (messages.some(item => !item || !['system', 'user', 'assistant', 'tool'].includes(item.role) ||
        typeof item.content !== 'string' || item.content.length > 16000)) throw failure('AI_INVALID_REQUEST', 'Invalid message structure or provider message-size limit.');
    if (input.tools !== undefined) {
      if (!Array.isArray(input.tools) || input.tools.length > 8 || input.tools.some(tool => !tool || typeof tool !== 'object' || Array.isArray(tool))) throw failure('AI_INVALID_REQUEST', 'Invalid tool definitions.');
      let encoded;
      try { encoded = JSON.stringify(input.tools); } catch (_) { throw failure('AI_INVALID_REQUEST', 'Invalid tool definitions.'); }
      if (Buffer.byteLength(encoded) > 8000) throw failure('AI_INVALID_REQUEST', 'Tool definitions exceed the provider limit.');
    }
    const latestUser = messages.findLastIndex(item => item.role === 'user');
    if (latestUser < 0 || !messages.some(item => item.role === 'system')) throw failure('AI_INVALID_REQUEST', 'System and latest user messages are required.');
    let estimate = tokenManager.estimateInput({ provider, model: input.model, messages, tools: input.tools });
    const fits = () => estimate.inputTokens <= limit.maxInput && estimate.inputTokens + input.maxOutputTokens + (limit.margin || 0) <= limit.context;
    while (!fits()) {
      const hasToolExchange = messages.some(item => item && (
        item.role === 'tool' || (item.role === 'assistant' && Array.isArray(item.tool_calls) && item.tool_calls.length > 0)
      ));
      if (hasToolExchange) throw failure('AI_CONTEXT_LIMIT', 'Tool history cannot be safely pruned.');
      const latest = messages.findLastIndex(item => item.role === 'user');
      const index = messages.findIndex((item, i) => item.role !== 'system' && i < latest);
      if (index < 0) throw failure('AI_CONTEXT_LIMIT', 'System and latest user input do not fit.');
      if (messages[index].role === 'user') {
        const nextTurn = messages.findIndex((item, i) => i > index && i < latest && item.role === 'user');
        const end = nextTurn < 0 ? latest : nextTurn;
        for (let i = end - 1; i >= index; i--) {
          if (messages[i].role !== 'system') messages.splice(i, 1);
        }
      } else {
        messages.splice(index, 1);
      }
      estimate = tokenManager.estimateInput({ provider, model: input.model, messages, tools: input.tools });
    }
    let tools;
    if (input.tools !== undefined) {
      const encoded = JSON.stringify(input.tools);
      if (typeof encoded !== 'string' || Buffer.byteLength(encoded) > 8000) throw failure('AI_INVALID_REQUEST', 'Tool definitions are too large.');
      tools = JSON.parse(encoded);
    }
    const reservedTokens = estimate.inputTokens + input.maxOutputTokens;
    for (const scope of [configuredRates.global, configuredRates.providers[provider]].filter(Boolean)) {
      if (scope.tokensPerMinute !== null && reservedTokens > scope.tokensPerMinute) throw failure('AI_RATE_LIMIT_REQUEST_TOO_LARGE', 'This single request exceeds the configured per-minute token allowance.');
    }
    if (input.temperature !== undefined && !Number.isFinite(input.temperature)) throw failure('AI_INVALID_REQUEST', 'Invalid temperature.');
    if (input.structured !== undefined && typeof input.structured !== 'boolean') throw failure('AI_INVALID_REQUEST', 'Invalid structured flag.');
    return { messages, estimate, tools };
  }
  function submit(provider, request, { category = 'interactive_chat', signal = null } = {}) {
    if (!accountingReady()) {
      paused = true; stats.rejected++;
      const error = failure('AI_LEDGER_UNAVAILABLE', 'Durable token accounting is degraded; new AI requests are disabled.');
      diagnostic('error', 'AI_REQUEST_REJECTED', { reason: 'ledger', state: 'degraded', error });
      throw error;
    }
    if (!accepting || paused) {
      stats.rejected++;
      const error = failure('AI_ADMISSION_PAUSED', 'AI request admission is paused.');
      diagnostic('warn', 'AI_REQUEST_REJECTED', { reason: 'admission_paused', error });
      throw error;
    }
    if (signal && (typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) throw failure('AI_INVALID_REQUEST', 'Invalid cancellation signal.');
    if (signal && signal.aborted) throw failure('AI_CANCELLED', 'AI request was cancelled before admission.');
    // Keep a small, bounded slice of queue capacity available for profile
    // analysis even when interactive/background traffic fills the normal limit.
    // Profile jobs still have the ordinary per-category cap and a hard total cap.
    const profileReserve = Math.min(8, Math.max(1, Math.ceil(maxQueued / 4)));
    const profileQueued = queue.filter(item => item.category === 'profile_analysis').length;
    const nonProfileQueued = queue.length - profileQueued;
    const categoryQueued = queue.filter(item => item.category === category).length;
    const totalQueueLimit = maxQueued + profileReserve;
    const categoryFull = categoryQueued >= maxPerCategory;
    const normalQueueFull = category !== 'profile_analysis' && nonProfileQueued >= maxQueued;
    if (queue.length >= totalQueueLimit || categoryFull || normalQueueFull) {
      stats.rejected++;
      const error = failure('AI_QUEUE_FULL', 'AI request queue is full.');
      diagnostic('warn', 'AI_REQUEST_REJECTED', { reason: 'queue_full', error, queueDepth: queue.length });
      throw error;
    }
    let prepared;
    try { prepared = prepare(provider, request, category); }
    catch (error) { stats.rejected++; diagnostic('warn', 'AI_REQUEST_REJECTED', { reason: 'validation', error }); throw error; }
    const id = crypto.randomBytes(16).toString('hex');
    let reservation;
    try { reservation = tokenManager.reserve({ requestId: id, provider, model: request.model, category, inputTokens: prepared.estimate.inputTokens, outputTokens: request.maxOutputTokens }); }
    catch (error) { stats.rejected++; diagnostic('warn', 'AI_REQUEST_REJECTED', { reason: error && error.code === 'AI_BUDGET_EXCEEDED' ? 'budget' : 'ledger', error }); throw error; }
    if (reservation.warnings && reservation.warnings.length) diagnostic('warn', 'AI_TOKEN_BUDGET_WARNING', { provider, category, count: reservation.warnings.length, reservedTokens: prepared.estimate.inputTokens + request.maxOutputTokens });
    const job = { id, provider, model: request.model, category, state: 'created', createdAt: Date.now(), attempts: 0, queueWaitMs: null, providerMs: null,
      runInContext: AsyncLocalStorage.snapshot(),
      pair: provider + '\0' + request.model, request: { model: request.model, messages: prepared.messages, ...(prepared.tools === undefined ? {} : { tools: prepared.tools }), maxOutputTokens: request.maxOutputTokens, temperature: request.temperature, structured: request.structured },
      signal, settled: false, providerInvoked: false, sequence: ++seq, ready: false, estimate: prepared.estimate, reservedTokens: prepared.estimate.inputTokens + request.maxOutputTokens };
    transition(job, 'validated'); transition(job, 'queued'); job.queuedAt = Date.now(); job.enqueuedMono = performance.now(); job.deadlineAt = Date.now() + overallTimeoutMs;
    const promise = new Promise((resolve, reject) => { job.resolve = resolve; job.reject = reject; });
    queue.push(job);
    diagnostic('info', 'AI_REQUEST_QUEUED', { provider, category, state: 'queued', queueDepth: queue.length, reservedTokens: job.reservedTokens });
    job.queueTimer = setTimeout(() => cancel(job, 'timed_out'), queueTimeoutMs);
    job.overallTimer = setTimeout(() => cancel(job, 'timed_out'), overallTimeoutMs);
    if (signal) { job.abortListener = () => cancel(job); signal.addEventListener('abort', job.abortListener, { once: true }); if (signal.aborted) job.abortListener(); }
    const durable = reservation && reservation.durable ? reservation.durable : Promise.resolve();
    pendingReservations.add(job);
    Promise.resolve(durable).then(async () => {
      job.ready = true;
      if (job.cancelAfterReservation) {
        pendingSettlements++;
        try { await finalizeReservation(job, false, null, null); } catch (_) {}
        finally { pendingSettlements--; pendingReservations.delete(job); }
      } else { pendingReservations.delete(job); schedule(); }
    }, error => {
      paused = true;
      pendingReservations.delete(job);
      const index = queue.indexOf(job); if (index >= 0) queue.splice(index, 1);
      if (job.state === 'queued') { transition(job, 'rejected'); clearJobTimers(job); stats.rejected++; diagnostic('error', 'AI_REQUEST_RESERVATION_FAILED', { provider: job.provider, category: job.category, state: 'rejected', error }); settleCaller(job, error); storeHistory(job); }
      schedule();
    });
    return { requestId: id, promise };
  }
  function generate(provider, request, options = {}) { return submit(provider, request, options).promise; }
  function cancelById(id) { return cancel(queue.find(job => job.id === id) || active.get(id) || { state: 'missing' }); }
  function cancelByCategory(category) { let n = 0; for (const job of [...queue, ...active.values()]) if (job.category === category && cancel(job)) n++; return n; }
  function cancelAll() { let n = 0; for (const job of [...queue, ...active.values()]) if (cancel(job)) n++; return n; }
  function status() {
    return { accepting, paused, queued: queue.map(report), active: [...active.values()].map(report), recent: history.map(x => ({ ...x })),
      capacity: { maxQueued, maxActive, maxPerModel, maxPerCategory, queueTimeoutMs, executionTimeoutMs, overallTimeoutMs },
      configuredRateLimits: configuredRates,
      stats: { ...stats }, pendingPersistence: pendingReservations.size + pendingSettlements,
      providers: Object.fromEntries([...breakers].map(([key, value]) => [key, { ...value }])) };
  }
  function pause() { paused = true; diagnostic('warn', 'AI_REQUEST_ADMISSION_PAUSED', { state: 'paused', queueDepth: queue.length, activeCount: active.size }); }
  function resume() { if (!accepting) return false; paused = false; diagnostic('info', 'AI_REQUEST_ADMISSION_RESUMED', { state: 'ready', queueDepth: queue.length, activeCount: active.size }); schedule(); return true; }
  function close({ timeoutMs = 5000 } = {}) {
    if (!integer(timeoutMs, 1, 120000)) return Promise.reject(TypeError('Invalid AI shutdown timeout'));
    if (closePromise) return closePromise;
    accepting = false; paused = true; if (rateTimer) clearTimeout(rateTimer); rateTimer = null;
    diagnostic('warn', 'AI_REQUEST_MANAGER_CLOSING', { state: 'closing', queueDepth: queue.length, activeCount: active.size });
    cancelAll();
    closePromise = new Promise((resolve, reject) => {
      const started = performance.now();
      const tick = () => {
        if (!active.size && !pendingReservations.size && pendingSettlements === 0) { diagnostic('info', 'AI_REQUEST_MANAGER_CLOSED', { state: 'closed' }); return resolve(); }
        if (performance.now() - started >= timeoutMs) {
          const error = failure('AI_SHUTDOWN_TIMEOUT', 'Provider requests did not settle; token reservations remain conservative.');
          diagnostic('error', 'AI_REQUEST_MANAGER_CLOSE_TIMEOUT', { state: 'indeterminate', activeCount: active.size, pendingPersistence: pendingReservations.size + pendingSettlements, error });
          return reject(error);
        }
        setTimeout(tick, Math.min(10, timeoutMs));
      };
      tick();
    });
    return closePromise;
  }
  return { submit, generate, hasModel: model => typeof model === 'string' && Object.hasOwn(modelLimits, model), cancel: cancelById, cancelByCategory, cancelAll, pause, resume, status, close };
}
module.exports = { createRequestManager };
