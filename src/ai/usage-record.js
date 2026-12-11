'use strict';
const CATEGORIES = new Set(['profile_analysis', 'interactive_chat', 'agent_decision', 'background', 'maintenance']);
const STATES = new Set(['succeeded', 'failed', 'cancelled', 'timed_out', 'rejected', 'rate_limited', 'indeterminate']);
const SOURCES = new Set(['provider_reported', 'tokenizer_exact', 'estimated', 'unknown']);
const count = n => Number.isSafeInteger(n) && n >= 0;
const shape = (x, keys) => x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
const requestId = s => typeof s === 'string' && /^[a-f0-9]{32}$/u.test(s);
function validateReservation(x) {
  return Boolean(shape(x, ['requestId', 'timestamp', 'provider', 'model', 'category', 'reservedInput', 'reservedOutput']) && requestId(x.requestId) && count(x.timestamp) &&
    typeof x.provider === 'string' && /^[a-z0-9][a-z0-9._-]{1,63}$/u.test(x.provider) && typeof x.model === 'string' && /^[^\x00-\x20\x7f]{1,128}$/u.test(x.model) &&
    CATEGORIES.has(x.category) && count(x.reservedInput) && count(x.reservedOutput) && Number.isSafeInteger(x.reservedInput + x.reservedOutput));
}
function validateSettlement(x) {
  return Boolean(shape(x, ['requestId', 'state', 'inputTokens', 'outputTokens', 'usageSource', 'durationMs', 'attempts']) && requestId(x.requestId) && STATES.has(x.state) &&
    (x.inputTokens === null || count(x.inputTokens)) && (x.outputTokens === null || count(x.outputTokens)) && SOURCES.has(x.usageSource) && count(x.durationMs) && count(x.attempts) && x.attempts <= 100 &&
    (x.usageSource !== 'unknown' || (x.inputTokens === null && x.outputTokens === null)) &&
    (x.usageSource !== 'provider_reported' || x.inputTokens !== null || x.outputTokens !== null) &&
    (x.usageSource !== 'tokenizer_exact' || x.inputTokens !== null));
}

function validRateScope(scope, nullable = false) {
  if (scope === null && nullable) return true;
  return Boolean(scope && typeof scope === 'object' && !Array.isArray(scope) &&
    Object.keys(scope).length === 2 &&
    Object.hasOwn(scope, 'requestsPerMinute') && Object.hasOwn(scope, 'tokensPerMinute') &&
    [scope.requestsPerMinute, scope.tokensPerMinute].every(value =>
      value === null || (Number.isSafeInteger(value) && value >= 1 && value <= 100000000)));
}
function validateRateAdmission(x) {
  return Boolean(shape(x, ['requestId', 'timestamp', 'provider', 'reservedTokens', 'globalLimits', 'providerLimits']) &&
    requestId(x.requestId) && count(x.timestamp) &&
    typeof x.provider === 'string' && /^[a-z0-9][a-z0-9._-]{1,63}$/u.test(x.provider) &&
    count(x.reservedTokens) && x.reservedTokens <= 100000000 &&
    validRateScope(x.globalLimits) && validRateScope(x.providerLimits, true));
}
function validateRateSettlement(x) {
  return Boolean(shape(x, ['requestId', 'usedTokens']) && requestId(x.requestId) && count(x.usedTokens) && x.usedTokens <= 100000000);
}
module.exports = { validateReservation, validateSettlement, validateRateAdmission, validateRateSettlement };
