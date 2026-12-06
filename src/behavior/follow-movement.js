'use strict';

const SPRINTING_FLAG = 0x08;
const CREATIVE_FLIGHT_CONFIRM_MS = 1200;
const CREATIVE_FLIGHT_ELEVATION_ENTER = 2.25;
const CREATIVE_FLIGHT_ELEVATION_EXIT = 1.25;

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

function shouldUseCreativeFlightForElevation(bot, target, currentlyFlying = false) {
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

  // Enter flight only for a meaningful vertical gap. Once flying, use a lower
  // exit threshold so small tracking fluctuations cannot toggle flight rapidly.
  const threshold = currentlyFlying
    ? CREATIVE_FLIGHT_ELEVATION_EXIT
    : CREATIVE_FLIGHT_ELEVATION_ENTER;
  return Math.abs(targetPosition.y - ownPosition.y) >= threshold;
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
  CREATIVE_FLIGHT_CONFIRM_MS,
  hasSustainedCreativeFlight
};
