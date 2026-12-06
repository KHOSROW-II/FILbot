'use strict';

const DEFAULT_FOLLOW_RANGE = 2.5;
const FOLLOW_HOLD_DISTANCE = 3.25;
const FOLLOW_RESUME_DISTANCE = 4;
const FOLLOW_SPRINT_START_DISTANCE = 8;
const FOLLOW_SPRINT_STOP_DISTANCE = 5.5;
const PATHFINDER_TICK_TIMEOUT_MS = 10;

function createFollowGoal(GoalFollow, entity, range = DEFAULT_FOLLOW_RANGE) {
  if (typeof GoalFollow !== 'function') throw new TypeError('GoalFollow must be a constructor');
  if (!entity || !entity.position ||
      ![entity.position.x, entity.position.y, entity.position.z].every(Number.isFinite)) {
    throw new TypeError('Follow target entity must have a finite position');
  }
  if (!Number.isFinite(range) || range < 0) {
    throw new RangeError('Follow range must be a non-negative number');
  }

  // Use the pathfinder's native GoalFollow change detection. It re-anchors
  // when the live entity moves beyond the follow radius, allowing A* to
  // recompute without keeping a stale point behind the player.
  return new GoalFollow(entity, range);
}

function shouldHoldFollowPosition(distance, currentlyHolding = false) {
  // Unknown distance is unsafe: never keep walking when target geometry is invalid.
  if (!Number.isFinite(distance) || distance < 0) return true;
  return currentlyHolding
    ? distance < FOLLOW_RESUME_DISTANCE
    : distance <= FOLLOW_HOLD_DISTANCE;
}

function shouldAllowFollowSprint(distance, currentlyAllowed = false) {
  if (!Number.isFinite(distance) || distance < 0) return false;
  return currentlyAllowed
    ? distance > FOLLOW_SPRINT_STOP_DISTANCE
    : distance >= FOLLOW_SPRINT_START_DISTANCE;
}

function configureSafeFollowMovements(movements, allowSprint = false) {
  if (!movements || typeof movements !== 'object') {
    throw new TypeError('A Pathfinder Movements instance is required');
  }

  movements.canDig = false;
  movements.canOpenDoors = false;
  movements.allow1by1towers = false;
  // Keep A* step/jump routes when a direct line is blocked. For GoalFollow's
  // live entity, allowFreeMotion uses physics.canStraightLine() before moving
  // directly toward the player, avoiding needless block-center waypointing.
  movements.allowParkour = false;
  movements.allowFreeMotion = true;
  movements.allowSprinting = Boolean(allowSprint);
  movements.scafoldingBlocks = [];
  return movements;
}

module.exports = {
  DEFAULT_FOLLOW_RANGE,
  FOLLOW_HOLD_DISTANCE,
  FOLLOW_RESUME_DISTANCE,
  FOLLOW_SPRINT_START_DISTANCE,
  FOLLOW_SPRINT_STOP_DISTANCE,
  PATHFINDER_TICK_TIMEOUT_MS,
  createFollowGoal,
  shouldHoldFollowPosition,
  shouldAllowFollowSprint,
  configureSafeFollowMovements
};
