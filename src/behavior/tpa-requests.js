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

  const hasTeleport = /\btpa\b|\bteleport(?:ation)?\b|تلپورت|تله[‌ ]?پورت|انتقال/iu.test(message);
  const hasRequest = /\brequest(?:ed|ing)?\b|\bhas sent you\b|\bwants? to\b|درخواست|ارسال کرد|فرستاد/iu.test(message);
  const addressedToBot = /\bto you\b|\byou can accept\b|\byou have received\b|\breceived (?:a )?(?:tpa|teleport) request\b|\bincoming (?:tpa|teleport) request\b|\baccept (?:the )?(?:tpa|teleport)\b|\btype\b.{0,30}\/\s*tpaccept|برای شما|به شما|به تو|برای قبول|برای پذیرفتن|قبول کنید|بپذیرید/iu.test(message);

  if (!hasTeleport || !hasRequest || !addressedToBot) return null;
  return {
    command: '/tpaccept',
    message
  };
}

function parseTpaAcceptFeedback(rawMessage) {
  const message = normalizeMessage(rawMessage)
    .replace(/[ي]/gu, 'ی').replace(/[ك]/gu, 'ک').replace(/[‌]/gu, ' ');
  if (!message) return null;
  const noPendingRequest =
    /\b(?:there is|there's|you have|you've)\s+no\s+(?:(?:pending|active|open)\s+)?(?:tpa|teleport(?:ation)?)\s+requests?\b/iu.test(message) ||
    /\bno\s+(?:(?:pending|active|open)\s+)?(?:tpa|teleport(?:ation)?)\s+requests?\s+(?:found|available|exist)\b/iu.test(message) ||
    /هیچ\s+درخواست\s+(?:تی\s*پی|تلپورت|تله\s*پورت).{0,32}(?:وجود\s*ندارد|نیست)|درخواست\s+(?:تی\s*پی|تلپورت|تله\s*پورت).{0,32}(?:ندارید|وجود\s*ندارد)/u.test(message) ||
    /\bhich\s+darkhast\s+(?:tpa|teleport(?:ation)?)\w*\s+voj(?:o|u)d\s+nad(?:arad|are)\b/iu.test(message) ||
    /\bdarkhast\s+(?:tpa|teleport(?:ation)?)\w*.{0,24}\b(?:vojod\s+nadarad|nist|nadari)\b/iu.test(message);
  return noPendingRequest ? { status: 'no_pending_teleport_request' } : null;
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
  parseTpaAcceptFeedback,
  shouldAcceptIncomingTpa
};
