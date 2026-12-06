'use strict';

const DEFAULT_FOLLOW_RANGE = 2.5;
const DEFAULT_DYNAMIC_REPLAN_DISTANCE = 4.5;
const FOLLOW_SPRINT_START_DISTANCE = 8;
const FOLLOW_SPRINT_STOP_DISTANCE = 5.5;
const PATHFINDER_TICK_TIMEOUT_MS = 10;

function getFlooredPosition(position) {
  if (!position || ![position.x, position.y, position.z].every(Number.isFinite)) {
    throw new TypeError('Follow target position must contain finite x/y/z coordinates');
  }
  return {
    x: Math.floor(position.x),
    y: Math.floor(position.y),
    z: Math.floor(position.z)
  };
}

function createDynamicFollowGoal(
  GoalFollow,
  entity,
  range = DEFAULT_FOLLOW_RANGE,
  replanDistance = DEFAULT_DYNAMIC_REPLAN_DISTANCE
) {
  if (typeof GoalFollow !== 'function') throw new TypeError('GoalFollow must be a constructor');
  if (!entity || !entity.position) {
    throw new TypeError('Follow target entity with a position is required');
  }
  const position = getFlooredPosition(entity.position);
  if (!Number.isFinite(range) || range < 0) {
    throw new RangeError('Follow range must be a non-negative number');
  }
  if (!Number.isFinite(replanDistance) || replanDistance < range) {
    throw new RangeError('Dynamic replan distance must be finite and at least the follow range');
  }

  const goal = new GoalFollow(entity, range);
  // GoalFollow's default hasChanged() threshold is its stop range. That is too
  // sensitive for a moving target: it can restart a long A* search every few
  // blocks. Keep the 2.5-block stop radius, but refresh the route only after
  // the target has moved a larger, configurable distance from the last anchor.
  goal.x = position.x;
  goal.y = position.y;
  goal.z = position.z;
  const replanDistanceSq = replanDistance * replanDistance;
  goal.hasChanged = function hasChanged() {
    const current = this.entity && this.entity.position;
    if (!current || ![current.x, current.y, current.z].every(Number.isFinite)) return false;
    const next = {
      x: Math.floor(current.x),
      y: Math.floor(current.y),
      z: Math.floor(current.z)
    };
    const dx = next.x - this.x;
    const dy = next.y - this.y;
    const dz = next.z - this.z;
    if (dx * dx + dy * dy + dz * dz <= replanDistanceSq) return false;
    this.x = next.x;
    this.y = next.y;
    this.z = next.z;
    return true;
  };

  return goal;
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
  // Use only ordinary step/jump routes for follow movement. Long gap jumps
  // are intentionally excluded from this conservative movement profile.
  movements.allowParkour = false;
  movements.allowFreeMotion = false;
  movements.allowSprinting = Boolean(allowSprint);
  movements.scafoldingBlocks = [];
  return movements;
}

module.exports = {
  DEFAULT_FOLLOW_RANGE,
  DEFAULT_DYNAMIC_REPLAN_DISTANCE,
  FOLLOW_SPRINT_START_DISTANCE,
  FOLLOW_SPRINT_STOP_DISTANCE,
  PATHFINDER_TICK_TIMEOUT_MS,
  getFlooredPosition,
  createDynamicFollowGoal,
  shouldAllowFollowSprint,
  configureSafeFollowMovements
};
