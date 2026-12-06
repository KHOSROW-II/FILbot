'use strict';

const SPRINTING_FLAG = 0x08;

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

function isCreativeFlightTarget(bot, player, entity) {
  if (!isCreativeGameMode(player && player.gamemode)) return false;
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

function canBotUseCreativeFlight(bot) {
  if (!bot) return false;
  return isCreativeGameMode(bot.game && bot.game.gameMode) ||
    Boolean(bot.abilities && bot.abilities.mayFly === true);
}

function getFollowStep(current, target, maxStep, stopDistance = 2.5) {
  if (!current || !target ||
      ![current.x, current.y, current.z, target.x, target.y, target.z].every(Number.isFinite)) {
    return null;
  }

  const dx = target.x - current.x;
  const dy = target.y - current.y;
  const dz = target.z - current.z;
  const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (distance <= stopDistance) return null;

  const limit = Number(maxStep);
  if (!Number.isFinite(limit) || limit <= 0) return null;
  const stepLength = Math.min(limit, distance - stopDistance);
  const scale = stepLength / distance;

  return {
    x: current.x + dx * scale,
    y: current.y + dy * scale,
    z: current.z + dz * scale
  };
}

function canOccupyFollowStep(bot, position) {
  if (!bot || typeof bot.blockAt !== 'function' || !position) return false;

  const origin = bot.entity && bot.entity.position;
  for (const height of [0.1, 1.5]) {
    let block;
    try {
      const samplePosition = origin && typeof origin.offset === 'function'
        ? origin.offset(position.x - origin.x, position.y - origin.y + height, position.z - origin.z)
        : { x: position.x, y: position.y + height, z: position.z };
      block = bot.blockAt(samplePosition);
    } catch (_) {
      return false;
    }
    if (!block || block.boundingBox === 'block') return false;
  }

  return true;
}

module.exports = {
  isCreativeGameMode,
  getSharedFlags,
  isEntitySprinting,
  isCreativeFlightTarget,
  canBotUseCreativeFlight,
  getFollowStep,
  canOccupyFollowStep
};
