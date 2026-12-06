'use strict';

const SPRINTING_FLAG = 0x08;
const CREATIVE_FLIGHT_CONFIRM_MS = 1200;
const CREATIVE_FLIGHT_ELEVATION_ENTER = 2.25;
const CREATIVE_FLIGHT_ELEVATION_EXIT = 0.75;
const CREATIVE_FLIGHT_MIN_HOLD_MS = 1200;
const CREATIVE_FLIGHT_MAX_LOOK_PITCH_DEGREES = 60;
const CREATIVE_FLIGHT_MIN_LOOK_HORIZONTAL_DISTANCE = 1.2;

function isCreativeGameMode(gameMode) {
  return gameMode === 1 || String(gameMode ?? '').trim().toLowerCase() === 'creative';
}

function getSharedFlags(entity) {
  const metadata = entity && entity.metadata;
  let value;

  if (Array.isArray(metadata)) {
    value = metadata[0];
  } else if (metadata && typeof metadata === 'object') {
    value = metadata.shared_flags ?? metadata.flags ?? metadata[0];
  }

  if (value && typeof value === 'object') {
    value = value.value ?? value.flags;
  }

  const flags = Number(value);
  return Number.isFinite(flags) ? flags : null;
}

function isEntitySprinting(entity) {
  if (!entity) return false;
  if (typeof entity.sprinting === 'boolean') return entity.sprinting;

  const flags = getSharedFlags(entity);
  return flags !== null && (flags & SPRINTING_FLAG) !== 0;
}

function hasSustainedCreativeFlight(airborneSince, now) {
  return Number.isFinite(airborneSince) && Number.isFinite(now) &&
    airborneSince > 0 && now - airborneSince >= CREATIVE_FLIGHT_CONFIRM_MS;
}

function shouldMirrorCreativeFlight(targetFlying, enabled = true) {
  // Flight mirroring is enabled by default, but only after sustained target
  // flight has been confirmed. Setting FILBOT_ENABLE_CREATIVE_FOLLOW_FLIGHT=0
  // disables it; server-granted mayFly remains mandatory.
  return enabled !== false && targetFlying === true;
}

function shouldUseCreativeFlightForElevation(bot, target, currentlyFlying = false, now = Date.now(), lastTransitionAt = 0) {
  if (!bot || !isCreativeGameMode(bot.game && bot.game.gameMode) ||
      bot._filbotAbilitiesKnown !== true ||
      !bot.abilities || bot.abilities.mayFly !== true) {
    return false;
  }

  const ownPosition = bot.entity && bot.entity.position;
  const targetPosition = target && target.position;
  if (!ownPosition || !targetPosition ||
      ![ownPosition.x, ownPosition.y, ownPosition.z,
        targetPosition.x, targetPosition.y, targetPosition.z].every(Number.isFinite)) {
    return false;
  }

  // Hold a requested flight state briefly so position jitter does not cause
  // repeated on/off abilities packets around the elevation threshold.
  if (currentlyFlying && Number.isFinite(now) && Number.isFinite(lastTransitionAt) &&
      lastTransitionAt > 0 && now >= lastTransitionAt &&
      now - lastTransitionAt < CREATIVE_FLIGHT_MIN_HOLD_MS) {
    return true;
  }

  // Enter flight only for a meaningful vertical gap. Once flying, use a wider
  // hysteresis band so short tracking fluctuations do not toggle flight rapidly.
  const threshold = currentlyFlying
    ? CREATIVE_FLIGHT_ELEVATION_EXIT
    : CREATIVE_FLIGHT_ELEVATION_ENTER;
  return Math.abs(targetPosition.y - ownPosition.y) >= threshold;
}

function getCreativeFlightLookAngles(ownPosition, targetPosition, currentYaw) {
  if (!isFinitePosition(ownPosition) || !isFinitePosition(targetPosition) ||
      !Number.isFinite(currentYaw)) {
    throw new TypeError('Finite own/target positions and current yaw are required');
  }

  const dx = targetPosition.x - ownPosition.x;
  const dy = targetPosition.y + 1 - ownPosition.y;
  const dz = targetPosition.z - ownPosition.z;
  const horizontalDistance = Math.hypot(dx, dz);

  // When the target is almost directly above/below, horizontal yaw is
  // mathematically unstable. Keep the current yaw instead of spinning.
  const yaw = horizontalDistance > CREATIVE_FLIGHT_MIN_LOOK_HORIZONTAL_DISTANCE
    ? Math.atan2(-dx, -dz)
    : currentYaw;
  const rawPitch = Math.atan2(dy, Math.max(horizontalDistance, CREATIVE_FLIGHT_MIN_LOOK_HORIZONTAL_DISTANCE));
  const maxPitch = CREATIVE_FLIGHT_MAX_LOOK_PITCH_DEGREES * Math.PI / 180;
  const pitch = Math.max(-maxPitch, Math.min(maxPitch, rawPitch));

  return {
    yaw,
    pitch,
    horizontalDistance,
    pitchClamped: pitch !== rawPitch
  };
}

function isFinitePosition(position) {
  return Boolean(position && [position.x, position.y, position.z].every(Number.isFinite));
}

function isCreativeFlightTarget(bot, player, entity) {
  if (!isCreativeGameMode(player && player.gamemode)) return false;
  // Mineflayer exposes onGround for tracked entities. Do not mistake a player
  // standing on a slab/stair or another partial block for a flying player.
  if (entity && entity.onGround === true) return false;
  const position = entity && entity.position;
  if (!position || ![position.x, position.y, position.z].every(Number.isFinite) ||
      !bot || typeof bot.blockAt !== 'function') {
    return false;
  }

  let supportBlock;
  try {
    // Entity position is at the player's feet; a small downward offset samples
    // the block that would physically support a grounded player.
    const supportPosition = typeof position.offset === 'function'
      ? position.offset(0, -0.1, 0)
      : { x: position.x, y: position.y - 0.1, z: position.z };
    supportBlock = bot.blockAt(supportPosition);
  } catch (_) {
    return false;
  }

  // An unloaded chunk is unknown, not proof that the player is airborne.
  if (!supportBlock) return false;

  const blockName = String(supportBlock.name || '').toLowerCase();
  if (blockName.includes('water') || blockName.includes('lava') ||
      blockName.includes('bubble_column')) {
    return false;
  }

  return supportBlock.boundingBox !== 'block';
}

module.exports = {
  isCreativeGameMode,
  getSharedFlags,
  isEntitySprinting,
  isCreativeFlightTarget,
  shouldUseCreativeFlightForElevation,
  CREATIVE_FLIGHT_ELEVATION_ENTER,
  CREATIVE_FLIGHT_ELEVATION_EXIT,
  CREATIVE_FLIGHT_MIN_HOLD_MS,
  CREATIVE_FLIGHT_MAX_LOOK_PITCH_DEGREES,
  CREATIVE_FLIGHT_MIN_LOOK_HORIZONTAL_DISTANCE,
  getCreativeFlightLookAngles,
  CREATIVE_FLIGHT_CONFIRM_MS,
  hasSustainedCreativeFlight,
  shouldMirrorCreativeFlight
};
