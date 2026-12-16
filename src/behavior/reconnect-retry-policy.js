'use strict';

const MAX_TIMEOUT_MS = 2_147_483_647;
const LINEAR_RETRY_STEP_MS = 1000;
const GAMEUP_LOGIN_TIMEOUT_FALLBACK_MS = 10 * 60 * 1000 + 1000;

function normalizeDigits(value) {
  return String(value || '').replace(/[۰-۹٠-٩]/gu, digit => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
}

function isGameupTemporaryLoginTimeout(reason) {
  // Chat component flattening may concatenate adjacent components without
  // inserting a separator (for example "Dalile" + "Talash"). Match the
  // known provider phrase independent of those component boundaries.
  const compact = normalizeDigits(reason).toLowerCase().replace(/[^a-z0-9]/gu, '');
  return compact.includes('emkaneloginbesooratemovaghatbedaliletalashhayetimeoutziadvojoodnadarad');
}

function parseGameupRetryCountdownMs(reason) {
  const text = normalizeDigits(reason).toLowerCase().replace(/\s+/gu, ' ').trim();
  const minuteMatch = /\bdar\s+(\d+)\s+daghigh(?:e|eh)?(?:\s+(\d+)\s+saniye)?\s+digar\s+talash\s+konid\b/u.exec(text);
  if (minuteMatch) {
    const minutes = Number(minuteMatch[1]);
    const seconds = Number(minuteMatch[2] || 0);
    if (!Number.isSafeInteger(minutes) || !Number.isSafeInteger(seconds) || seconds > 59) return null;
    return Math.min(MAX_TIMEOUT_MS, (minutes * 60 + seconds) * 1000);
  }
  const secondsMatch = /\bdar\s+(\d+)\s+saniye\s+digar\s+talash\s+konid\b/u.exec(text);
  if (secondsMatch) {
    const seconds = Number(secondsMatch[1]);
    if (!Number.isSafeInteger(seconds)) return null;
    return Math.min(MAX_TIMEOUT_MS, seconds * 1000);
  }
  return null;
}

function getGameupLoginRetryDelayMs(reason) {
  if (!isGameupTemporaryLoginTimeout(reason)) return null;
  return parseGameupRetryCountdownMs(reason) ?? GAMEUP_LOGIN_TIMEOUT_FALLBACK_MS;
}

function getLinearReconnectDelayMs(attempt) {
  if (!Number.isSafeInteger(attempt) || attempt < 1) {
    throw new RangeError('Reconnect attempt must be a positive safe integer');
  }
  return Math.min(MAX_TIMEOUT_MS, attempt * LINEAR_RETRY_STEP_MS);
}

module.exports = {
  MAX_TIMEOUT_MS,
  LINEAR_RETRY_STEP_MS,
  GAMEUP_LOGIN_TIMEOUT_FALLBACK_MS,
  isGameupTemporaryLoginTimeout,
  parseGameupRetryCountdownMs,
  getGameupLoginRetryDelayMs,
  getLinearReconnectDelayMs
};
