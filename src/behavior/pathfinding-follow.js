'use strict';

const FOLLOW_HOLD_DISTANCE = 3.25;
const FOLLOW_RESUME_DISTANCE = 4.75;
// GoalFollow checks floored block coordinates, while the proximity controller
// checks exact entity coordinates. Keep A*'s radius significantly smaller so
// floor rounding cannot report "arrived" while the bot is still outside its
// real follow/hold distance.
const DEFAULT_FOLLOW_RANGE = 1.5;
const FOLLOW_SPRINT_START_DISTANCE = 6;
const FOLLOW_SPRINT_STOP_DISTANCE = 4.5;
const FOLLOW_CORRECTION_REPATH_COOLDOWN_MS = 1000;
const FOLLOW_CORRECTION_REPATH_MIN_DISTANCE = 0.75;
// Treat three server corrections in one second as a burst, rather than
// repeatedly rebuilding the route for each individually small correction.
const FOLLOW_CORRECTION_BURST_WINDOW_MS = 1000;
const FOLLOW_CORRECTION_BURST_COUNT = 3;
const PATHFINDER_TICK_TIMEOUT_MS = 10;
const FOLLOW_STALL_WINDOW_MS = 1200;
const FOLLOW_STALL_MIN_DISTANCE_GAIN = 1.5;
const FOLLOW_STALL_MAX_BOT_DISPLACEMENT = 0.75;
const FOLLOW_STALL_REPATH_COOLDOWN_MS = 2000;
// Confirm proximity state changes across several follow-loop updates. This
// filters one-off position corrections without changing the distance policy.
const FOLLOW_PROXIMITY_CONFIRM_MS = 300;
// Mineflayer's velocity field can be stale for remote entities. Use position
// samples instead, and only treat at least half a block of radial movement in
// half a second as intentional target recession.
const FOLLOW_TARGET_MOTION_WINDOW_MS = 500;
const FOLLOW_TARGET_RECEDING_DISTANCE = 0.5;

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

function shouldHoldFollowPosition(distance, currentlyHolding = false, targetReceding = false) {
  // Unknown distance is unsafe: never keep walking when target geometry is invalid.
  if (!Number.isFinite(distance) || distance < 0) return true;
  // Do not stop a live chase just because the bot briefly enters the hold band
  // while the target is moving away. If already holding, rejoin that chase
  // before the target gets all the way to the normal resume threshold.
  if (targetReceding) return false;
  return currentlyHolding
    ? distance < FOLLOW_RESUME_DISTANCE
    : distance <= FOLLOW_HOLD_DISTANCE;
}

function copyPosition(position) {
  if (!position || ![position.x, position.y, position.z].every(Number.isFinite)) return null;
  return { x: position.x, y: position.y, z: position.z };
}

function createFollowProximityController(options = {}) {
  const {
    confirmMs = FOLLOW_PROXIMITY_CONFIRM_MS,
    targetMotionWindowMs = FOLLOW_TARGET_MOTION_WINDOW_MS,
    targetRecedingDistance = FOLLOW_TARGET_RECEDING_DISTANCE
  } = options;
  if (![confirmMs, targetMotionWindowMs, targetRecedingDistance].every(Number.isFinite) ||
      confirmMs < 0 || targetMotionWindowMs <= 0 || targetRecedingDistance < 0) {
    throw new RangeError('Follow proximity timing and movement thresholds must be valid non-negative numbers');
  }

  let paused = false;
  let pendingPaused = null;
  let pendingSince = null;
  let targetMotionSample = null;
  let targetReceding = false;

  function sampleTargetRecession(targetPosition, botPosition, now) {
    const target = copyPosition(targetPosition);
    const bot = copyPosition(botPosition);
    if (!target || !bot) {
      targetMotionSample = null;
      targetReceding = false;
      return false;
    }

    if (!targetMotionSample || now < targetMotionSample.at) {
      targetMotionSample = { position: target, at: now };
      targetReceding = false;
      return false;
    }

    if (now - targetMotionSample.at < targetMotionWindowMs) return targetReceding;

    const delta = {
      x: target.x - targetMotionSample.position.x,
      y: target.y - targetMotionSample.position.y,
      z: target.z - targetMotionSample.position.z
    };
    const fromBot = { x: target.x - bot.x, y: target.y - bot.y, z: target.z - bot.z };
    const distance = Math.hypot(fromBot.x, fromBot.y, fromBot.z);
    const radialDisplacement = distance > 0
      ? (delta.x * fromBot.x + delta.y * fromBot.y + delta.z * fromBot.z) / distance
      : 0;

    targetReceding = radialDisplacement >= targetRecedingDistance;
    targetMotionSample = { position: target, at: now };
    return targetReceding;
  }

  function update({ distance, now, botPosition, targetPosition } = {}) {
    if (!Number.isFinite(now) || now < 0) {
      return { paused, changed: false, targetReceding, reason: null, pendingMs: 0 };
    }

    const receding = sampleTargetRecession(targetPosition, botPosition, now);
    if (!Number.isFinite(distance) || distance < 0) {
      const changed = !paused;
      paused = true;
      pendingPaused = null;
      pendingSince = null;
      return {
        paused,
        changed,
        targetReceding: receding,
        reason: changed ? 'invalid_distance' : null,
        pendingMs: 0
      };
    }

    const desiredPaused = shouldHoldFollowPosition(distance, paused, receding);
    if (desiredPaused === paused) {
      pendingPaused = null;
      pendingSince = null;
      return { paused, changed: false, targetReceding: receding, reason: null, pendingMs: 0 };
    }

    if (pendingPaused !== desiredPaused) {
      pendingPaused = desiredPaused;
      pendingSince = now;
    }

    const pendingMs = Math.max(0, now - pendingSince);
    if (pendingMs < confirmMs) {
      return { paused, changed: false, targetReceding: receding, reason: null, pendingMs };
    }

    paused = desiredPaused;
    pendingPaused = null;
    pendingSince = null;
    return {
      paused,
      changed: true,
      targetReceding: receding,
      reason: paused
        ? 'within_hold_distance'
        : receding && distance < FOLLOW_RESUME_DISTANCE
          ? 'target_receding'
          : 'outside_resume_distance',
      pendingMs
    };
  }

  function reset(initialPaused = false) {
    paused = Boolean(initialPaused);
    pendingPaused = null;
    pendingSince = null;
    targetMotionSample = null;
    targetReceding = false;
  }

  return {
    get paused() { return paused; },
    update,
    reset
  };
}

function shouldAllowFollowSprint(distance, currentlyAllowed = false) {
  if (!Number.isFinite(distance) || distance < 0) return false;
  // Ground follow must not mirror the target's sprint flag: doing so starts
  // sprinting at close range and causes avoidable overshoot/stop-start cycles.
  // Sprint is enabled only when the measured gap crosses the distance hysteresis.
  return currentlyAllowed
    ? distance > FOLLOW_SPRINT_STOP_DISTANCE
    : distance >= FOLLOW_SPRINT_START_DISTANCE;
}

function shouldRepathAfterFollowStall(options = {}) {
  const {
    followActive = false,
    flightMode = false,
    targetVisible = false,
    proximityPaused = false,
    serverCorrectionBurst = false,
    elapsedMs,
    distanceGain,
    botDisplacement,
    now,
    lastRepathAt = 0,
    windowMs = FOLLOW_STALL_WINDOW_MS,
    minDistanceGain = FOLLOW_STALL_MIN_DISTANCE_GAIN,
    maxBotDisplacement = FOLLOW_STALL_MAX_BOT_DISPLACEMENT,
    cooldownMs = FOLLOW_STALL_REPATH_COOLDOWN_MS
  } = options;

  if (!followActive || flightMode || !targetVisible || proximityPaused || serverCorrectionBurst) return false;
  if (![elapsedMs, distanceGain, botDisplacement, now, lastRepathAt,
    windowMs, minDistanceGain, maxBotDisplacement, cooldownMs].every(Number.isFinite)) return false;
  if (elapsedMs < windowMs || distanceGain < minDistanceGain ||
      botDisplacement > maxBotDisplacement || now < lastRepathAt ||
      lastRepathAt < 0 || windowMs < 0 || minDistanceGain < 0 ||
      maxBotDisplacement < 0 || cooldownMs < 0) return false;
  return now - lastRepathAt >= cooldownMs;
}

function createFollowCorrectionBurstTracker(options = {}) {
  const {
    windowMs = FOLLOW_CORRECTION_BURST_WINDOW_MS,
    burstCount = FOLLOW_CORRECTION_BURST_COUNT
  } = options;
  if (!Number.isFinite(windowMs) || windowMs <= 0 ||
      !Number.isInteger(burstCount) || burstCount < 2) {
    throw new RangeError('Correction burst window and count must be positive');
  }

  let samples = [];
  let lastCorrectionAt = null;
  let burstActive = false;

  function clear() {
    samples = [];
    lastCorrectionAt = null;
    burstActive = false;
  }

  function expire(now) {
    if (lastCorrectionAt !== null && (now < lastCorrectionAt || now - lastCorrectionAt > windowMs)) {
      clear();
    }
  }

  function record(correctionDistance, now) {
    if (!Number.isFinite(correctionDistance) || correctionDistance < 0 ||
        !Number.isFinite(now) || now < 0) {
      return { burstStarted: false, active: burstActive, count: samples.length, cumulativeDistance: 0 };
    }

    expire(now);
    const cutoff = now - windowMs;
    samples = samples.filter(sample => sample.at >= cutoff);
    samples.push({ distance: correctionDistance, at: now });
    lastCorrectionAt = now;

    let burstStarted = false;
    if (!burstActive && samples.length >= burstCount) {
      burstActive = true;
      burstStarted = true;
    }

    return {
      burstStarted,
      active: burstActive,
      count: samples.length,
      cumulativeDistance: samples.reduce((sum, sample) => sum + sample.distance, 0)
    };
  }

  function isActive(now) {
    if (!Number.isFinite(now) || now < 0) return false;
    expire(now);
    return burstActive;
  }

  return { record, isActive, reset: clear };
}

function shouldRepathAfterServerCorrection(options = {}) {
  const {
    followActive = false,
    flightMode = false,
    targetVisible = false,
    goalMatchesTarget = false,
    proximityPaused = false,
    correctionBurst = false,
    correctionDistance,
    now,
    lastRepathAt = 0,
    cooldownMs = FOLLOW_CORRECTION_REPATH_COOLDOWN_MS,
    minCorrectionDistance = FOLLOW_CORRECTION_REPATH_MIN_DISTANCE
  } = options;

  if (!followActive || flightMode || !targetVisible || !goalMatchesTarget || proximityPaused) return false;
  if (![correctionDistance, now, lastRepathAt, cooldownMs, minCorrectionDistance].every(Number.isFinite) ||
      correctionDistance < 0 || now < 0 || lastRepathAt < 0 ||
      cooldownMs < 0 || minCorrectionDistance < 0 || now < lastRepathAt ||
      (correctionDistance < minCorrectionDistance && !correctionBurst)) {
    return false;
  }
  return now - lastRepathAt >= cooldownMs;
}

function configureSafeFollowMovements(movements, allowSprint = false) {
  if (!movements || typeof movements !== 'object') {
    throw new TypeError('A Pathfinder Movements instance is required');
  }

  movements.canDig = false;
  // Opening ordinary doors is a vanilla interaction and avoids treating every
  // doorway as an impassable wall. Iron doors still remain unavailable.
  movements.canOpenDoors = true;
  movements.allow1by1towers = false;
  // Keep all following under the normal A* waypoint controller. Pathfinder's
  // allowFreeMotion shortcut bypasses waypoint steering and its regular goal
  // change checks while a straight line exists, making server corrections harder
  // to recover from deterministically.
  // Permit bounded vanilla jumps across small gaps; block breaking, towers,
  // scaffolding and free-motion shortcuts remain disabled.
  movements.allowParkour = true;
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
  FOLLOW_CORRECTION_BURST_WINDOW_MS,
  FOLLOW_CORRECTION_BURST_COUNT,
  FOLLOW_PROXIMITY_CONFIRM_MS,
  FOLLOW_TARGET_MOTION_WINDOW_MS,
  FOLLOW_TARGET_RECEDING_DISTANCE,
  PATHFINDER_TICK_TIMEOUT_MS,
  FOLLOW_STALL_WINDOW_MS,
  FOLLOW_STALL_MIN_DISTANCE_GAIN,
  FOLLOW_STALL_MAX_BOT_DISPLACEMENT,
  FOLLOW_STALL_REPATH_COOLDOWN_MS,
  createFollowGoal,
  setDynamicFollowGoal,
  shouldHoldFollowPosition,
  createFollowProximityController,
  shouldAllowFollowSprint,
  shouldRepathAfterFollowStall,
  createFollowCorrectionBurstTracker,
  shouldRepathAfterServerCorrection,
  configureSafeFollowMovements
};
