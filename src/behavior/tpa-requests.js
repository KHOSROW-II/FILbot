'use strict';

const DEFAULT_INCOMING_TPA_ACCEPT_COOLDOWN_MS = 5000;

function normalizeMessage(rawMessage) {
  return String(rawMessage ?? '')
    .replace(/\u00a7[0-9a-fk-or]/giu, '')
    .replace(/\u001b\[[0-9;]*m/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 1000)
    .toLowerCase();
}

function parseIncomingTpaRequest(rawMessage) {
  const message = normalizeMessage(rawMessage);
  if (!message || !/\/\s*tpaccept\b/iu.test(message)) return null;

  const hasTeleport = /\\btpa\\b|\\bteleport(?:ation)?\\b|تلپورت|تله[‌ ]?پورت|انتقال/iu.test(message);
  const hasRequest = /\brequest(?:ed|ing)?\b|\bhas sent you\b|\bwants? to\b|درخواست|ارسال کرد|فرستاد/iu.test(message);
  const addressedToBot = /\\bto you\\b|\\byou can accept\\b|\\byou have received\\b|\\breceived (?:a )?(?:tpa|teleport) request\\b|\\bincoming (?:tpa|teleport) request\\b|\\baccept (?:the )?(?:tpa|teleport)\\b|\\btype\\b.{0,30}\\/\\s*tpaccept|برای شما|به شما|به تو|برای قبول|برای پذیرفتن|قبول کنید|بپذیرید/iu.test(message);

  if (!hasTeleport || !hasRequest || !addressedToBot) return null;
  return {
    command: '/tpaccept',
    message
  };
}

function shouldAcceptIncomingTpa(options = {}) {
  const {
    now = Date.now(),
    lastAcceptedAt = 0,
    cooldownMs = DEFAULT_INCOMING_TPA_ACCEPT_COOLDOWN_MS
  } = options;
  if (![now, lastAcceptedAt, cooldownMs].every(Number.isFinite) ||
      now < 0 || lastAcceptedAt < 0 || cooldownMs < 0 || now < lastAcceptedAt) {
    return false;
  }
  return !lastAcceptedAt || now - lastAcceptedAt >= cooldownMs;
}

module.exports = {
  DEFAULT_INCOMING_TPA_ACCEPT_COOLDOWN_MS,
  normalizeMessage,
  parseIncomingTpaRequest,
  shouldAcceptIncomingTpa
};
