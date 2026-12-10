'use strict';

const DEFAULTS = Object.freeze({
  intervalMs: 20000,
  distance: 5,
  spinDurationMs: 7000,
  tickMs: 50,
  pitchAmplitude: 0.022,
  pitchFrequencyHz: 0.55,
  yawJitter: 0.0025,
  pitchJitter: 0.0015,
  stepTimeoutMs: 12000
});

function finite(value, fallback, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

function createAmbientMotion(bot, options = {}) {
  if (!bot || typeof bot.setControlState !== 'function' || typeof bot.look !== 'function') {
    throw new TypeError('Ambient motion requires a Mineflayer bot');
  }
  const settings = {
    ...DEFAULTS,
    intervalMs: finite(options.intervalMs, DEFAULTS.intervalMs, 5000, 3600000),
    distance: finite(options.distance, DEFAULTS.distance, 1, 16),
    spinDurationMs: finite(options.spinDurationMs, DEFAULTS.spinDurationMs, 2000, 30000),
    tickMs: finite(options.tickMs, DEFAULTS.tickMs, 25, 250),
    pitchAmplitude: finite(options.pitchAmplitude, DEFAULTS.pitchAmplitude, 0, 0.08),
    pitchFrequencyHz: finite(options.pitchFrequencyHz, DEFAULTS.pitchFrequencyHz, 0.1, 2),
    yawJitter: finite(options.yawJitter, DEFAULTS.yawJitter, 0, 0.01),
    pitchJitter: finite(options.pitchJitter, DEFAULTS.pitchJitter, 0, 0.01),
    stepTimeoutMs: finite(options.stepTimeoutMs, DEFAULTS.stepTimeoutMs, 3000, 30000)
  };
  const isBusy = typeof options.isBusy === 'function' ? options.isBusy : () => false;
  const onState = typeof options.onState === 'function' ? options.onState : () => {};
  let enabled = options.enabled === true;
  let closed = false;
  let cycleTimer = null;
  let task = null;
  let spinTimer = null;
  let spinResolve = null;
  let state = 'disabled';
  let lastCycleAt = 0;
  let generation = 0;

  function report(next, details = {}) {
    state = next;
    try { onState({ state, enabled, at: new Date().toISOString(), ...details }); } catch (_) {}
  }

  function controlsOff() {
    for (const control of ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']) {
      try { bot.setControlState(control, false); } catch (_) {}
    }
  }

  function stopSpin(result = false) {
    if (spinTimer) clearInterval(spinTimer);
    spinTimer = null;
    const resolve = spinResolve;
    spinResolve = null;
    if (resolve) resolve(result);
  }

  function stop(reason = 'stopped') {
    generation += 1;
    stopSpin();
    controlsOff();
    task = null;
    report(enabled ? 'idle' : 'disabled', { reason });
  }

  function wait(ms, token) {
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve(token === generation && !closed && enabled), ms);
      if (timer.unref) timer.unref();
    });
  }

  async function moveDistance(control, distance, token, heading) {
    if (token !== generation || closed || !enabled) return false;
    const entity = bot.entity;
    const start = entity && entity.position;
    if (!start || ![start.x, start.y, start.z].every(Number.isFinite)) return false;
    const direction = control === 'forward' ? 1 : -1;
    const fx = -Math.sin(heading) * direction;
    const fz = -Math.cos(heading) * direction;
    const started = Date.now();
    controlsOff();
    bot.setControlState(control, true);
    report(control, { distance, start: { x: start.x, y: start.y, z: start.z } });
    try {
      while (token === generation && !closed && enabled && Date.now() - started < settings.stepTimeoutMs) {
        if (isBusy()) return false;
        const p = bot.entity && bot.entity.position;
        if (!p || ![p.x, p.y, p.z].every(Number.isFinite)) return false;
        const progress = (p.x - start.x) * fx + (p.z - start.z) * fz;
        if (progress >= distance - 0.12) return true;
        await wait(settings.tickMs, token);
      }
      return false;
    } finally {
      try { bot.setControlState(control, false); } catch (_) {}
    }
  }

  async function rotateHead(token, heading) {
    const started = Date.now();
    const duration = settings.spinDurationMs;
    const initialPitch = Number.isFinite(bot.entity && bot.entity.pitch) ? bot.entity.pitch : 0;
    stopSpin();
    report('turning', { degrees: 360, durationMs: duration });
    return new Promise(resolve => {
      spinResolve = resolve;
      spinTimer = setInterval(() => {
        if (token !== generation || closed || !enabled || isBusy()) {
          stopSpin(false);
          return;
        }
        const elapsed = Math.min(duration, Date.now() - started);
        const phase = elapsed / duration;
        const yaw = heading + phase * Math.PI * 2 +
          (Math.random() * 2 - 1) * settings.yawJitter;
        const pitch = initialPitch +
          Math.sin(elapsed / 1000 * Math.PI * 2 * settings.pitchFrequencyHz) * settings.pitchAmplitude +
          (Math.random() * 2 - 1) * settings.pitchJitter;
        try { Promise.resolve(bot.look(yaw, pitch, false)).catch(() => {}); } catch (_) {}
        if (elapsed >= duration) {
          stopSpin(true);
        }
      }, settings.tickMs);
      if (spinTimer.unref) spinTimer.unref();
    });
  }

  async function runCycle() {
    if (closed || !enabled || task || !bot.entity || !bot.entity.position) return false;
    if (!bot._client || bot._client.state !== 'play' || bot.isAlive === false ||
        bot.vehicle || bot.entity.vehicle || isBusy()) {
      report('paused', { reason: 'bot_busy_or_not_ready' });
      return false;
    }
    const token = ++generation;
    const heading = Number.isFinite(bot.entity.yaw) ? bot.entity.yaw : 0;
    task = (async () => {
      try {
        const forward = await moveDistance('forward', settings.distance, token, heading);
        if (!forward || token !== generation || isBusy()) return;
        await wait(250, token);
        const backward = await moveDistance('back', settings.distance, token, heading);
        if (!backward || token !== generation || isBusy()) return;
        await wait(250, token);
        await rotateHead(token, heading);
        lastCycleAt = Date.now();
        report('idle', { lastCycleAt: new Date(lastCycleAt).toISOString() });
      } finally {
        controlsOff();
        if (token === generation) task = null;
      }
    })();
    return true;
  }

  function schedule() {
    if (cycleTimer) clearInterval(cycleTimer);
    cycleTimer = null;
    if (!enabled || closed) return;
    cycleTimer = setInterval(() => {
      if (!task) runCycle().catch(() => stop('cycle_error'));
    }, settings.intervalMs);
    if (cycleTimer.unref) cycleTimer.unref();
  }

  function setEnabled(value) {
    if (closed) return false;
    enabled = value === true;
    if (!enabled) {
      if (cycleTimer) clearInterval(cycleTimer);
      cycleTimer = null;
      stop('disabled_by_operator');
    } else {
      report('idle', { reason: 'enabled_by_operator' });
      schedule();
    }
    return enabled;
  }

  function close() {
    if (closed) return false;
    closed = true;
    enabled = false;
    if (cycleTimer) clearInterval(cycleTimer);
    cycleTimer = null;
    stop('shutdown');
    return true;
  }

  if (enabled) schedule();
  return Object.freeze({
    setEnabled,
    stop,
    close,
    status: () => ({ enabled, state, intervalMs: settings.intervalMs, distance: settings.distance,
      spinDurationMs: settings.spinDurationMs, lastCycleAt: lastCycleAt ? new Date(lastCycleAt).toISOString() : null })
  });
}

module.exports = { DEFAULTS, createAmbientMotion };
