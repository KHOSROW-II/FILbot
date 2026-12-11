'use strict';

const DEFAULTS = Object.freeze({
  minIntervalMs: 20000,
  maxIntervalMs: 40000,
  minStepMs: 800,
  maxStepMs: 1600,
  maxRadiusBlocks: 5,
  lookDurationMs: 900,
  maxLookYaw: 1.1,
  maxLookPitch: 0.3,
  tickMs: 50
});

const RADIUS_SAFETY_MARGIN_BLOCKS = 0.6;
const RETURN_RADIUS_REDUCTION_BLOCKS = 1.4;

function finite(value, fallback, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

function horizontalDistance(a, b) {
  if (!a || !b || ![a.x, a.z, b.x, b.z].every(Number.isFinite)) return Infinity;
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function yawToward(from, to) {
  if (!from || !to || ![from.x, from.z, to.x, to.z].every(Number.isFinite)) return null;
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  if (Math.hypot(dx, dz) < 0.05) return null;
  // Mineflayer yaw zero faces east (+X) and increases counter-clockwise.
  return Math.atan2(-dz, dx);
}

function createAmbientMotion(bot, options = {}) {
  if (!bot || typeof bot.setControlState !== 'function' || typeof bot.look !== 'function') {
    throw new TypeError('Ambient motion requires a Mineflayer bot');
  }

  const minIntervalMs = finite(options.minIntervalMs, DEFAULTS.minIntervalMs, 5000, 3600000);
  const minStepMs = finite(options.minStepMs, DEFAULTS.minStepMs, 100, 1500);
  const settings = {
    ...DEFAULTS,
    minIntervalMs,
    maxIntervalMs: finite(options.maxIntervalMs, DEFAULTS.maxIntervalMs, minIntervalMs, 3600000),
    minStepMs,
    maxStepMs: finite(options.maxStepMs, DEFAULTS.maxStepMs, minStepMs, 3000),
    maxRadiusBlocks: finite(options.maxRadiusBlocks, DEFAULTS.maxRadiusBlocks, 1, 16),
    lookDurationMs: finite(options.lookDurationMs, DEFAULTS.lookDurationMs, 300, 2500),
    maxLookYaw: finite(options.maxLookYaw, DEFAULTS.maxLookYaw, 0.2, 1.6),
    maxLookPitch: finite(options.maxLookPitch, DEFAULTS.maxLookPitch, 0.05, 0.6),
    tickMs: finite(options.tickMs, DEFAULTS.tickMs, 25, 250)
  };

  const isBusy = typeof options.isBusy === 'function' ? options.isBusy : () => false;
  const isInterrupted = typeof options.isInterrupted === 'function' ? options.isInterrupted : isBusy;
  const shouldYieldControls = typeof options.shouldYieldControls === 'function'
    ? options.shouldYieldControls : () => false;
  const onState = typeof options.onState === 'function' ? options.onState : () => {};
  const randomSource = typeof options.random === 'function' ? options.random : Math.random;
  const sleep = typeof options.sleep === 'function'
    ? options.sleep
    : ms => new Promise(resolve => {
      const timer = setTimeout(resolve, ms);
      if (timer.unref) timer.unref();
    });
  const now = typeof options.now === 'function' ? options.now : Date.now;

  let enabled = options.enabled === true;
  let closed = false;
  let cycleTimer = null;
  let task = null;
  let state = enabled ? 'idle' : 'disabled';
  let nextIntervalMs = null;
  let lastActionAt = null;
  let generation = 0;
  let anchorPosition = null;

  function positionSnapshot() {
    const position = bot.entity && bot.entity.position;
    if (!position || ![position.x, position.y, position.z].every(Number.isFinite)) return null;
    return { x: position.x, y: position.y, z: position.z };
  }

  function captureAnchor() {
    anchorPosition = positionSnapshot();
    return anchorPosition;
  }

  function random() {
    const value = Number(randomSource());
    if (!Number.isFinite(value)) return 0.5;
    return Math.max(0, Math.min(0.999999999, value));
  }

  function between(min, max) {
    return Math.round(min + random() * (max - min));
  }

  function distanceFromAnchor() {
    return horizontalDistance(positionSnapshot(), anchorPosition);
  }

  function report(next, details = {}) {
    state = next;
    const distance = distanceFromAnchor();
    try {
      onState({
        state,
        enabled,
        at: new Date().toISOString(),
        nextIntervalMs,
        maxRadiusBlocks: settings.maxRadiusBlocks,
        distanceFromAnchor: Number.isFinite(distance) ? Number(distance.toFixed(2)) : null,
        anchorPosition,
        ...details
      });
    } catch (_) {}
  }

  function shouldYieldToExternalControl() {
    try { return Boolean(shouldYieldControls()); } catch (_) { return true; }
  }

  function controlsOff(force = false) {
    // When follow/pathfinding/manual movement takes ownership, do not release
    // its controls from an ambient task's finally handler.
    if (!force && shouldYieldToExternalControl()) return false;
    for (const control of ['forward', 'back', 'left', 'right']) {
      try { bot.setControlState(control, false); } catch (_) {}
    }
    return true;
  }

  function isBusyNow() {
    try { return Boolean(isBusy()); } catch (_) { return true; }
  }

  function isActive(token) {
    if (token !== generation || closed || !enabled) return false;
    try { return !isInterrupted(); } catch (_) { return false; }
  }

  async function waitWhileActive(ms, token) {
    const deadline = now() + ms;
    while (now() < deadline) {
      if (!isActive(token)) return false;
      const remaining = deadline - now();
      await sleep(Math.min(settings.tickMs, remaining));
    }
    return isActive(token);
  }

  async function applyLook(yaw, pitch, token) {
    if (!isActive(token)) return false;
    const boundedPitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pitch));
    try {
      // Force each interpolated point so that Mineflayer sends the new head
      // rotation instead of queuing another smooth transition on every tick.
      await Promise.resolve(bot.look(yaw, boundedPitch, true));
      return isActive(token);
    } catch (_) {
      return false;
    }
  }

  async function lookGlance(token) {
    const entity = bot.entity;
    const startYaw = Number.isFinite(entity && entity.yaw) ? entity.yaw : 0;
    const startPitch = Number.isFinite(entity && entity.pitch) ? entity.pitch : 0;
    const yawDelta = (random() * 2 - 1) * settings.maxLookYaw;
    const pitchDelta = (random() * 2 - 1) * settings.maxLookPitch;
    const steps = Math.max(4, Math.ceil(settings.lookDurationMs / settings.tickMs));
    const pauseMs = settings.lookDurationMs / (steps * 2);

    report('looking', { yawDelta, pitchDelta, forceLook: true });
    for (let step = 1; step <= steps; step += 1) {
      if (!isActive(token)) return false;
      const progress = step / steps;
      const eased = progress * progress * (3 - 2 * progress);
      if (!await applyLook(startYaw + yawDelta * eased, startPitch + pitchDelta * eased, token)) return false;
      if (!await waitWhileActive(pauseMs, token)) return false;
    }
    for (let step = 1; step <= steps; step += 1) {
      if (!isActive(token)) return false;
      const progress = step / steps;
      const eased = progress * progress * (3 - 2 * progress);
      if (!await applyLook(startYaw + yawDelta * (1 - eased), startPitch + pitchDelta * (1 - eased), token)) return false;
      if (!await waitWhileActive(pauseMs, token)) return false;
    }
    return true;
  }

  function chooseWalkTarget(current) {
    if (!anchorPosition) anchorPosition = { x: current.x, y: current.y, z: current.z };
    const distance = horizontalDistance(current, anchorPosition);
    const returningToRadius = distance >= settings.maxRadiusBlocks - RADIUS_SAFETY_MARGIN_BLOCKS;

    if (returningToRadius) {
      return {
        x: anchorPosition.x,
        z: anchorPosition.z,
        returningToRadius: true,
        stopDistance: Math.max(0.25, settings.maxRadiusBlocks - RETURN_RADIUS_REDUCTION_BLOCKS)
      };
    }

    // Aim at a fresh point inside the anchor circle. A 2.5–4.5 block target
    // distance produces visible roaming without choosing an unbounded heading.
    const angle = random() * Math.PI * 2;
    const targetRadius = Math.min(settings.maxRadiusBlocks - RADIUS_SAFETY_MARGIN_BLOCKS,
      2.5 + random() * 2);
    return {
      x: anchorPosition.x + Math.cos(angle) * targetRadius,
      z: anchorPosition.z - Math.sin(angle) * targetRadius,
      returningToRadius: false,
      stopDistance: settings.maxRadiusBlocks - RADIUS_SAFETY_MARGIN_BLOCKS
    };
  }

  async function shortStep(token) {
    if (!isActive(token)) return false;
    const entity = bot.entity;
    if (!entity || entity.onGround === false || entity.isInWater || entity.isInLava ||
        bot.vehicle || entity.vehicle) {
      report('paused', { reason: 'not_on_safe_ground' });
      return false;
    }

    const current = positionSnapshot();
    if (!current) return false;
    if (!anchorPosition) captureAnchor();

    // If an external teleport moved the bot far outside the roam area, rebase
    // instead of leaving ambient movement permanently trying to walk home.
    if (horizontalDistance(current, anchorPosition) > settings.maxRadiusBlocks * 3) {
      anchorPosition = { x: current.x, y: current.y, z: current.z };
    }

    const target = chooseWalkTarget(current);
    const yaw = yawToward(current, target);
    if (!Number.isFinite(yaw)) return false;
    const durationMs = between(settings.minStepMs, settings.maxStepMs);

    report('stepping', {
      control: 'forward',
      durationMs,
      target: { x: Number(target.x.toFixed(2)), z: Number(target.z.toFixed(2)) },
      returningToRadius: target.returningToRadius
    });

    try {
      try { bot.setControlState('sprint', false); } catch (_) {}
      if (!await applyLook(yaw, Number.isFinite(entity.pitch) ? entity.pitch : 0, token)) return false;
      if (!await waitWhileActive(100, token)) return false;
      bot.setControlState('forward', true);

      const deadline = now() + durationMs;
      while (now() < deadline) {
        if (!isActive(token)) return false;
        const liveEntity = bot.entity;
        if (!liveEntity || liveEntity.onGround === false || liveEntity.isInWater ||
            liveEntity.isInLava || bot.vehicle || liveEntity.vehicle) return false;
        const distance = distanceFromAnchor();
        if (!Number.isFinite(distance)) return false;

        // Stop before the edge. The 0.6-block buffer covers one vanilla physics
        // tick of movement after the boundary check (sprint is disabled above).
        if (!target.returningToRadius && distance >= target.stopDistance) return true;
        if (target.returningToRadius && distance <= target.stopDistance) return true;

        const remaining = deadline - now();
        await sleep(Math.min(settings.tickMs, remaining));
      }
      return isActive(token);
    } finally {
      if (!shouldYieldToExternalControl()) {
        try { bot.setControlState('forward', false); } catch (_) {}
      }
    }
  }

  function schedule() {
    if (cycleTimer) clearTimeout(cycleTimer);
    cycleTimer = null;
    nextIntervalMs = null;
    if (!enabled || closed) return;

    const delay = between(settings.minIntervalMs, settings.maxIntervalMs);
    nextIntervalMs = delay;
    cycleTimer = setTimeout(() => {
      cycleTimer = null;
      nextIntervalMs = null;
      runCycle().catch(error => {
        report('error', { reason: error && error.message ? error.message : 'cycle_error' });
        controlsOff();
        task = null;
        schedule();
      });
    }, delay);
    if (cycleTimer.unref) cycleTimer.unref();
    report('idle', { scheduledInMs: delay });
  }

  function runCycle() {
    if (closed || !enabled || task) return Promise.resolve(false);
    if (!bot.entity || !bot.entity.position || !bot._client || bot._client.state !== 'play' ||
        bot.isAlive === false || bot.vehicle || bot.entity.vehicle || isBusyNow() || !isActive(generation)) {
      report('paused', { reason: 'bot_busy_or_not_ready' });
      schedule();
      return Promise.resolve(false);
    }

    const token = ++generation;
    task = (async () => {
      try {
        const looked = await lookGlance(token);
        if (!looked || !isActive(token)) {
          report('paused', { reason: 'look_interrupted' });
          return false;
        }
        const moved = await shortStep(token);
        if (token === generation && isActive(token)) {
          lastActionAt = new Date().toISOString();
          report('idle', { lastAction: moved ? 'look_and_walk' : 'look', lastActionAt });
        }
        return true;
      } catch (error) {
        if (token === generation) {
          report('error', { reason: error && error.message ? error.message : 'action_failed' });
        }
        return false;
      } finally {
        controlsOff();
        if (token === generation) {
          task = null;
          schedule();
        }
      }
    })();
    return task;
  }

  function runOnce() {
    if (closed || !enabled) return Promise.resolve(false);
    if (cycleTimer) clearTimeout(cycleTimer);
    cycleTimer = null;
    nextIntervalMs = null;
    return runCycle();
  }

  function setEnabled(value) {
    if (closed) return false;
    const nextEnabled = value === true;
    if (nextEnabled && !enabled) captureAnchor();
    enabled = nextEnabled;
    if (!enabled) {
      if (cycleTimer) clearTimeout(cycleTimer);
      cycleTimer = null;
      nextIntervalMs = null;
      generation += 1;
      controlsOff();
      task = null;
      report('disabled', { reason: 'disabled_by_operator' });
    } else {
      report('idle', { reason: 'enabled_by_operator' });
      schedule();
    }
    return enabled;
  }

  function stop(reason = 'stopped') {
    if (closed) return false;
    generation += 1;
    controlsOff();
    task = null;
    report(enabled ? 'idle' : 'disabled', { reason });
    if (cycleTimer) clearTimeout(cycleTimer);
    cycleTimer = null;
    schedule();
    return true;
  }

  function close() {
    if (closed) return false;
    closed = true;
    enabled = false;
    generation += 1;
    if (cycleTimer) clearTimeout(cycleTimer);
    cycleTimer = null;
    nextIntervalMs = null;
    controlsOff(true);
    task = null;
    report('disabled', { reason: 'shutdown' });
    return true;
  }

  if (enabled) {
    captureAnchor();
    schedule();
  }

  return Object.freeze({
    setEnabled,
    stop,
    close,
    runOnce,
    status: () => ({
      enabled,
      state,
      minIntervalMs: settings.minIntervalMs,
      maxIntervalMs: settings.maxIntervalMs,
      minStepMs: settings.minStepMs,
      maxStepMs: settings.maxStepMs,
      maxRadiusBlocks: settings.maxRadiusBlocks,
      anchorPosition,
      distanceFromAnchor: Number.isFinite(distanceFromAnchor())
        ? Number(distanceFromAnchor().toFixed(2)) : null,
      nextIntervalMs,
      lastActionAt
    })
  });
}

module.exports = {
  DEFAULTS,
  RADIUS_SAFETY_MARGIN_BLOCKS,
  horizontalDistance,
  yawToward,
  createAmbientMotion
};
