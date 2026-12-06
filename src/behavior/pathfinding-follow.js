'use strict';

const DEFAULT_FOLLOW_RANGE = 2.5;
const FOLLOW_HOLD_DISTANCE = 3.25;
const FOLLOW_RESUME_DISTANCE = 4;
const FOLLOW_SPRINT_START_DISTANCE = 6;
const FOLLOW_SPRINT_STOP_DISTANCE = 4.5;
const FOLLOW_CORRECTION_REPATH_COOLDOWN_MS = 1000;
const FOLLOW_CORRECTION_REPATH_MIN_DISTANCE = 0.75;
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

function setDynamicFollowGoal(pathfinder, goal) {
  if (!pathfinder || typeof pathfinder.setGoal !== 'function') {
    throw new TypeError('A Mineflayer pathfinder with setGoal() is required');
  }
  if (!goal || !goal.entity) {
    throw new TypeError('A live GoalFollow instance is required');
  }

  // GoalFollow.hasChanged() tracks the referenced entity. The pathfinder only
  // polls that change signal when setGoal(..., true) is used.
  pathfinder.setGoal(goal, true);
  return goal;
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

function shouldRepathAfterServerCorrection(options = {}) {
  const {
    followActive = false,
    flightMode = false,
    targetVisible = false,
    goalMatchesTarget = false,
    correctionDistance,
    now,
    lastRepathAt = 0,
    cooldownMs = FOLLOW_CORRECTION_REPATH_COOLDOWN_MS,
    minCorrectionDistance = FOLLOW_CORRECTION_REPATH_MIN_DISTANCE
  } = options;

  if (!followActive || flightMode || !targetVisible || !goalMatchesTarget) return false;
  if (![correctionDistance, now, lastRepathAt, cooldownMs, minCorrectionDistance].every(Number.isFinite) ||
      correctionDistance < minCorrectionDistance || now < 0 || lastRepathAt < 0 ||
      cooldownMs < 0 || minCorrectionDistance < 0 || now < lastRepathAt) {
    return false;
  }
  return now - lastRepathAt >= cooldownMs;
}

function configureSafeFollowMovements(movements, allowSprint = false) {
  if (!movements || typeof movements !== 'object') {
    throw new TypeError('A Pathfinder Movements instance is required');
  }

  movements.canDig = false;
  movements.canOpenDoors = false;
  movements.allow1by1towers = false;
  // Keep all following under the normal A* waypoint controller. Pathfinder's
  // allowFreeMotion shortcut bypasses waypoint steering and its regular goal
  // change checks while a straight line exists, making server corrections harder
  // to recover from deterministically.
  movements.allowParkour = false;
  movements.allowFreeMotion = false;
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
  FOLLOW_CORRECTION_REPATH_COOLDOWN_MS,
  FOLLOW_CORRECTION_REPATH_MIN_DISTANCE,
  PATHFINDER_TICK_TIMEOUT_MS,
  createFollowGoal,
  setDynamicFollowGoal,
  shouldHoldFollowPosition,
  shouldAllowFollowSprint,
  shouldRepathAfterServerCorrection,
  configureSafeFollowMovements
};
