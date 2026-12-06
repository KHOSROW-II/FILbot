'use strict';

const DEFAULT_FOLLOW_RANGE = 2.5;
const DEFAULT_REPLAN_DISTANCE = 1.5;
const DEFAULT_REPLAN_INTERVAL_MS = 450;
const PATHFINDER_TICK_TIMEOUT_MS = 10;

function createFollowGoal(GoalNear, position, range = DEFAULT_FOLLOW_RANGE) {
  if (typeof GoalNear !== 'function') throw new TypeError('GoalNear must be a constructor');
  if (!position || ![position.x, position.y, position.z].every(Number.isFinite)) {
    throw new TypeError('Follow target position must contain finite x/y/z coordinates');
  }
  if (!Number.isFinite(range) || range < 0) throw new RangeError('Follow range must be a non-negative number');

  return new GoalNear(
    Math.floor(position.x),
    Math.floor(position.y),
    Math.floor(position.z),
    range
  );
}

function shouldRefreshFollowGoal(previousPosition, currentPosition, lastGoalAt, now, options = {}) {
  if (!previousPosition) return true;
  if (!currentPosition ||
      ![previousPosition.x, previousPosition.y, previousPosition.z,
        currentPosition.x, currentPosition.y, currentPosition.z].every(Number.isFinite)) {
    return false;
  }

  const minIntervalMs = Number.isFinite(options.minIntervalMs)
    ? Math.max(0, options.minIntervalMs)
    : DEFAULT_REPLAN_INTERVAL_MS;
  if (now - (Number(lastGoalAt) || 0) < minIntervalMs) return false;

  const minDistance = Number.isFinite(options.minDistance)
    ? Math.max(0, options.minDistance)
    : DEFAULT_REPLAN_DISTANCE;
  const dx = currentPosition.x - previousPosition.x;
  const dy = currentPosition.y - previousPosition.y;
  const dz = currentPosition.z - previousPosition.z;
  return dx * dx + dy * dy + dz * dz >= minDistance * minDistance;
}

function configureSafeFollowMovements(movements, targetSprinting = false) {
  if (!movements || typeof movements !== 'object') {
    throw new TypeError('A Pathfinder Movements instance is required');
  }

  movements.canDig = false;
  movements.canOpenDoors = false;
  movements.allow1by1towers = false;
  // Use only ordinary step/jump routes for follow movement. Long gap jumps
  // are intentionally excluded from this conservative movement profile.
  movements.allowParkour = false;
  movements.allowFreeMotion = false;
  movements.allowSprinting = Boolean(targetSprinting);
  movements.scafoldingBlocks = [];
  return movements;
}

module.exports = {
  DEFAULT_FOLLOW_RANGE,
  DEFAULT_REPLAN_DISTANCE,
  DEFAULT_REPLAN_INTERVAL_MS,
  PATHFINDER_TICK_TIMEOUT_MS,
  createFollowGoal,
  shouldRefreshFollowGoal,
  configureSafeFollowMovements
};
