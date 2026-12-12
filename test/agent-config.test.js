'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseAgentConfig } = require('../src/agents/config');

const modelLimits = JSON.stringify({
  'model-a': { context: 8192, maxInput: 7000, maxOutput: 1024, margin: 128 },
  'model-b': { context: 4096, maxInput: 3000, maxOutput: 512, margin: 128 }
});

test('parses a second independently configured provider endpoint', () => {
  const env = {
    FILBOT_AI_PROVIDER: 'openai-compatible',
    FILBOT_AI_MODEL: 'model-a',
    FILBOT_AI_BASE_URL: 'https://primary.example/v1',
    FILBOT_AI_API_KEY_ENV: 'PRIMARY_KEY',
    PRIMARY_KEY: 'primary-secret',
    FILBOT_AI_SECONDARY_PROVIDER: 'openai-compatible',
    FILBOT_AI_SECONDARY_MODEL: 'model-b',
    FILBOT_AI_SECONDARY_BASE_URL: 'https://secondary.example/v1',
    FILBOT_AI_SECONDARY_API_KEY_ENV: 'SECONDARY_KEY',
    SECONDARY_KEY: 'secondary-secret',
    FILBOT_AI_MODEL_LIMITS: modelLimits
  };
  const settings = parseAgentConfig([], env);
  assert.equal(settings.secondaryProvider, 'openai-compatible');
  assert.equal(settings.secondaryModel, 'model-b');
  assert.equal(settings.secondaryBaseUrl, 'https://secondary.example/v1');
  assert.equal(settings.secondaryApiKeyEnv, 'SECONDARY_KEY');
  assert.equal(settings.modelLimits['model-b'].maxOutput, 512);
});

test('requires a complete secondary endpoint and its exact model limits', () => {
  assert.throws(() => parseAgentConfig([], {
    FILBOT_AI_SECONDARY_PROVIDER: 'openai-compatible'
  }), /secondary AI model/u);
  assert.throws(() => parseAgentConfig([], {
    FILBOT_AI_PROVIDER: 'openai-compatible',
    FILBOT_AI_MODEL: 'model-a',
    FILBOT_AI_BASE_URL: 'https://primary.example/v1',
    FILBOT_AI_MODEL_LIMITS: JSON.stringify({
      'model-a': { context: 8192, maxInput: 7000, maxOutput: 1024, margin: 128 }
    }),
    FILBOT_AI_SECONDARY_PROVIDER: 'openai-compatible',
    FILBOT_AI_SECONDARY_MODEL: 'model-b',
    FILBOT_AI_SECONDARY_BASE_URL: 'https://secondary.example/v1'
  }), /explicit context.*secondary model/u);
});

test('requires a complete primary endpoint before enabling a secondary endpoint', () => {
  const env = {
    FILBOT_AI_SECONDARY_PROVIDER: 'openai-compatible',
    FILBOT_AI_SECONDARY_MODEL: 'model-b',
    FILBOT_AI_SECONDARY_BASE_URL: 'https://secondary.example/v1',
    FILBOT_AI_MODEL_LIMITS: modelLimits
  };
  assert.throws(() => parseAgentConfig([], env), /complete primary AI endpoint/u);
  assert.throws(() => parseAgentConfig([], { ...env, FILBOT_AI_PROVIDER: 'openai-compatible', FILBOT_AI_MODEL: 'model-a', FILBOT_AI_BASE_URL: 'https://primary.example/v1', FILBOT_AI_API_KEY_ENV: 'PRIMARY_KEY' }), /primary API key environment variable is empty/u);
});

test('requires the named secondary credential and protects remote credentials with HTTPS', () => {
  const base = {
    FILBOT_AI_PROVIDER: 'openai-compatible',
    FILBOT_AI_MODEL: 'model-a',
    FILBOT_AI_BASE_URL: 'https://primary.example/v1',
    FILBOT_AI_MODEL_LIMITS: modelLimits,
    FILBOT_AI_SECONDARY_PROVIDER: 'openai-compatible',
    FILBOT_AI_SECONDARY_MODEL: 'model-b',
    FILBOT_AI_SECONDARY_BASE_URL: 'https://secondary.example/v1',
    FILBOT_AI_SECONDARY_API_KEY_ENV: 'SECONDARY_KEY'
  };
  assert.throws(() => parseAgentConfig([], base), /secondary API key environment variable is empty/u);
  assert.throws(() => parseAgentConfig([], { ...base, SECONDARY_KEY: 'secret', FILBOT_AI_SECONDARY_BASE_URL: 'http://secondary.example/v1' }),
    /Remote secondary API keys require HTTPS/u);
});

test('keeps the existing single-provider configuration backward-compatible', () => {
  const settings = parseAgentConfig([], {});
  assert.equal(settings.secondaryProvider, '');
  assert.equal(settings.secondaryModel, '');
  assert.equal(settings.secondaryBaseUrl, '');
});


test('loads Groq Free model limits, rate limits, budgets and reasoning from environment', () => {
  const limits = { 'openai/gpt-oss-120b': { context: 131072, maxInput: 5800, maxOutput: 65536, margin: 1024 } };
  const settings = parseAgentConfig([], {
    FILBOT_AI_PROVIDER: 'openai-compatible', FILBOT_AI_MODEL: 'openai/gpt-oss-120b',
    FILBOT_AI_BASE_URL: 'https://api.groq.com/openai/v1',
    FILBOT_AI_MODEL_LIMITS: JSON.stringify(limits),
    FILBOT_AI_RATE_LIMITS: JSON.stringify({ global: { requestsPerMinute: 30, tokensPerMinute: 8000 } }),
    FILBOT_AI_BUDGET_MODE: 'strict',
    FILBOT_AI_BUDGETS: JSON.stringify({ models: { 'openai/gpt-oss-120b': { total: 200000 } } }),
    FILBOT_AI_REASONING_EFFORT: 'low', FILBOT_AI_DIRECT_TOOL_SELECTION: 'true',
    FILBOT_AI_MAX_QUEUED: '128', FILBOT_AI_MAX_ACTIVE: '8',
    FILBOT_AI_MAX_PER_MODEL: '4', FILBOT_AI_MAX_PER_CATEGORY: '64',
    FILBOT_AI_CHAT_MAX_OUTPUT_TOKENS: '2048', FILBOT_AI_TOOL_MAX_OUTPUT_TOKENS: '2048'
  });
  assert.deepEqual(settings.modelLimits, limits);
  assert.deepEqual(settings.aiRateLimits.global, { requestsPerMinute: 30, tokensPerMinute: 8000 });
  assert.equal(settings.aiBudgets.models['openai/gpt-oss-120b'].total, 200000);
  assert.equal(settings.reasoningEffort, 'low');
  assert.equal(settings.directToolSelection, true);
  assert.equal(settings.maxActive, 8);
  assert.equal(settings.chatMaxOutputTokens, 2048);
  assert.equal(settings.chatToolMaxOutputTokens, 2048);

  const customLimits = { 'openai/gpt-oss-120b': { context: 8192, maxInput: 7000, maxOutput: 1024 } };
  const custom = parseAgentConfig([], {
    FILBOT_AI_PROVIDER: 'openai-compatible', FILBOT_AI_MODEL: 'openai/gpt-oss-120b',
    FILBOT_AI_BASE_URL: 'https://api.groq.com/openai/v1',
    FILBOT_AI_MODEL_LIMITS: JSON.stringify(customLimits)
  });
  assert.deepEqual(custom.modelLimits, customLimits);
  assert.equal(custom.reasoningEffort, '');
});


test('separates per-request timeout from the complete multi-step AI turn timeout', () => {
  const defaults = parseAgentConfig([], {});
  assert.equal(defaults.timeoutMs, 10000);
  assert.equal(defaults.queueTimeoutMs, 90000);
  assert.equal(defaults.turnTimeoutMs, 300000);
  assert.equal(defaults.reasoningEffort, '');

  assert.equal(parseAgentConfig(['--ai-timeout', '30000', '--ai-turn-timeout', '180000'], {}).timeoutMs, 30000);
  assert.equal(parseAgentConfig(['--ai-timeout', '30000', '--ai-turn-timeout', '180000'], {}).turnTimeoutMs, 180000);
  assert.equal(parseAgentConfig([], {
    FILBOT_AI_TIMEOUT: '25000',
    FILBOT_AI_TURN_TIMEOUT: '150000'
  }).turnTimeoutMs, 150000);
  assert.equal(parseAgentConfig(['--agent-config', 'settings.json'], {},
    () => '{"turnTimeoutMs":210000}').turnTimeoutMs, 210000);

  assert.throws(() => parseAgentConfig([], { FILBOT_AI_TURN_TIMEOUT: '999' }), /AI turn timeout/u);
  assert.throws(() => parseAgentConfig([], { FILBOT_AI_TURN_TIMEOUT: '600001' }), /AI turn timeout/u);
  assert.throws(() => parseAgentConfig(['--ai-turn-timeout', '12000000'], {}), /AI turn timeout/u);
});

test('direct tool selection defaults on and can be controlled through env or JSON', () => {
  assert.equal(parseAgentConfig([], {}).directToolSelection, true);
  assert.equal(parseAgentConfig([], { FILBOT_AI_DIRECT_TOOL_SELECTION: 'false' }).directToolSelection, false);
  assert.equal(parseAgentConfig([], { FILBOT_AI_DIRECT_TOOL_SELECTION: '1' }).directToolSelection, true);
  assert.equal(parseAgentConfig(['--agent-config', 'settings.json'], {}, () => '{"directToolSelection":false}').directToolSelection, false);
  assert.throws(() => parseAgentConfig([], { FILBOT_AI_DIRECT_TOOL_SELECTION: 'maybe' }), /FILBOT_AI_DIRECT_TOOL_SELECTION/u);
});

test('owner-only mode defaults off and accepts the environment, JSON, and CLI flag', () => {
  assert.equal(parseAgentConfig([], {}).ownerOnly, false);
  assert.equal(parseAgentConfig([], { FILBOT_OWNER_ONLY: 'true' }).ownerOnly, true);
  assert.equal(parseAgentConfig([], { FILBOT_OWNER_ONLY: '1' }).ownerOnly, true);
  assert.equal(parseAgentConfig([], { FILBOT_OWNER_ONLY: 'false' }).ownerOnly, false);
  assert.equal(parseAgentConfig(['--owner-only'], {}).ownerOnly, true);
  assert.equal(parseAgentConfig(['--agent-config', 'settings.json'], {}, () => '{"ownerOnly":true}').ownerOnly, true);
  assert.equal(parseAgentConfig(['--owner-only'], { FILBOT_OWNER_ONLY: 'false' }).ownerOnly, true);
  assert.throws(() => parseAgentConfig([], { FILBOT_OWNER_ONLY: 'sometimes' }), /FILBOT_OWNER_ONLY/u);
  assert.throws(() => parseAgentConfig([], {}, () => '{"ownerOnly":"yes"}'), /ownerOnly must be a boolean/u);
});

test('parses a multi-endpoint pool with the same model and independent API credentials', () => {
  const endpoints = [
    { id: 'api-one', provider: 'openai-compatible', model: 'model-a', baseUrl: 'https://one.example/v1', apiKeyEnv: 'KEY_ONE' },
    { id: 'api-two', provider: 'openai-compatible', model: 'model-a', baseUrl: 'https://two.example/v1', apiKeyEnv: 'KEY_TWO' },
    { id: 'api-three', provider: 'openai-compatible', model: 'model-b', baseUrl: 'https://three.example/v1', apiKeyEnv: 'KEY_THREE' }
  ];
  const settings = parseAgentConfig([], {
    FILBOT_AI_ENDPOINTS: JSON.stringify(endpoints),
    FILBOT_AI_MODEL_LIMITS: modelLimits,
    FILBOT_AI_BUDGET_MODE: 'strict',
    FILBOT_AI_BUDGETS: JSON.stringify({ providers: {
      'api-one': { total: 10000, requests: 100 }, 'api-two': { total: 10000 }, 'api-three': { total: 10000 }
    } }),
    KEY_ONE: 'secret-one', KEY_TWO: 'secret-two', KEY_THREE: 'secret-three'
  });
  assert.equal(settings.endpoints.length, 3);
  assert.deepEqual(settings.endpoints.map(item => item.id), ['api-one', 'api-two', 'api-three']);
  assert.equal(settings.model, 'model-a');
  assert.equal(settings.provider, 'openai-compatible');
  assert.equal(settings.baseUrl, 'https://one.example/v1');
  assert.equal(settings.endpoints[1].model, 'model-a');
});

test('selects a dedicated profile-analysis endpoint independently from the primary chat endpoint', () => {
  const endpoints = [
    { id: 'chat-gateway', provider: 'openai-compatible', model: 'model-a', baseUrl: 'https://chat.example/v1', apiKeyEnv: 'CHAT_KEY' },
    { id: 'profile-engine', provider: 'ollama', model: 'model-b', baseUrl: 'http://127.0.0.1:11434', apiKeyEnv: '' }
  ];
  const env = {
    FILBOT_AI_ENDPOINTS: JSON.stringify(endpoints),
    FILBOT_AI_MODEL_LIMITS: modelLimits,
    FILBOT_AI_PROFILE_ANALYSIS_ENDPOINT: 'profile-engine',
    CHAT_KEY: 'chat-secret'
  };
  const settings = parseAgentConfig([], env);
  assert.equal(settings.endpoints[0].id, 'chat-gateway');
  assert.equal(settings.profileAnalysisEndpointId, 'profile-engine');

  const cli = parseAgentConfig(['--ai-profile-analysis-endpoint', 'profile-engine'], {
    ...env,
    FILBOT_AI_PROFILE_ANALYSIS_ENDPOINT: undefined
  });
  assert.equal(cli.profileAnalysisEndpointId, 'profile-engine');

  assert.throws(() => parseAgentConfig([], { ...env, FILBOT_AI_PROFILE_ANALYSIS_ENDPOINT: 'missing' }),
    /must match an ID in FILBOT_AI_ENDPOINTS/u);
  assert.throws(() => parseAgentConfig([], {
    FILBOT_AI_PROFILE_ANALYSIS_ENDPOINT: 'profile-engine'
  }), /must match an ID in FILBOT_AI_ENDPOINTS/u);
});

test('rejects duplicate endpoint IDs, missing credentials and mixed legacy endpoint config', () => {
  const base = {
    FILBOT_AI_MODEL_LIMITS: modelLimits,
    FILBOT_AI_ENDPOINTS: JSON.stringify([
      { id: 'api-one', provider: 'openai-compatible', model: 'model-a', baseUrl: 'https://one.example/v1', apiKeyEnv: 'KEY_ONE' },
      { id: 'api-one', provider: 'openai-compatible', model: 'model-a', baseUrl: 'https://two.example/v1', apiKeyEnv: 'KEY_TWO' }
    ]),
    KEY_ONE: 'one', KEY_TWO: 'two'
  };
  assert.throws(() => parseAgentConfig([], base), /Invalid AI endpoint definition/u);
  const single = [{ id: 'api-one', provider: 'openai-compatible', model: 'model-a', baseUrl: 'https://one.example/v1', apiKeyEnv: 'KEY_ONE' }];
  assert.throws(() => parseAgentConfig([], { ...base, FILBOT_AI_ENDPOINTS: JSON.stringify(single) }), /API key environment variable is empty/u);
  assert.throws(() => parseAgentConfig([], { ...base, FILBOT_AI_ENDPOINTS: JSON.stringify(single), KEY_ONE: 'one',
    FILBOT_AI_SECONDARY_PROVIDER: 'openai-compatible' }), /either FILBOT_AI_ENDPOINTS/u);
});

test('parses configurable operating hours and faster chat outbox pacing', () => {
  const settings = parseAgentConfig([], {
    FILBOT_SCHEDULE_ENABLED: 'true',
    FILBOT_SCHEDULE_ONLINE_TIME: '12:00',
    FILBOT_SCHEDULE_OFFLINE_TIME: '00:00',
    FILBOT_SCHEDULE_TIMEZONE: 'Europe/Stockholm',
    FILBOT_OFFLINE_CHAT_LOGGING_ENABLED: 'true',
    FILBOT_CHAT_SEND_INTERVAL_MS: '1200',
    FILBOT_CHAT_INPUT_COOLDOWN: '1000'
  });
  assert.equal(settings.scheduleEnabled, true);
  assert.equal(settings.scheduleOnlineTime, '12:00');
  assert.equal(settings.scheduleOfflineTime, '00:00');
  assert.equal(settings.scheduleTimeZone, 'Europe/Stockholm');
  assert.equal(settings.offlineChatLoggingEnabled, true);
  assert.equal(settings.chatSendIntervalMs, 1200);
  assert.equal(settings.chatInputCooldownMs, 1000);
  assert.throws(() => parseAgentConfig([], { FILBOT_SCHEDULE_ENABLED: 'sometimes' }), /FILBOT_SCHEDULE_ENABLED/u);
  assert.throws(() => parseAgentConfig([], { FILBOT_SCHEDULE_ONLINE_TIME: '25:00' }), /Schedule times/u);
});


test('accepts a dedicated player-profile analysis token budget category', () => {
  const settings = parseAgentConfig([], {
    FILBOT_AI_BUDGETS: JSON.stringify({
      categories: { profile_analysis: { total: 120000, requests: 100 } }
    })
  });
  assert.equal(settings.aiBudgets.categories.profile_analysis.total, 120000);
  assert.equal(settings.aiBudgets.categories.profile_analysis.requests, 100);
});
