'use strict';

const DEFAULT_MAX_HEADING_ERROR_DEGREES = 55;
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
      try { onGate({ gated, errorDegrees, desiredYaw, maxErrorDegrees }); } catch (_) {}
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
    if (absoluteError > maxErrorDegrees && bot.getControlState('forward')) {
      // Pathfinder requests the next waypoint heading and sets forward on the
      // same physics tick. Do not accelerate sideways while the body is still
      // rotating toward that heading; allow the normal physics turn to finish.
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      emitGate(true, errorDegrees);
    } else if (absoluteError <= maxErrorDegrees) {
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
  shortestAngleDelta,
  isHeadingAligned,
  installFollowHeadingGate
};
