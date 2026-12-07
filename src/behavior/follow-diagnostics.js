'use strict';

const CONTROL_NAMES = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'];

function safeVector(value) {
  if (!value || ![value.x, value.y, value.z].every(Number.isFinite)) return null;
  return { x: value.x, y: value.y, z: value.z };
}

function safeNumber(value) {
  return Number.isFinite(value) ? value : null;
}

function safeYaw(yaw) {
  if (!Number.isFinite(yaw)) return null;
  return {
    radians: yaw,
    degrees: yaw * (180 / Math.PI)
  };
}

function snapshotControls(bot) {
  const controls = {};
  for (const name of CONTROL_NAMES) {
    try {
      controls[name] = Boolean(bot.getControlState(name));
    } catch (_) {
      controls[name] = null;
    }
  }
  return controls;
}

function createFollowDiagnosticsSnapshot(options = {}) {
  const {
    bot,
    followUsername,
    followFlightMode = false,
    followFlightPending = null,
    movement = null,
    pathStatus = null,
    lastGoalPosition = null,
    lastGoalAt = 0,
    now = Date.now(),
    isTargetSprinting = () => false
  } = options;

  if (!bot || !bot.entity || !followUsername) return null;

  const ownEntity = bot.entity;
  const targetPlayer = bot.players && bot.players[followUsername];
  const targetEntity = targetPlayer && targetPlayer.entity;
  const ownPosition = safeVector(ownEntity.position);
  const ownVelocity = safeVector(ownEntity.velocity);
  const targetPosition = safeVector(targetEntity && targetEntity.position);
  let distance = null;
  if (ownPosition && targetPosition) {
    distance = Math.hypot(
      targetPosition.x - ownPosition.x,
      targetPosition.y - ownPosition.y,
      targetPosition.z - ownPosition.z
    );
  }

  const goal = bot.pathfinder && bot.pathfinder.goal;
  const safeGoal = goal &&
    [goal.x, goal.y, goal.z].every(Number.isFinite)
    ? {
        x: goal.x,
        y: goal.y,
        z: goal.z,
        rangeSq: safeNumber(goal.rangeSq)
      }
    : null;

  let targetSprinting = null;
  if (targetEntity) {
    try { targetSprinting = Boolean(isTargetSprinting(targetEntity)); } catch (_) {}
  }

  const mode = followFlightPending !== null
    ? 'flight_transition_pending'
    : followFlightMode
      ? 'creative_flight'
      : 'ground_pathfinding';

  return {
    active: true,
    target: {
      username: followUsername,
      entityId: targetEntity && Number.isInteger(targetEntity.id) ? targetEntity.id : null,
      position: targetPosition,
      velocity: safeVector(targetEntity && targetEntity.velocity),
      yaw: safeYaw(targetEntity && targetEntity.yaw),
      onGround: null,
      onGroundField: targetEntity && typeof targetEntity.onGround === 'boolean' ? targetEntity.onGround : null,
      groundStateReliable: false,
      gameMode: targetPlayer && targetPlayer.gamemode !== undefined ? targetPlayer.gamemode : null,
      sprinting: targetSprinting,
      distance
    },
    bot: {
      entityId: Number.isInteger(ownEntity.id) ? ownEntity.id : null,
      position: ownPosition,
      velocity: ownVelocity,
      yaw: safeYaw(ownEntity.yaw),
      pitch: safeNumber(ownEntity.pitch),
      onGround: typeof ownEntity.onGround === 'boolean' ? ownEntity.onGround : null,
      controls: snapshotControls(bot)
    },
    pathfinder: {
      mode,
      movement,
      status: pathStatus,
      goal: safeGoal,
      lastGoalPosition: safeVector(lastGoalPosition),
      lastGoalAgeMs: Number.isFinite(lastGoalAt) && lastGoalAt > 0
        ? Math.max(0, now - lastGoalAt)
        : null
    }
  };
}

module.exports = {
  CONTROL_NAMES,
  safeVector,
  safeYaw,
  createFollowDiagnosticsSnapshot
};
