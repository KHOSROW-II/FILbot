'use strict';

const PHYSICS_TICK_SECONDS = 0.05;
const TWO_PI = Math.PI * 2;

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

function shortestAngleDelta(from, to) {
  const difference = (to - from) % TWO_PI;
  return Math.atan2(Math.sin(difference), Math.cos(difference));
}

function limitLookRotation(currentYaw, currentPitch, targetYaw, targetPitch, maxYawStep, maxPitchStep) {
  const values = [currentYaw, currentPitch, targetYaw, targetPitch, maxYawStep, maxPitchStep];
  if (!values.every(Number.isFinite) || maxYawStep < 0 || maxPitchStep < 0) {
    throw new TypeError('Look rotation values and step limits must be finite and non-negative');
  }

  const yawDelta = shortestAngleDelta(currentYaw, targetYaw);
  const pitchDelta = targetPitch - currentPitch;

  return {
    yaw: currentYaw + clamp(yawDelta, -maxYawStep, maxYawStep),
    pitch: currentPitch + clamp(pitchDelta, -maxPitchStep, maxPitchStep)
  };
}

function installFollowLookSmoothing(bot, options = {}) {
  if (!bot || typeof bot.look !== 'function') {
    throw new TypeError('A Mineflayer bot with look() is required');
  }

  const isEnabled = typeof options.isEnabled === 'function'
    ? options.isEnabled : () => true;
  const onLook = typeof options.onLook === 'function' ? options.onLook : null;
  const originalLook = bot.look;
  let installed = true;

  const wrappedLook = function(yaw, pitch, force) {
    let enabled = false;
    try {
      enabled = Boolean(isEnabled());
    } catch (_) {}

    const entity = bot.entity;
    const physics = bot.physics;
    const current = entity && Number.isFinite(entity.yaw) && Number.isFinite(entity.pitch)
      ? { yaw: entity.yaw, pitch: entity.pitch }
      : null;
    const reportLook = details => {
      if (!enabled || !onLook) return;
      try {
        onLook({
          requested: { yaw, pitch }, current, ...details,
          actual: entity && Number.isFinite(entity.yaw) && Number.isFinite(entity.pitch)
            ? { yaw: entity.yaw, pitch: entity.pitch } : null
        });
      } catch (_) {}
    };
    const yawSpeed = physics && Number(physics.yawSpeed);
    const pitchSpeed = physics && Number(physics.pitchSpeed);
    if (!enabled || !entity ||
        !Number.isFinite(entity.yaw) || !Number.isFinite(entity.pitch) ||
        !Number.isFinite(yaw) || !Number.isFinite(pitch) ||
        !Number.isFinite(yawSpeed) || yawSpeed <= 0 ||
        !Number.isFinite(pitchSpeed) || pitchSpeed <= 0) {
      const result = originalLook.call(this, yaw, pitch, force);
      reportLook({ limited: false, fallback: true, forceRequested: Boolean(force),
        forceApplied: Boolean(force), maxYawStep: null, maxPitchStep: null });
      return result;
    }

    // Match Mineflayer physics.updatePosition(): it can advance the networked
    // yaw/pitch by at most speed * 50ms per physics tick. Advancing the local
    // entity orientation by the same bound keeps simulated movement aligned
    // with the orientation sent in that tick's movement packet.
    const limited = limitLookRotation(
      entity.yaw,
      entity.pitch,
      yaw,
      pitch,
      yawSpeed * PHYSICS_TICK_SECONDS,
      pitchSpeed * PHYSICS_TICK_SECONDS
    );

    // A forced look would bypass Mineflayer's normal tick-based rotation
    // handling. During follow, always use the normal physics-driven path.
    const result = originalLook.call(this, limited.yaw, limited.pitch, false);
    reportLook({ limited: true, fallback: false, proposed: limited,
      forceRequested: Boolean(force), forceApplied: false,
      maxYawStep: yawSpeed * PHYSICS_TICK_SECONDS,
      maxPitchStep: pitchSpeed * PHYSICS_TICK_SECONDS });
    return result;
  };

  bot.look = wrappedLook;

  return {
    enabled: true,
    cleanup() {
      if (!installed) return false;
      installed = false;
      if (bot.look === wrappedLook) bot.look = originalLook;
      return true;
    }
  };
}

module.exports = {
  PHYSICS_TICK_SECONDS,
  shortestAngleDelta,
  limitLookRotation,
  installFollowLookSmoothing
};
