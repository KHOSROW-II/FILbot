'use strict';

const DEFAULTS = Object.freeze({
  minIntervalMs: 20000,
  maxIntervalMs: 40000,
  minStepMs: 300,
  maxStepMs: 750,
  lookDurationMs: 500,
  maxLookYaw: 0.42,
  maxLookPitch: 0.16,
  tickMs: 50
});

function finite(value, fallback, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

function createAmbientMotion(bot, options = {}) {
  if (!bot || typeof bot.setControlState !== 'function' || typeof bot.look !== 'function') {
    throw new TypeError('Ambient motion requires a Mineflayer bot');
  }

  const minIntervalMs = finite(options.minIntervalMs, DEFAULTS.minIntervalMs, 5000, 3600000);
  const settings = {
    ...DEFAULTS,
    minIntervalMs,
    maxIntervalMs: finite(options.maxIntervalMs, DEFAULTS.maxIntervalMs, minIntervalMs, 3600000),
    minStepMs: finite(options.minStepMs, DEFAULTS.minStepMs, 100, 1500),
    maxStepMs: finite(options.maxStepMs, DEFAULTS.maxStepMs, finite(options.minStepMs, DEFAULTS.minStepMs, 100, 1500), 3000),
    lookDurationMs: finite(options.lookDurationMs, DEFAULTS.lookDurationMs, 200, 2000),
    maxLookYaw: finite(options.maxLookYaw, DEFAULTS.maxLookYaw, 0.05, 0.8),
    maxLookPitch: finite(options.maxLookPitch, DEFAULTS.maxLookPitch, 0.02, 0.35),
    tickMs: finite(options.tickMs, DEFAULTS.tickMs, 25, 250)
  };

  const isBusy = typeof options.isBusy === 'function' ? options.isBusy : () => false;
  const isInterrupted = typeof options.isInterrupted === 'function' ? options.isInterrupted : isBusy;
  const onState = typeof options.onState === 'function' ? options.onState : () => {};
  const randomSource = typeof options.random === 'function' ? options.random : Math.random;
  let enabled = options.enabled === true;
  let closed = false;
  let cycleTimer = null;
  let task = null;
  let state = enabled ? 'idle' : 'disabled';
  let nextIntervalMs = null;
  let lastActionAt = null;
  let generation = 0;

  function random() {
    const value = Number(randomSource());
    if (!Number.isFinite(value)) return 0.5;
    return Math.max(0, Math.min(0.999999999, value));
  }

  function between(min, max) {
    return Math.round(min + random() * (max - min));
  }

  function report(next, details = {}) {
    state = next;
    try {
      onState({
        state,
        enabled,
        at: new Date().toISOString(),
        nextIntervalMs,
        ...details
      });
    } catch (_) {}
  }

  function controlsOff() {
    for (const control of ['forward', 'back', 'left', 'right']) {
      try { bot.setControlState(control, false); } catch (_) {}
    }
  }

  function isBusyNow() {
    try { return Boolean(isBusy()); } catch (_) { return true; }
  }

  function isActive(token) {
    if (token !== generation || closed || !enabled) return false;
    try { return !isInterrupted(); } catch (_) { return false; }
  }

  async function waitWhileActive(ms, token) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (!isActive(token)) return false;
      const remaining = deadline - Date.now();
      await new Promise(resolve => {
        const timer = setTimeout(resolve, Math.min(settings.tickMs, remaining));
        if (timer.unref) timer.unref();
      });
    }
    return isActive(token);
  }

  async function lookGlance(token) {
    const entity = bot.entity;
    const startYaw = Number.isFinite(entity && entity.yaw) ? entity.yaw : 0;
    const startPitch = Number.isFinite(entity && entity.pitch) ? entity.pitch : 0;
    const yawDelta = (random() * 2 - 1) * settings.maxLookYaw;
    const pitchDelta = (random() * 2 - 1) * settings.maxLookPitch;
    const steps = Math.max(2, Math.ceil(settings.lookDurationMs / settings.tickMs));
    const pauseMs = settings.lookDurationMs / steps;

    report('looking', { yawDelta, pitchDelta });
    for (let step = 1; step <= steps; step += 1) {
      if (!isActive(token)) return false;
      const progress = step / steps;
      const eased = progress * progress * (3 - 2 * progress);
      const pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, startPitch + pitchDelta * eased));
      try { await Promise.resolve(bot.look(startYaw + yawDelta * eased, pitch, false)); } catch (_) {}
      if (!await waitWhileActive(pauseMs, token)) return false;
    }
    for (let step = 1; step <= steps; step += 1) {
      if (!isActive(token)) return false;
      const progress = step / steps;
      const eased = progress * progress * (3 - 2 * progress);
      const pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, startPitch + pitchDelta * (1 - eased)));
      try { await Promise.resolve(bot.look(startYaw + yawDelta * (1 - eased), pitch, false)); } catch (_) {}
      if (!await waitWhileActive(pauseMs, token)) return false;
    }
    return true;
  }

  async function shortStep(token) {
    if (!isActive(token)) return false;
    const entity = bot.entity;
    if (!entity || entity.onGround === false || entity.isInWater || entity.isInLava ||
        bot.vehicle || entity.vehicle) {
      report('paused', { reason: 'not_on_safe_ground' });
      return false;
    }

    const directions = ['forward', 'back', 'left', 'right'];
    const control = directions[Math.floor(random() * directions.length)];
    const durationMs = between(settings.minStepMs, settings.maxStepMs);
    report('stepping', { control, durationMs });

    try {
      bot.setControlState(control, true);
      return await waitWhileActive(durationMs, token);
    } finally {
      try { bot.setControlState(control, false); } catch (_) {}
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

  async function runCycle() {
    if (closed || !enabled || task) return false;
    if (!bot.entity || !bot.entity.position || !bot._client || bot._client.state !== 'play' ||
        bot.isAlive === false || bot.vehicle || bot.entity.vehicle || isBusyNow() || !isActive(generation)) {
      report('paused', { reason: 'bot_busy_or_not_ready' });
      schedule();
      return false;
    }

    const token = ++generation;
    task = (async () => {
      let action = 'look';
      try {
        // Small look changes are more common than a brief walking input.
        const performed = random() < 0.62
          ? await lookGlance(token)
          : (action = 'step', await shortStep(token));
        if (performed && token === generation) {
          lastActionAt = new Date().toISOString();
          report('idle', { lastAction: action, lastActionAt });
        } else if (token === generation) {
          report('paused', { reason: 'action_interrupted' });
        }
      } catch (error) {
        if (token === generation) {
          report('error', { reason: error && error.message ? error.message : 'action_failed' });
        }
      } finally {
        controlsOff();
        if (token === generation) {
          task = null;
          schedule();
        }
      }
    })();
    return true;
  }

  function setEnabled(value) {
    if (closed) return false;
    enabled = value === true;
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
    controlsOff();
    task = null;
    report('disabled', { reason: 'shutdown' });
    return true;
  }

  if (enabled) schedule();

  return Object.freeze({
    setEnabled,
    stop,
    close,
    status: () => ({
      enabled,
      state,
      minIntervalMs: settings.minIntervalMs,
      maxIntervalMs: settings.maxIntervalMs,
      minStepMs: settings.minStepMs,
      maxStepMs: settings.maxStepMs,
      nextIntervalMs,
      lastActionAt
    })
  });
}

module.exports = { DEFAULTS, createAmbientMotion };
