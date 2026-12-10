'use strict';

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function createProviderBalancer({ requestManager, getEndpoints, diagnostics = null } = {}) {
  if (!requestManager || typeof requestManager.generate !== 'function' ||
      typeof requestManager.status !== 'function' || typeof getEndpoints !== 'function' ||
      (diagnostics !== null && (!diagnostics || typeof diagnostics.info !== 'function' ||
        typeof diagnostics.warn !== 'function' || typeof diagnostics.error !== 'function'))) {
    throw new TypeError('Invalid AI provider balancer configuration');
  }

  const cooldowns = new Map();
  let tieCursor = 0;
  const DEFAULT_COOLDOWN_MS = 15000;

  function emit(level, event, context) {
    try { if (diagnostics && typeof diagnostics[level] === 'function') diagnostics[level](event, context); } catch (_) {}
  }

  function endpointList() {
    const list = getEndpoints();
    if (!Array.isArray(list) || list.length > 2) throw new TypeError('AI provider pool must contain one or two endpoints');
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
      unavailable: cooldownUntil > Date.now() || halfOpenBusy };
  }

  function orderEndpoints() {
    const endpoints = endpointList();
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
    if (error && typeof error.code === 'string' && error.code.startsWith('AI_')) return;
    const status = Number.isInteger(error && error.status) ? error.status : null;
    const transient = status === null || status === 408 || status === 429 || (status >= 500 && status <= 599);
    if (!transient) return;
    const hinted = Number.isSafeInteger(error && error.retryAfterMs) ? error.retryAfterMs : DEFAULT_COOLDOWN_MS;
    cooldowns.set(endpoint.id, Date.now() + Math.max(1000, Math.min(60000, hinted)));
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
    const ordered = orderEndpoints();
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
        markTransientFailure(endpoint, error);
        const next = ordered[index + 1];
        if (!next || !mayFailOver(error)) throw error;
        emit('warn', 'AI_PROVIDER_POOL_FAILOVER', {
          fromProvider: endpoint.id, toProvider: next.endpoint.id,
          reason: error.code || (Number.isInteger(error.status) ? 'http_' + error.status : 'provider_error')
        });
      }
    }
    throw lastError || failure('AI_PROVIDER_UNAVAILABLE', 'No AI provider endpoint completed the request.');
  }

  function status() {
    const snapshot = requestManager.status();
    const now = Date.now();
    const endpoints = endpointList().map(endpoint => {
      const row = loadSnapshot(endpoint, snapshot);
      return { id: endpoint.id, providerType: endpoint.providerType, model: endpoint.model,
        active: row.active, queued: row.queued, cooldownUntil: row.cooldownUntil || null,
        available: row.cooldownUntil <= now && !row.unavailable };
    });
    return { ...snapshot, loadBalancer: {
      strategy: 'least_active_round_robin_tiebreak',
      configuredEndpoints: endpoints.length,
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
    close: (...args) => requestManager.close(...args)
  };
}

module.exports = { createProviderBalancer };
