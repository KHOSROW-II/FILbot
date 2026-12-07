'use strict';

const {
  getBotFlyingState,
  requestCreativeFlight
} = require('./creative-flight');

const DEFAULT_FLIGHT_ACK_TIMEOUT_MS = 2000;

function createFlightRequestController(bot, options = {}) {
  if (!bot || typeof bot.on !== 'function' || typeof bot.removeListener !== 'function') {
    throw new TypeError('A Mineflayer bot with ability events is required');
  }

  const sendRequest = typeof options.request === 'function'
    ? options.request
    : (desired, requestOptions) => requestCreativeFlight(bot, desired, requestOptions);
  const onUpdate = typeof options.onUpdate === 'function' ? options.onUpdate : () => {};
  const ackTimeoutMs = Number.isFinite(options.ackTimeoutMs)
    ? Math.max(0, options.ackTimeoutMs)
    : DEFAULT_FLIGHT_ACK_TIMEOUT_MS;

  let pending = null;
  let retryAt = 0;
  let active = true;
  let lastResponse = null;

  function report(update) {
    try { onUpdate(update); } catch (_) {}
  }

  function request(desiredValue, now = Date.now()) {
    const desired = Boolean(desiredValue);
    if (!active) return { ok: false, ready: false, pending, reason: 'controller_closed' };
    if (!Number.isFinite(now) || now < 0) {
      return { ok: false, ready: false, pending, reason: 'invalid_time' };
    }

    const current = getBotFlyingState(bot);
    const hasOppositeRequest = pending !== null && pending !== desired;

    // The authoritative state already matches the requested state. If an older
    // opposite request is pending, send this state after it to cancel that
    // request; the current server state is still safe to use for movement.
    if (current === desired) {
      if (hasOppositeRequest) {
        const result = sendRequest(desired, { force: true });
        if (!result || result.ok !== true) {
          return {
            ok: false,
            ready: false,
            pending,
            flying: current,
            sent: false,
            reason: result && result.reason ? result.reason : 'flight_request_failed',
            error: result && result.error
          };
        }
        report({ type: 'request_superseded_state_matches', desired, flying: current, pending: null });
      } else if (pending === desired) {
        report({ type: 'state_confirmed', desired, flying: current, pending: null });
      }
      pending = null;
      retryAt = 0;
      return { ok: true, ready: true, pending: null, flying: current, sent: hasOppositeRequest };
    }

    if (pending === desired && now < retryAt) {
      return { ok: true, ready: false, pending, flying: current, sent: false, retryAt };
    }
    if (!hasOppositeRequest && pending === null && now < retryAt) {
      return { ok: true, ready: false, pending: null, flying: current, sent: false, retryAt };
    }

    const result = sendRequest(desired, { force: true });
    if (!result || result.ok !== true) {
      return {
        ok: false,
        ready: false,
        pending,
        flying: current,
        sent: false,
        reason: result && result.reason ? result.reason : 'flight_request_failed',
        error: result && result.error
      };
    }

    pending = desired;
    retryAt = now + ackTimeoutMs;
    report({ type: 'request_sent', desired, flying: current, pending, retryAt });
    return { ok: true, ready: false, pending, flying: current, sent: true, retryAt };
  }

  function onAbilities(abilities) {
    if (!active || pending === null || !abilities || typeof abilities.flying !== 'boolean') return;

    const requested = pending;
    const accepted = abilities.flying === requested;
    const receivedAt = Date.now();
    pending = null;
    retryAt = accepted ? 0 : receivedAt + ackTimeoutMs;
    lastResponse = {
      requested,
      flying: abilities.flying,
      accepted,
      receivedAt
    };
    report({ type: accepted ? 'request_confirmed' : 'request_not_confirmed', ...lastResponse, pending });
  }

  bot.on('abilities', onAbilities);

  return {
    request,
    cleanup() {
      if (!active) return false;
      active = false;
      bot.removeListener('abilities', onAbilities);
      pending = null;
      retryAt = 0;
      return true;
    },
    get pending() { return pending; },
    get retryAt() { return retryAt; },
    get lastResponse() { return lastResponse && { ...lastResponse }; }
  };
}

module.exports = {
  DEFAULT_FLIGHT_ACK_TIMEOUT_MS,
  createFlightRequestController
};
