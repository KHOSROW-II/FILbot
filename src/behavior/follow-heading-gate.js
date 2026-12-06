'use strict';

const DEFAULT_MAX_HEADING_ERROR_DEGREES = 55;
const DEFAULT_RELEASE_HEADING_ERROR_DEGREES = 35;
const DEFAULT_LOOK_FRESHNESS_MS = 300;

function shortestAngleDelta(from, to) {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

function isHeadingAligned(currentYaw, desiredYaw, maxErrorDegrees = DEFAULT_MAX_HEADING_ERROR_DEGREES) {
  if (![currentYaw, desiredYaw, maxErrorDegrees].every(Number.isFinite) || maxErrorDegrees < 0) return false;
  return Math.abs(shortestAngleDelta(currentYaw, desiredYaw)) <= maxErrorDegrees * Math.PI / 180;
}

function installFollowHeadingGate(bot, options = {}) {
  if (!bot || typeof bot.on !== 'function' || typeof bot.setControlState !== 'function') {
    throw new TypeError('FollowHeadingGate requires a Mineflayer bot');
  }
  const isEnabled = typeof options.isEnabled === 'function' ? options.isEnabled : () => true;
  const isFlightMode = typeof options.isFlightMode === 'function' ? options.isFlightMode : () => false;
  const onGate = typeof options.onGate === 'function' ? options.onGate : null;
  const maxErrorDegrees = Number.isFinite(options.maxErrorDegrees)
    ? Math.max(0, options.maxErrorDegrees) : DEFAULT_MAX_HEADING_ERROR_DEGREES;
  const releaseErrorDegrees = Number.isFinite(options.releaseErrorDegrees)
    ? Math.min(maxErrorDegrees, Math.max(0, options.releaseErrorDegrees))
    : Math.min(DEFAULT_RELEASE_HEADING_ERROR_DEGREES, Math.max(0, maxErrorDegrees - 1));
  const lookFreshnessMs = Number.isFinite(options.lookFreshnessMs)
    ? Math.max(50, options.lookFreshnessMs) : DEFAULT_LOOK_FRESHNESS_MS;

  let desiredYaw = null;
  let desiredAt = 0;
  let gated = false;
  let installed = true;

  function setDesiredYaw(yaw, now = Date.now()) {
    if (!Number.isFinite(yaw)) return false;
    desiredYaw = yaw;
    desiredAt = now;
    return true;
  }

  function emitGate(next, errorDegrees) {
    if (gated === next) return;
    gated = next;
    if (onGate) {
      try { onGate({ gated, errorDegrees, desiredYaw, maxErrorDegrees, releaseErrorDegrees }); } catch (_) {}
    }
  }

  function onPhysicsTick() {
    if (!installed) return;
    let enabled = false;
    let flight = false;
    try { enabled = Boolean(isEnabled()); } catch (_) {}
    try { flight = Boolean(isFlightMode()); } catch (_) {}
    const pathActive = Boolean(bot.pathfinder && bot.pathfinder.goal);
    const currentYaw = bot.entity && bot.entity.yaw;
    const freshLook = desiredAt > 0 && Date.now() - desiredAt <= lookFreshnessMs;

    if (!enabled || flight || !pathActive || !freshLook ||
        !Number.isFinite(currentYaw) || !Number.isFinite(desiredYaw)) {
      emitGate(false, null);
      return;
    }

    const errorDegrees = shortestAngleDelta(currentYaw, desiredYaw) * 180 / Math.PI;
    const absoluteError = Math.abs(errorDegrees);
    const activeThreshold = gated ? releaseErrorDegrees : maxErrorDegrees;
    if (absoluteError > activeThreshold) {
      // Keep the gate closed until the heading is comfortably aligned. Without
      // hysteresis, small waypoint/look changes around 55 degrees repeatedly
      // release and reapply forward movement, producing stop-start steering.
      if (bot.getControlState('forward')) {
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
      }
      if (!gated && absoluteError > maxErrorDegrees) emitGate(true, errorDegrees);
    } else {
      emitGate(false, errorDegrees);
    }
  }

  bot.on('physicsTick', onPhysicsTick);
  return {
    setDesiredYaw,
    cleanup() {
      if (!installed) return false;
      installed = false;
      bot.removeListener('physicsTick', onPhysicsTick);
      emitGate(false, null);
      return true;
    }
  };
}

module.exports = {
  DEFAULT_MAX_HEADING_ERROR_DEGREES,
  DEFAULT_RELEASE_HEADING_ERROR_DEGREES,
  shortestAngleDelta,
  isHeadingAligned,
  installFollowHeadingGate
};
