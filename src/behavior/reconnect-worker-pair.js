'use strict';

const { parseProxyUrl } = require('./proxy-connector');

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

  const enabled = proxyUrls.length === 2;
  const workerCount = enabled ? 2 : 1;
  const workers = Array.from({ length: workerCount }, (_, index) => ({
    id: 'worker-' + (index + 1),
    number: index + 1,
    state: 'standby',
    attempts: 0,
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

  function beginAttempt() {
    if (pendingAttempt) {
      throw new Error('A reconnect worker already owns a pending connection attempt');
    }
    if (activeIndex !== null) {
      throw new Error('A reconnect worker already owns an active Minecraft session');
    }
    const index = enabled ? nextIndex : 0;
    const worker = workers[index];
    attempts += 1;
    worker.attempts += 1;
    worker.state = 'connecting';
    worker.lastError = null;
    worker.lastTransitionAt = new Date().toISOString();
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
    workers[index].lastTransitionAt = new Date().toISOString();
    workers[index].lastError = null;
    activeIndex = index;
    pendingAttempt = null;
    lastTransition = 'connected';
    return true;
  }

  function markDisconnected(workerId, reason = 'connection ended') {
    const index = findIndex(workerId);
    if (index < 0) return false;
    const ownsAttempt = pendingAttempt && pendingAttempt.index === index;
    if (activeIndex !== index && !ownsAttempt) return false;

    workers[index].state = 'standby';
    workers[index].lastTransitionAt = new Date().toISOString();
    workers[index].lastError = String(reason || 'connection ended').slice(0, 240);
    activeIndex = null;
    pendingAttempt = null;
    nextIndex = enabled ? 1 - index : 0;
    lastTransition = 'disconnected';
    return true;
  }

  function markAttemptFailed(workerId, error) {
    const detail = error && error.message ? error.message : String(error || 'connection attempt failed');
    return markDisconnected(workerId, detail);
  }

  function status() {
    return {
      enabled,
      workerCount,
      attempts,
      activeWorker: activeIndex === null ? null : workers[activeIndex].id,
      nextWorker: workers[nextIndex].id,
      pendingWorker: pendingAttempt ? pendingAttempt.workerId : null,
      lastTransition,
      workers: workers.map(worker => ({
        id: worker.id,
        number: worker.number,
        state: worker.state,
        attempts: worker.attempts,
        proxyConfigured: enabled || Boolean(legacyProxyUrl),
        lastError: worker.lastError,
        lastTransitionAt: worker.lastTransitionAt
      }))
    };
  }

  return Object.freeze({
    beginAttempt,
    markConnected,
    markDisconnected,
    markAttemptFailed,
    status
  });
}

module.exports = { normalizeWorkerProxyUrls, createReconnectWorkerPair };
