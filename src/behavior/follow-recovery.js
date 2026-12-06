'use strict';

const DEFAULT_TARGET_LOST_TPA_DELAY_MS = 5000;
const DEFAULT_TARGET_TPA_COOLDOWN_MS = 60000;

function isValidPlayerName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9_]{1,16}$/u.test(name);
}

function shouldRequestTargetTpa(options = {}) {
  const {
    lostSince,
    now = Date.now(),
    lastSentAt = 0,
    delayMs = DEFAULT_TARGET_LOST_TPA_DELAY_MS,
    cooldownMs = DEFAULT_TARGET_TPA_COOLDOWN_MS
  } = options;

  if (![lostSince, now, delayMs, cooldownMs].every(Number.isFinite) ||
      lostSince <= 0 || now < lostSince || delayMs < 0 || cooldownMs < 0) {
    return false;
  }
  if (now - lostSince < delayMs) return false;
  return !Number.isFinite(lastSentAt) || lastSentAt <= 0 || now - lastSentAt >= cooldownMs;
}

module.exports = {
  DEFAULT_TARGET_LOST_TPA_DELAY_MS,
  DEFAULT_TARGET_TPA_COOLDOWN_MS,
  isValidPlayerName,
  shouldRequestTargetTpa
};
