'use strict';

function createOfflineChatControl({ logger, automaticQuotaLoggingEnabled = false, onChange = () => {} } = {}) {
  if (!logger || typeof logger.setEnabled !== 'function' || typeof logger.status !== 'function' ||
      typeof automaticQuotaLoggingEnabled !== 'boolean' || typeof onChange !== 'function') {
    throw new TypeError('Invalid offline chat control configuration');
  }
  let active = Boolean(logger.status().enabled);
  let manualOverride = null;

  function apply(enabled, source) {
    const changed = logger.setEnabled(enabled);
    if (!changed) return false;
    active = enabled;
    onChange({ enabled, source });
    return true;
  }

  function setEnabled(enabled) {
    if (typeof enabled !== 'boolean') return false;
    manualOverride = enabled;
    return apply(enabled, 'operator');
  }

  function onQuotaExhausted() {
    if (!automaticQuotaLoggingEnabled || manualOverride === false || active) return false;
    return apply(true, 'daily_quota_exhausted');
  }

  function onQuotaReset() {
    if (manualOverride === true || !active) return false;
    return apply(false, 'daily_quota_reset');
  }

  function status() {
    return {
      ...logger.status(),
      active,
      automaticQuotaLogging: automaticQuotaLoggingEnabled,
      manualOverride
    };
  }

  return { setEnabled, onQuotaExhausted, onQuotaReset, status };
}

module.exports = { createOfflineChatControl };
