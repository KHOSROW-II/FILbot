'use strict';

const SYSTEM_PROMPT = 'You are checking whether this configured AI provider can generate text. Respond with a short plain-text acknowledgement.';
const USER_PROMPT = 'Reply with exactly: FILBOT_OK';

async function runProviderSmokeTest({ requestManager, provider, model, maxOutputTokens = 128, signal = null } = {}) {
  if (!requestManager || typeof requestManager.generate !== 'function' ||
      typeof requestManager.hasModel !== 'function' || typeof provider !== 'string' ||
      !provider || typeof model !== 'string' || !model ||
      !Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 512) {
    throw new TypeError('Invalid AI provider smoke-test configuration');
  }
  if (!requestManager.hasModel(model)) {
    const error = new Error('Explicit context limits are not configured for this model');
    error.code = 'AI_MODEL_LIMITS_REQUIRED';
    throw error;
  }
  const result = await requestManager.generate(provider, {
    model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: USER_PROMPT }
    ],
    temperature: 0,
    structured: false,
    maxOutputTokens
  }, { category: 'maintenance', signal });
  if (!result || typeof result.text !== 'string' || !result.text.trim()) {
    const error = new Error('Provider returned an empty inference response');
    error.code = 'AI_SMOKE_TEST_EMPTY';
    throw error;
  }
  return {
    success: true,
    provider: typeof result.provider === 'string' ? result.provider : provider,
    model: typeof result.model === 'string' ? result.model : model,
    inputTokens: result.usage && Number.isSafeInteger(result.usage.promptTokens) ? result.usage.promptTokens : null,
    outputTokens: result.usage && Number.isSafeInteger(result.usage.completionTokens) ? result.usage.completionTokens : null
  };
}

module.exports = { runProviderSmokeTest };
