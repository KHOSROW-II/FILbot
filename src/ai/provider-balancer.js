'use strict';

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function createProviderBalancer({ requestManager, getEndpoints, diagnostics = null, onDailyQuotaExhausted = () => {}, onDailyQuotaReset = () => {}, now = Date.now } = {}) {
  if (!requestManager || typeof requestManager.generate !== 'function' ||
      typeof requestManager.status !== 'function' || typeof getEndpoints !== 'function' ||
      (diagnostics !== null && (!diagnostics || typeof diagnostics.info !== 'function' ||
        typeof diagnostics.warn !== 'function' || typeof diagnostics.error !== 'function')) ||
      typeof onDailyQuotaExhausted !== 'function' || typeof onDailyQuotaReset !== 'function' || typeof now !== 'function') {
    throw new TypeError('Invalid AI provider balancer configuration');
  }

  const cooldowns = new Map();
  let tieCursor = 0;
  let exhaustedDay = null;
  let quotaDay = null;
  const dailyBlocked = new Map();
  const DEFAULT_COOLDOWN_MS = 15000;
  function utcDay() {
    const timestamp = now();
    if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw failure('AI_CLOCK_INVALID', 'Invalid provider-pool clock.');
    return new Date(timestamp).toISOString().slice(0, 10);
  }
  function resetDailyExhaustionIfNeeded() {
    if (quotaDay === null) return;
    const current = utcDay();
    if (current !== quotaDay) {
      const previous = quotaDay;
      quotaDay = null;
      dailyBlocked.clear();
      if (exhaustedDay !== null) {
        exhaustedDay = null;
        try { onDailyQuotaReset({ previousDay: previous, day: current }); } catch (_) {}
        emit('info', 'AI_DAILY_QUOTA_RESET', { previousDay: previous, day: current });
      }
    }
  }

  const dailyResetTimer = setInterval(() => {
    try { resetDailyExhaustionIfNeeded(); } catch (_) {}
  }, 30000);
  if (dailyResetTimer && typeof dailyResetTimer.unref === 'function') dailyResetTimer.unref();

  function emit(level, event, context) {
    try { if (diagnostics && typeof diagnostics[level] === 'function') diagnostics[level](event, context); } catch (_) {}
  }

  function endpointList() {
    const list = getEndpoints();
    if (!Array.isArray(list) || list.length > 32) throw new TypeError('AI provider pool must contain one to 32 endpoints');
    const ids = new Set();
    return list.map(endpoint => {
      if (!endpoint || typeof endpoint.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/u.test(endpoint.id) ||
          ids.has(endpoint.id) || typeof endpoint.providerType !== 'string' ||
          typeof endpoint.model !== 'string' || !endpoint.model || endpoint.model.length > 128 ||
          (endpoint.maxOutputTokens !== null && endpoint.maxOutputTokens !== undefined &&
            (!Number.isSafeInteger(endpoint.maxOutputTokens) || endpoint.maxOutputTokens < 1))) {
        throw new TypeError('Invalid AI provider pool endpoint');
      }
      ids.add(endpoint.id);
      return { id: endpoint.id, providerType: endpoint.providerType, model: endpoint.model,
        maxOutputTokens: endpoint.maxOutputTokens ?? null };
    });
  }

  function loadSnapshot(endpoint, snapshot) {
    const active = Array.isArray(snapshot.active) ? snapshot.active.filter(row => row.provider === endpoint.id).length : 0;
    const queued = Array.isArray(snapshot.queued) ? snapshot.queued.filter(row => row.provider === endpoint.id).length : 0;
    const breaker = snapshot.providers && snapshot.providers[endpoint.id] || {};
    const cooldownUntil = Math.max(cooldowns.get(endpoint.id) || 0, Number.isFinite(breaker.openUntil) ? breaker.openUntil : 0);
    const halfOpenBusy = breaker.halfOpenBusy === true;
    return { active, queued, load: active + queued, cooldownUntil,
      unavailable: cooldownUntil > now() || halfOpenBusy };
  }

  function orderEndpoints(endpoints = endpointList()) {
    if (!endpoints.length) throw failure('AI_PROVIDER_UNAVAILABLE', 'No configured AI provider endpoint is available.');
    const snapshot = requestManager.status();
    const rows = endpoints.map(endpoint => ({ endpoint, ...loadSnapshot(endpoint, snapshot) }));
    const available = rows.filter(row => !row.unavailable);
    const candidates = available.length ? available : rows;
    const start = tieCursor % candidates.length;
    tieCursor = (tieCursor + 1) % candidates.length;
    return candidates.map((row, index) => ({ ...row, tieRank: (index - start + candidates.length) % candidates.length }))
      .sort((a, b) => (available.length
        ? a.load - b.load
        : a.cooldownUntil - b.cooldownUntil || a.load - b.load) || a.tieRank - b.tieRank);
  }

  function markTransientFailure(endpoint, error) {
    if (error && typeof error.code === 'string' && error.code.startsWith('AI_') && error.code !== 'AI_PROVIDER_HTTP_ERROR') return;
    const status = Number.isInteger(error && error.status) ? error.status : null;
    const transient = status === null || status === 408 || status === 429 || (status >= 500 && status <= 599);
    if (!transient) return;
    const hinted = Number.isSafeInteger(error && error.retryAfterMs) ? error.retryAfterMs : DEFAULT_COOLDOWN_MS;
    cooldowns.set(endpoint.id, now() + Math.max(1000, Math.min(60000, hinted)));
  }

  function isDailyQuotaError(error) {
    if (error && error.code === 'AI_BUDGET_EXCEEDED') return true;
    return Boolean(error && error.status === 429 &&
      ['insufficient_quota', 'billing_hard_limit_reached', 'daily_limit_exceeded', 'quota_exceeded', 'usage_limit_exceeded']
        .includes(error.providerErrorCode));
  }

  function mayFailOver(error) {
    return Boolean(error && (
      ['AI_CONTEXT_LIMIT', 'AI_RATE_LIMIT_REQUEST_TOO_LARGE', 'AI_RATE_LIMIT_TIMEOUT', 'AI_BUDGET_EXCEEDED'].includes(error.code) ||
      error.status === 429 ||
      error.status === 502 ||
      error.status === 503
    ));
  }

  async function generate(_provider, request, options = {}) {
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      throw failure('AI_INVALID_REQUEST', 'Invalid AI generation request.');
    }
    resetDailyExhaustionIfNeeded();
    const configuredEndpoints = endpointList();
    const day = utcDay();
    const eligibleEndpoints = configuredEndpoints.filter(endpoint => dailyBlocked.get(endpoint.id) !== day);
    if (configuredEndpoints.length && !eligibleEndpoints.length) {
      if (exhaustedDay !== day) {
        exhaustedDay = day;
        try { onDailyQuotaExhausted({ day, endpointIds: configuredEndpoints.map(endpoint => endpoint.id) }); } catch (_) {}
        emit('warn', 'AI_DAILY_QUOTA_EXHAUSTED', { day, endpointCount: configuredEndpoints.length });
      }
      throw failure('AI_DAILY_QUOTA_EXHAUSTED', 'All configured AI endpoint daily budgets are exhausted.');
    }
    const ordered = orderEndpoints(eligibleEndpoints);
    let lastError = null;
    for (let index = 0; index < ordered.length; index++) {
      const row = ordered[index];
      const endpoint = row.endpoint;
      const routedRequest = { ...request, model: endpoint.model };
      if (Number.isSafeInteger(request.maxOutputTokens) && endpoint.maxOutputTokens !== null) {
        routedRequest.maxOutputTokens = Math.min(request.maxOutputTokens, endpoint.maxOutputTokens);
      }
      emit('info', 'AI_PROVIDER_POOL_SELECTED', {
        provider: endpoint.id, providerType: endpoint.providerType, model: endpoint.model,
        active: row.active, queued: row.queued, strategy: 'least_active_round_robin_tiebreak'
      });
      try {
        const result = await requestManager.generate(endpoint.id, routedRequest, options);
        cooldowns.delete(endpoint.id);
        return { ...result, provider: endpoint.id, model: result.model || endpoint.model };
      } catch (error) {
        lastError = error;
        if (isDailyQuotaError(error)) { quotaDay = day; dailyBlocked.set(endpoint.id, day); }
        markTransientFailure(endpoint, error);
        const next = ordered[index + 1];
        if (!next || !mayFailOver(error)) throw error;
        emit('warn', 'AI_PROVIDER_POOL_FAILOVER', {
          fromProvider: endpoint.id, toProvider: next.endpoint.id,
          reason: error.code || (Number.isInteger(error.status) ? 'http_' + error.status : 'provider_error')
        });
      }
    }
    if (configuredEndpoints.length > 0 && configuredEndpoints.every(endpoint => dailyBlocked.get(endpoint.id) === day)) {
      if (exhaustedDay !== day) {
        exhaustedDay = day;
        const endpointIds = configuredEndpoints.map(endpoint => endpoint.id);
        try { onDailyQuotaExhausted({ day, endpointIds }); } catch (_) {}
        emit('warn', 'AI_DAILY_QUOTA_EXHAUSTED', { day, endpointCount: endpointIds.length });
      }
      throw failure('AI_DAILY_QUOTA_EXHAUSTED', 'All configured AI endpoint daily budgets are exhausted.');
    }
    throw lastError || failure('AI_PROVIDER_UNAVAILABLE', 'No AI provider endpoint completed the request.');
  }

  function status() {
    const snapshot = requestManager.status();
    const currentTime = now();
    const endpoints = endpointList().map(endpoint => {
      const row = loadSnapshot(endpoint, snapshot);
      return { id: endpoint.id, providerType: endpoint.providerType, model: endpoint.model,
        active: row.active, queued: row.queued, cooldownUntil: row.cooldownUntil || null,
        dailyQuotaExhausted: dailyBlocked.get(endpoint.id) === utcDay(),
        available: row.cooldownUntil <= currentTime && !row.unavailable && dailyBlocked.get(endpoint.id) !== utcDay() };
    });
    return { ...snapshot, loadBalancer: {
      strategy: 'least_active_round_robin_tiebreak',
      configuredEndpoints: endpoints.length,
      dailyQuotaExhausted: exhaustedDay === utcDay(),
      dailyQuotaExhaustedDay: exhaustedDay,
      endpoints
    } };
  }

  return {
    generate,
    status,
    hasModel: model => typeof requestManager.hasModel === 'function' && requestManager.hasModel(model),
    pause: (...args) => requestManager.pause(...args),
    resume: (...args) => requestManager.resume(...args),
    cancel: (...args) => requestManager.cancel(...args),
    cancelByCategory: (...args) => requestManager.cancelByCategory(...args),
    cancelAll: (...args) => requestManager.cancelAll(...args),
    close: (...args) => { clearInterval(dailyResetTimer); return requestManager.close(...args); }
  };
}

module.exports = { createProviderBalancer };
