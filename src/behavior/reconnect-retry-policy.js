'use strict';

const MAX_TIMEOUT_MS = 2_147_483_647;
const LINEAR_RETRY_STEP_MS = 1000;
const RANDOM_RETRY_CENTISECOND_MS = 10;
const RANDOM_RETRY_FIRST_MIN_MS = 500;
const RANDOM_RETRY_FIRST_MAX_MS = 2500;
const RANDOM_RETRY_SECOND_MIN_MS = 2500;
const RANDOM_RETRY_SECOND_MAX_MS = 3500;
const RANDOM_RETRY_THIRD_MIN_MS = 7000;
const RANDOM_RETRY_THIRD_MAX_MS = 10000;
const RANDOM_RETRY_SUBSEQUENT_WINDOW_MS = 1000;
const GAMEUP_LOGIN_TIMEOUT_FALLBACK_MS = 10 * 60 * 1000 + 1000;
const GAMEUP_FAST_REJOIN_RETRY_MS = 6000;
const TRANSIENT_RETRY_BASE_MS = 1000;
const TRANSIENT_RETRY_MAX_MS = 60 * 1000;
const SERVER_FULL_RETRY_MS = 15 * 1000;
const SERVER_MAINTENANCE_RETRY_MS = 30 * 1000;
const SERVER_COUNTDOWN_SAFETY_MS = 1000;

function normalizeDigits(value) {
  return String(value || '').replace(/[۰-۹٠-٩]/gu, digit => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
}

function normalizedText(reason) {
  return normalizeDigits(reason).toLowerCase().replace(/\s+/gu, ' ').trim();
}

function compactText(reason) {
  return normalizedText(reason).replace(/[^a-z0-9]/gu, '');
}

function isGameupTemporaryLoginTimeout(reason) {
  // Chat component flattening may concatenate adjacent components without
  // inserting a separator (for example "Dalile" + "Talash"). Match the
  // known provider phrase independent of those component boundaries.
  return compactText(reason).includes('emkaneloginbesooratemovaghatbedaliletalashhayetimeoutziadvojoodnadarad');
}

function isGameupAuthenticationTimeout(reason) {
  const compact = compactText(reason);
  return compact.includes('zamanhoviat') && compact.includes('tamamshod');
}

function isGameupRapidReconnectLimit(reason) {
  const compact = compactText(reason);
  return compact.includes('khilisari') && compact.includes('varedmishid') &&
    compact.includes('chandsanei') && compact.includes('sabrkonid');
}

function parseGameupRetryCountdownMs(reason) {
  const text = normalizedText(reason);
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

function getTransientReconnectDelayMs(attempt, options = {}) {
  if (!Number.isSafeInteger(attempt) || attempt < 1) {
    throw new RangeError('Reconnect attempt must be a positive safe integer');
  }
  const baseDelayMs = options.baseDelayMs === undefined ? TRANSIENT_RETRY_BASE_MS : Number(options.baseDelayMs);
  const maxDelayMs = options.maxDelayMs === undefined ? TRANSIENT_RETRY_MAX_MS : Number(options.maxDelayMs);
  if (!Number.isSafeInteger(baseDelayMs) || baseDelayMs < 1 || baseDelayMs > MAX_TIMEOUT_MS ||
      !Number.isSafeInteger(maxDelayMs) || maxDelayMs < baseDelayMs || maxDelayMs > MAX_TIMEOUT_MS) {
    throw new RangeError('Reconnect backoff bounds are invalid');
  }
  const exponent = Math.min(30, attempt - 1);
  return Math.min(maxDelayMs, baseDelayMs * (2 ** exponent));
}

function getRandomizedLinearReconnectDelayMs(attempt, random = Math.random) {
  if (!Number.isSafeInteger(attempt) || attempt < 1) {
    throw new RangeError('Reconnect attempt must be a positive safe integer');
  }
  if (typeof random !== 'function') throw new TypeError('Reconnect random source must be a function');

  const maxTimerDelayMs = Math.floor(MAX_TIMEOUT_MS / RANDOM_RETRY_CENTISECOND_MS) * RANDOM_RETRY_CENTISECOND_MS;
  let rawMinMs;
  let rawMaxMs;
  if (attempt === 1) {
    rawMinMs = RANDOM_RETRY_FIRST_MIN_MS;
    rawMaxMs = RANDOM_RETRY_FIRST_MAX_MS;
  } else if (attempt === 2) {
    rawMinMs = RANDOM_RETRY_SECOND_MIN_MS;
    rawMaxMs = RANDOM_RETRY_SECOND_MAX_MS;
  } else {
    const attemptsAfterThird = attempt - 3;
    rawMinMs = RANDOM_RETRY_THIRD_MIN_MS + attemptsAfterThird * LINEAR_RETRY_STEP_MS;
    rawMaxMs = RANDOM_RETRY_THIRD_MAX_MS + attemptsAfterThird * LINEAR_RETRY_STEP_MS;
  }
  const minMs = Math.min(maxTimerDelayMs, rawMinMs);
  const maxMs = Math.min(maxTimerDelayMs, rawMaxMs);
  const sample = Number(random());
  if (!Number.isFinite(sample) || sample < 0 || sample >= 1) {
    throw new RangeError('Reconnect random source must return a number in [0, 1)');
  }

  const steps = Math.floor((maxMs - minMs) / RANDOM_RETRY_CENTISECOND_MS);
  return minMs + Math.floor(sample * (steps + 1)) * RANDOM_RETRY_CENTISECOND_MS;
}

function getLinearReconnectDelayMs(attempt) {
  if (!Number.isSafeInteger(attempt) || attempt < 1) {
    throw new RangeError('Reconnect attempt must be a positive safe integer');
  }
  return Math.min(MAX_TIMEOUT_MS, attempt * LINEAR_RETRY_STEP_MS);
}

function getKickReconnectPolicy(reason) {
  const text = normalizedText(reason);
  const compact = compactText(reason);

  if (isGameupAuthenticationTimeout(reason)) {
    return {
      kind: 'gameup_authentication_timeout',
      autoReconnect: false,
      retryMode: 'manual_required',
      delayMs: null,
      summary: 'GameUP authentication window expired. The account must complete /login or /register before the server deadline; automatic reconnect is paused to prevent repeated login-limit penalties.'
    };
  }

  if (isGameupRapidReconnectLimit(reason)) {
    return {
      kind: 'gameup_rapid_rejoin_limit',
      autoReconnect: true,
      retryMode: 'fixed_backoff',
      delayMs: GAMEUP_FAST_REJOIN_RETRY_MS,
      summary: 'GameUP rejected the join as too fast; waiting at least 6 seconds before retrying.'
    };
  }

  if (isGameupTemporaryLoginTimeout(reason)) {
    const parsedCountdownMs = parseGameupRetryCountdownMs(reason);
    const providerDelayMs = getGameupLoginRetryDelayMs(reason);
    // The provider's countdown is authoritative. Add a one-second margin so
    // scheduler and display rounding cannot cause an early login attempt.
    const delayMs = parsedCountdownMs === null
      ? providerDelayMs
      : Math.min(MAX_TIMEOUT_MS, providerDelayMs + SERVER_COUNTDOWN_SAFETY_MS);
    return {
      kind: 'server_rate_limit',
      autoReconnect: true,
      retryMode: 'server_retry_after',
      delayMs,
      summary: parsedCountdownMs === null
        ? 'GameUp temporary login limit; using the 10 minute 1 second fallback.'
        : 'GameUp temporary login limit; respecting the server countdown plus a 1 second safety margin.'
    };
  }

  if (/\b(?:ban|banned|blacklisted|blacklist|permanent(?:ly)? blocked)\b/u.test(text) ||
      /ipblocked|permanentban/u.test(compact)) {
    return {
      kind: 'permanent_access_block',
      autoReconnect: false,
      retryMode: 'manual_required',
      delayMs: null,
      summary: 'The server reported a ban, blacklist or permanent access block.'
    };
  }

  if (/(?:invalid|incorrect|wrong)\s+(?:password|credentials)|(?:authentication|login)\s+(?:failed|rejected)|failed\s+to\s+verify\s+username|not\s+authenticated/u.test(text)) {
    return {
      kind: 'authentication_rejected',
      autoReconnect: false,
      retryMode: 'manual_required',
      delayMs: null,
      summary: 'Authentication was rejected; automatic retries are paused to avoid repeated failed logins.'
    };
  }

  if (/not\s+whitelisted|whitelist(?:ed)?\s+(?:required|only)|you\s+are\s+not\s+on\s+the\s+whitelist/u.test(text) ||
      /notwhitelisted|notonwhitelist/u.test(compact)) {
    return {
      kind: 'whitelist_or_network_access',
      autoReconnect: false,
      retryMode: 'manual_required',
      delayMs: null,
      summary: 'The server denied whitelist or network access. Correct the access settings before reconnecting.'
    };
  }

  if (/outdated\s+(?:client|server)|incompatible\s+protocol|unsupported\s+protocol\s+version|invalid\s+protocol\s+version|please\s+use\s+(?:minecraft\s+)?version/u.test(text)) {
    return {
      kind: 'version_mismatch',
      autoReconnect: false,
      retryMode: 'manual_required',
      delayMs: null,
      summary: 'The server rejected the Minecraft client or protocol version. Correct the configured version before reconnecting.'
    };
  }

  if (/anti[ -]?bot|captcha|verification\s+challenge|complete\s+verification|prove\s+you\s+are\s+human/u.test(text)) {
    return {
      kind: 'verification_required',
      autoReconnect: false,
      retryMode: 'manual_required',
      delayMs: null,
      summary: 'The server requires an anti-bot or human-verification step. Automatic retries are paused.'
    };
  }

  if (/already\s+(?:logged\s+in|connected)|logged\s+in\s+from\s+another\s+(?:location|session)|duplicate\s+(?:login|session)|too\s+many\s+connections/u.test(text)) {
    return {
      kind: 'duplicate_or_excess_sessions',
      autoReconnect: true,
      retryMode: 'fixed_backoff',
      delayMs: 30 * 1000,
      summary: 'The server reports a duplicate or excessive session. Waiting 30 seconds before a retry.'
    };
  }

  if (/server(?:\s+is)?\s+full|too\s+many\s+players/u.test(text)) {
    return {
      kind: 'server_full',
      autoReconnect: true,
      retryMode: 'fixed_backoff',
      delayMs: SERVER_FULL_RETRY_MS,
      summary: 'The server is full; retrying after a 15 second pause.'
    };
  }

  if (/maintenance|server(?:\s+is)?\s+restarting|temporarily\s+unavailable/u.test(text)) {
    return {
      kind: 'server_maintenance',
      autoReconnect: true,
      retryMode: 'fixed_backoff',
      delayMs: SERVER_MAINTENANCE_RETRY_MS,
      summary: 'The server appears to be restarting or under maintenance; retrying after a 30 second pause.'
    };
  }

  return {
    kind: 'transient_kick',
    autoReconnect: true,
    retryMode: 'randomized_linear_backoff',
    delayMs: null,
    summary: 'Unclassified kick; using randomized centisecond cooldown windows that increase by one second per retry.'
  };
}

module.exports = {
  MAX_TIMEOUT_MS,
  LINEAR_RETRY_STEP_MS,
  GAMEUP_LOGIN_TIMEOUT_FALLBACK_MS,
  GAMEUP_FAST_REJOIN_RETRY_MS,
  TRANSIENT_RETRY_BASE_MS,
  TRANSIENT_RETRY_MAX_MS,
  SERVER_FULL_RETRY_MS,
  SERVER_MAINTENANCE_RETRY_MS,
  isGameupTemporaryLoginTimeout,
  isGameupAuthenticationTimeout,
  isGameupRapidReconnectLimit,
  parseGameupRetryCountdownMs,
  getGameupLoginRetryDelayMs,
  getLinearReconnectDelayMs,
  getRandomizedLinearReconnectDelayMs,
  getTransientReconnectDelayMs,
  getKickReconnectPolicy
};
