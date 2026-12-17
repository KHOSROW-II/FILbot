'use strict';

const { parseProxyUrl } = require('./proxy-connector');
const MAX_COOLDOWN_MS = 2_147_483_647;

function normalizeWorkerProxyUrls(options = {}) {
  const supplied = Array.isArray(options.proxyUrls)
    ? options.proxyUrls
    : [options.worker1Url, options.worker2Url];
  const worker1 = String(supplied[0] || '').trim();
  const worker2 = String(supplied[1] || '').trim();
  const anyConfigured = Boolean(worker1 || worker2);

  if (anyConfigured && (!worker1 || !worker2)) {
    throw new TypeError('Reconnect workers require two proxy URLs; configure both Worker 1 and Worker 2');
  }
  if (!anyConfigured) return [];

  const first = parseProxyUrl(worker1);
  const second = parseProxyUrl(worker2);
  if (first.url === second.url ||
      (first.host.toLowerCase() === second.host.toLowerCase() && first.port === second.port)) {
    throw new TypeError('Reconnect Worker 1 and Worker 2 must use different proxy endpoints');
  }
  return [first.url, second.url];
}

function createReconnectWorkerPair(options = {}) {
  const proxyUrls = normalizeWorkerProxyUrls(options);
  const legacyProxyUrl = String(options.fallbackProxyUrl || '').trim();
  if (legacyProxyUrl) parseProxyUrl(legacyProxyUrl);
  const now = typeof options.now === 'function' ? options.now : Date.now;

  const enabled = proxyUrls.length === 2;
  const workerCount = enabled ? 2 : 1;
  const workers = Array.from({ length: workerCount }, (_, index) => ({
    id: 'worker-' + (index + 1),
    number: index + 1,
    state: 'standby',
    attempts: 0,
    blockedUntil: 0,
    lastError: null,
    lastTransitionAt: null
  }));

  let nextIndex = 0;
  let activeIndex = null;
  let pendingAttempt = null;
  let attempts = 0;
  let lastTransition = null;

  function findIndex(workerId) {
    return workers.findIndex(worker => worker.id === String(workerId || ''));
  }

  function availableIndex(at = now()) {
    for (let offset = 0; offset < workerCount; offset += 1) {
      const index = enabled ? (nextIndex + offset) % workerCount : 0;
      if (index === activeIndex || (pendingAttempt && pendingAttempt.index === index)) continue;
      if (workers[index].blockedUntil <= at) return index;
    }
    return null;
  }

  function getAvailableDelayMs() {
    const at = now();
    if (availableIndex(at) !== null) return 0;
    const remaining = workers
      .filter((worker, index) => index !== activeIndex && worker.blockedUntil > at)
      .map(worker => worker.blockedUntil - at);
    return remaining.length ? Math.min(...remaining) : 0;
  }

  function beginAttempt() {
    if (pendingAttempt) {
      throw new Error('A reconnect worker already owns a pending connection attempt');
    }
    if (activeIndex !== null) {
      throw new Error('A reconnect worker already owns an active Minecraft session');
    }
    const index = availableIndex();
    if (index === null) {
      throw new Error('All reconnect workers are cooling down for a server rate limit');
    }
    const worker = workers[index];
    worker.blockedUntil = 0;
    attempts += 1;
    worker.attempts += 1;
    worker.state = 'connecting';
    worker.lastError = null;
    worker.lastTransitionAt = new Date(now()).toISOString();
    pendingAttempt = { index, workerId: worker.id, attempt: attempts };
    lastTransition = 'attempt_started';

    return Object.freeze({
      workerId: worker.id,
      workerNumber: worker.number,
      attempt: attempts,
      paired: enabled,
      proxyUrl: enabled ? proxyUrls[index] : (legacyProxyUrl || null)
    });
  }

  function markConnected(workerId) {
    const index = findIndex(workerId);
    if (index < 0 || !pendingAttempt || pendingAttempt.index !== index) return false;
    workers[index].state = 'connected';
    workers[index].lastTransitionAt = new Date(now()).toISOString();
    workers[index].lastError = null;
    activeIndex = index;
    pendingAttempt = null;
    lastTransition = 'connected';
    return true;
  }

  function releaseWorker(index, reason, transition) {
    const worker = workers[index];
    const at = now();
    worker.state = worker.blockedUntil > at ? 'cooldown' : 'standby';
    worker.lastTransitionAt = new Date(now()).toISOString();
    worker.lastError = String(reason || 'connection ended').slice(0, 240);
    activeIndex = null;
    pendingAttempt = null;
    nextIndex = enabled ? 1 - index : 0;
    lastTransition = transition;
    return true;
  }

  function markDisconnected(workerId, reason = 'connection ended') {
    const index = findIndex(workerId);
    if (index < 0) return false;
    const ownsAttempt = pendingAttempt && pendingAttempt.index === index;
    if (activeIndex !== index && !ownsAttempt) return false;
    return releaseWorker(index, reason, 'disconnected');
  }

  function markRateLimited(workerId, delayMs, reason = 'server rate limit') {
    const index = findIndex(workerId);
    const cooldown = Number(delayMs);
    if (!Number.isSafeInteger(cooldown) || cooldown < 1 || cooldown > MAX_COOLDOWN_MS) {
      throw new RangeError('Worker cooldown must be an integer between 1 and 2147483647 milliseconds');
    }
    if (index < 0) return false;
    const ownsAttempt = pendingAttempt && pendingAttempt.index === index;
    if (activeIndex !== index && !ownsAttempt) return false;
    workers[index].blockedUntil = Math.max(workers[index].blockedUntil, now() + cooldown);
    return releaseWorker(index, reason, 'rate_limited');
  }

  function markAttemptFailed(workerId, error) {
    const detail = error && error.message ? error.message : String(error || 'connection attempt failed');
    return markDisconnected(workerId, detail);
  }

  function status() {
    const at = now();
    const next = availableIndex(at);
    return {
      enabled,
      workerCount,
      attempts,
      activeWorker: activeIndex === null ? null : workers[activeIndex].id,
      nextWorker: next === null ? null : workers[next].id,
      pendingWorker: pendingAttempt ? pendingAttempt.workerId : null,
      availableDelayMs: getAvailableDelayMs(),
      lastTransition,
      workers: workers.map(worker => ({
        id: worker.id,
        number: worker.number,
        state: worker.blockedUntil > at ? 'cooldown' : (worker.state === 'cooldown' ? 'standby' : worker.state),
        attempts: worker.attempts,
        proxyConfigured: enabled || Boolean(legacyProxyUrl),
        blockedUntil: worker.blockedUntil > at ? new Date(worker.blockedUntil).toISOString() : null,
        cooldownRemainingMs: Math.max(0, worker.blockedUntil - at),
        lastError: worker.lastError,
        lastTransitionAt: worker.lastTransitionAt
      }))
    };
  }

  return Object.freeze({
    beginAttempt,
    markConnected,
    markDisconnected,
    markRateLimited,
    markAttemptFailed,
    getAvailableDelayMs,
    status
  });
}

module.exports = { normalizeWorkerProxyUrls, createReconnectWorkerPair };
