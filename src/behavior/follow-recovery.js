'use strict';

const DEFAULT_TARGET_LOST_TPA_DELAY_MS = 60000;
const DEFAULT_TARGET_TPA_COOLDOWN_MS = 60000;
const DEFAULT_SERVER_TPA_COOLDOWN_FALLBACK_MS = 60000;
const MAX_SERVER_TPA_COOLDOWN_MS = 24 * 60 * 60 * 1000;

const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

function normalizeDigits(value) {
  return String(value).replace(/[۰-۹٠-٩]/gu, digit => {
    const index = PERSIAN_DIGITS.indexOf(digit);
    if (index >= 0) return String(index);
    return String(ARABIC_DIGITS.indexOf(digit));
  });
}

function isValidPlayerName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9_]{1,16}$/u.test(name);
}

function parseTpaCooldownMessage(rawMessage, options = {}) {
  const fallbackMs = options.fallbackMs ?? DEFAULT_SERVER_TPA_COOLDOWN_FALLBACK_MS;
  if (!Number.isFinite(fallbackMs) || fallbackMs < 1000) {
    throw new TypeError('fallbackMs must be a finite number of at least 1000');
  }

  const message = normalizeDigits(String(rawMessage ?? ''))
    .replace(/\u00a7[0-9a-fk-or]/giu, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 500)
    .toLowerCase();

  if (!message) return null;

  const englishCooldown = /cool[\s-]?down|try again|too many requests|please wait|you must wait|you need to wait|wait.{0,100}(?:tpa|teleport|request|again)|(?:tpa|teleport|request).{0,100}(?:cool[\s-]?down|wait|again|later|too soon|limit|not ready)|another request.{0,60}(?:wait|later|time|again)/iu;
  const persianCooldown = /(?:درخواست|تی\s*پی\s*ای|tpa).{0,100}(?:بعد|پس|مجدداً|مجدد|دوباره|صبر|محدودیت|زمان|ثانیه|دقیقه|ساعت)|(?:صبر|منتظر).{0,80}(?:ثانیه|دقیقه|ساعت|درخواست)|محدودیت.{0,60}(?:درخواست|زمان)/iu;
  if (!englishCooldown.test(message) && !persianCooldown.test(message)) return null;

  const durationPattern = /(\d+(?:[.,]\d+)?)\s*(milliseconds?|msecs?|ms|seconds?|secs?|sec|minutes?|mins?|min|hours?|hrs?|hr|میلی‌ثانیه|میلی ثانیه|ثانیه|دقیقه|ساعت)(?=$|[\s,،.!؛])/giu;
  let retryAfterMs = 0;
  let match;
  while ((match = durationPattern.exec(message)) !== null) {
    const amount = Number(match[1].replace(',', '.'));
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const unit = match[2].toLowerCase();
    const multiplier = /^(?:ms|msec|milliseconds?|میلی‌ثانیه|میلی ثانیه)$/u.test(unit)
      ? 1
      : /^(?:s|sec|secs|seconds?|ثانیه)$/u.test(unit)
        ? 1000
        : /^(?:min|mins|minutes?|دقیقه)$/u.test(unit)
          ? 60000
          : /^(?:h|hr|hrs|hours?|ساعت)$/u.test(unit)
            ? 3600000
            : 0;
    retryAfterMs += amount * multiplier;
  }

  const hasExplicitDuration = retryAfterMs > 0;
  retryAfterMs = hasExplicitDuration ? retryAfterMs : fallbackMs;
  retryAfterMs = Math.max(1000, Math.min(MAX_SERVER_TPA_COOLDOWN_MS, Math.ceil(retryAfterMs)));

  return {
    retryAfterMs,
    durationSource: hasExplicitDuration ? 'server_message' : 'safe_fallback',
    message
  };
}

class FollowTargetLifecycle {
  constructor() {
    this.reset();
  }

  reset() {
    this.acquired = false;
    this.lostSince = 0;
  }

  observe(visible, now = Date.now()) {
    if (typeof visible !== 'boolean') {
      throw new TypeError('visible must be a boolean');
    }
    if (!Number.isFinite(now) || now <= 0) {
      throw new TypeError('now must be a finite positive timestamp');
    }

    if (visible) {
      if (!this.acquired) {
        this.acquired = true;
        this.lostSince = 0;
        return 'acquired';
      }
      if (this.lostSince > 0) {
        this.lostSince = 0;
        return 'returned';
      }
      return 'visible';
    }

    // Initial search is not a lost-target event. Recovery and TPA clocks
    // must not start until this target has actually been observed.
    if (!this.acquired) {
      this.lostSince = 0;
      return 'searching';
    }

    if (this.lostSince === 0) {
      this.lostSince = now;
      return 'lost_started';
    }
    return 'lost';
  }
}

function shouldRequestInitialTargetTpa(options = {}) {
  const {
    now = Date.now(),
    lastSentAt = 0,
    cooldownMs = DEFAULT_TARGET_TPA_COOLDOWN_MS,
    blockedUntil = 0
  } = options;

  if (![now, cooldownMs].every(Number.isFinite) || now <= 0 || cooldownMs < 0) {
    return false;
  }
  if (Number.isFinite(blockedUntil) && now < blockedUntil) return false;
  return !Number.isFinite(lastSentAt) || lastSentAt <= 0 || now - lastSentAt >= cooldownMs;
}

function shouldRequestTargetTpa(options = {}) {
  const {
    lostSince,
    now = Date.now(),
    lastSentAt = 0,
    delayMs = DEFAULT_TARGET_LOST_TPA_DELAY_MS,
    cooldownMs = DEFAULT_TARGET_TPA_COOLDOWN_MS,
    blockedUntil = 0
  } = options;

  if (![lostSince, now, delayMs, cooldownMs].every(Number.isFinite) ||
      lostSince <= 0 || now < lostSince || delayMs < 0 || cooldownMs < 0) {
    return false;
  }
  if (Number.isFinite(blockedUntil) && now < blockedUntil) return false;
  if (now - lostSince < delayMs) return false;
  return !Number.isFinite(lastSentAt) || lastSentAt <= 0 || now - lastSentAt >= cooldownMs;
}

module.exports = {
  DEFAULT_TARGET_LOST_TPA_DELAY_MS,
  DEFAULT_TARGET_TPA_COOLDOWN_MS,
  DEFAULT_SERVER_TPA_COOLDOWN_FALLBACK_MS,
  MAX_SERVER_TPA_COOLDOWN_MS,
  isValidPlayerName,
  parseTpaCooldownMessage,
  FollowTargetLifecycle,
  shouldRequestInitialTargetTpa,
  shouldRequestTargetTpa
};
