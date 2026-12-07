'use strict';

const {
  getEffectiveFlyingState,
  getServerReportedFlyingState,
  requestCreativeFlight
} = require('./creative-flight');
const { isCreativeGameMode } = require('./follow-movement');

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
  let lastRequest = null;
  let blockedRequest = null;
  let lastPermissionSnapshot = getPermissionSnapshot();

  function report(update) {
    try { onUpdate(update); } catch (_) {}
  }

  function getPermissionSnapshot() {
    return {
      creative: isCreativeGameMode(bot.game && bot.game.gameMode),
      mayFly: Boolean(bot.abilities && bot.abilities.mayFly === true)
    };
  }

  function permissionSnapshotMatches(left, right) {
    return Boolean(left && right &&
      left.creative === right.creative && left.mayFly === right.mayFly);
  }

  function isBlocked(desiredValue) {
    const desired = Boolean(desiredValue);
    if (!blockedRequest || blockedRequest.desired !== desired) return false;
    if (permissionSnapshotMatches(blockedRequest.permissionSnapshot, getPermissionSnapshot())) return true;
    blockedRequest = null;
    retryAt = 0;
    lastRequest = null;
    report({ type: 'server_flight_permission_changed', desired, pending: null });
    return false;
  }

  function request(desiredValue, now = Date.now()) {
    const desired = Boolean(desiredValue);
    if (!active) return { ok: false, ready: false, pending, reason: 'controller_closed' };
    if (!Number.isFinite(now) || now < 0) {
      return { ok: false, ready: false, pending, reason: 'invalid_time' };
    }

    const current = getEffectiveFlyingState(bot);
    const serverReported = getServerReportedFlyingState(bot);
    const hasOppositeRequest = pending !== null && pending !== desired;

    if (isBlocked(desired)) {
      return {
        ok: true,
        ready: current === desired,
        pending: null,
        flying: current,
        sent: false,
        reason: 'server_rejected_request'
      };
    }

    // The effective client state can match immediately after a valid flight
    // toggle even when the server does not echo a second abilities packet.
    // Keep movement ready in that case, but retain the request briefly so a
    // real server update can still confirm or veto the toggle.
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

        const effectiveFlying = getEffectiveFlyingState(bot);
        const reportedFlying = getServerReportedFlyingState(bot);
        if (reportedFlying === desired) {
          pending = null;
          retryAt = 0;
          lastRequest = null;
          report({
            type: 'request_superseded_state_matches',
            desired,
            flying: effectiveFlying,
            serverReportedFlying: reportedFlying,
            pending: null
          });
          return { ok: true, ready: true, pending: null, flying: effectiveFlying, sent: true };
        }

        const locallyApplied = result.appliedLocally === true || effectiveFlying === desired;
        pending = locallyApplied ? desired : null;
        retryAt = pending === null ? 0 : now + ackTimeoutMs;
        lastRequest = pending === null ? null : { desired, requestedAt: now };
        report({
          type: pending === null ? 'request_superseded_state_matches' : 'request_sent',
          desired,
          flying: effectiveFlying,
          serverReportedFlying: reportedFlying,
          pending,
          retryAt
        });
        return { ok: true, ready: locallyApplied, pending, flying: effectiveFlying, sent: true, retryAt };
      }

      if (serverReported === desired) {
        if (pending === desired) {
          report({ type: 'request_confirmed', desired, flying: current, pending: null });
        }
        pending = null;
        retryAt = 0;
        lastRequest = null;
        return { ok: true, ready: true, pending: null, flying: current, sent: false };
      }

      if (pending === desired && now >= retryAt) {
        // A serverbound abilities toggle is not guaranteed to produce an
        // abilities echo. The local toggle is already active, so do not resend
        // it just because the optional echo did not arrive before this timeout.
        pending = null;
        retryAt = 0;
        report({
          type: 'request_applied_without_server_echo',
          desired,
          flying: current,
          serverReportedFlying: serverReported,
          pending: null
        });
      }
      return { ok: true, ready: true, pending, flying: current, sent: false, retryAt };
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

    const effectiveFlying = getEffectiveFlyingState(bot);
    const reportedFlying = getServerReportedFlyingState(bot);
    const locallyApplied = result.appliedLocally === true || effectiveFlying === desired;
    if (reportedFlying === desired) {
      pending = null;
      retryAt = 0;
      lastRequest = null;
    } else {
      pending = desired;
      retryAt = now + ackTimeoutMs;
      lastRequest = { desired, requestedAt: now };
    }
    report({
      type: 'request_sent',
      desired,
      flying: effectiveFlying,
      serverReportedFlying: reportedFlying,
      locallyApplied,
      pending,
      retryAt
    });
    return { ok: true, ready: locallyApplied, pending, flying: effectiveFlying, sent: true, retryAt };
  }

  function onAbilities(abilities) {
    if (!active || !abilities || typeof abilities.flying !== 'boolean') return;

    const permissionSnapshot = getPermissionSnapshot();
    const permissionChanged = !permissionSnapshotMatches(lastPermissionSnapshot, permissionSnapshot);
    lastPermissionSnapshot = permissionSnapshot;
    if (permissionChanged) {
      const hadRequest = pending !== null || lastRequest !== null || blockedRequest !== null;
      pending = null;
      retryAt = 0;
      lastRequest = null;
      blockedRequest = null;
      if (hadRequest) {
        report({ type: 'server_flight_permission_changed', pending: null });
      }
      return;
    }

    if (blockedRequest && abilities.flying === blockedRequest.desired) {
      blockedRequest = null;
      retryAt = 0;
      report({ type: 'server_flight_state_matches_request', desired: abilities.flying, pending: null });
    }

    const requested = pending !== null
      ? pending
      : lastRequest && lastRequest.desired;
    if (requested === null || requested === undefined) return;

    const accepted = abilities.flying === requested;
    const receivedAt = Date.now();
    pending = null;
    retryAt = 0;
    lastRequest = null;
    blockedRequest = accepted ? null : { desired: requested, permissionSnapshot };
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
    isBlocked,
    cleanup() {
      if (!active) return false;
      active = false;
      bot.removeListener('abilities', onAbilities);
      pending = null;
      retryAt = 0;
      lastRequest = null;
      blockedRequest = null;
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
