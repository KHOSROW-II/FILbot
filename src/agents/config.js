'use strict';

const fs = require('node:fs');
const { isValidPlayerName } = require('../behavior/follow-recovery');
const FIELDS = {
  '--agent': ['mode', 'FILBOT_AGENT'],
  '--goal': ['goal', 'FILBOT_AGENT_GOAL'],
  '--profile': ['profile', 'FILBOT_PROFILE'],
  '--profile-dir': ['profileDir', 'FILBOT_PROFILE_DIR'],
  '--chat-cooldown': ['chatCooldownMs', 'FILBOT_CHAT_COOLDOWN'],
  '--chat-input-cooldown': ['chatInputCooldownMs', 'FILBOT_CHAT_INPUT_COOLDOWN'],
  '--chat-max-requests-per-minute': ['chatMaxRequestsPerMinute', 'FILBOT_CHAT_MAX_REQUESTS_PER_MINUTE'],
  '--chat-max-concurrent-requests': ['chatMaxConcurrentRequests', 'FILBOT_CHAT_MAX_CONCURRENT_REQUESTS'],
  '--chat-send-interval': ['chatSendIntervalMs', 'FILBOT_CHAT_SEND_INTERVAL_MS'],
  '--schedule-online-time': ['scheduleOnlineTime', 'FILBOT_SCHEDULE_ONLINE_TIME'],
  '--schedule-offline-time': ['scheduleOfflineTime', 'FILBOT_SCHEDULE_OFFLINE_TIME'],
  '--schedule-timezone': ['scheduleTimeZone', 'FILBOT_SCHEDULE_TIMEZONE'],
  '--chat-mode': ['chatMode', 'FILBOT_CHAT_MODE'],
  '--social-identity-policy': ['socialIdentityPolicy', 'FILBOT_SOCIAL_IDENTITY_POLICY'],
  '--chat-control-users': ['chatControlUsers', 'FILBOT_CHAT_CONTROL_USERS'],
  '--social-mode': ['socialMode', 'FILBOT_SOCIAL_MODE'],
  '--memory-shutdown-timeout': ['memoryShutdownTimeoutMs', 'FILBOT_MEMORY_SHUTDOWN_TIMEOUT'],
  '--social-memory-dir': ['socialMemoryDir', 'FILBOT_SOCIAL_MEMORY_DIR'],
  '--ai-provider': ['provider', 'FILBOT_AI_PROVIDER'],
  '--ai-model': ['model', 'FILBOT_AI_MODEL'],
  '--ai-base-url': ['baseUrl', 'FILBOT_AI_BASE_URL'],
  '--ai-api-key-env': ['apiKeyEnv', 'FILBOT_AI_API_KEY_ENV'],
  '--ai-secondary-provider': ['secondaryProvider', 'FILBOT_AI_SECONDARY_PROVIDER'],
  '--ai-secondary-model': ['secondaryModel', 'FILBOT_AI_SECONDARY_MODEL'],
  '--ai-secondary-base-url': ['secondaryBaseUrl', 'FILBOT_AI_SECONDARY_BASE_URL'],
  '--ai-secondary-api-key-env': ['secondaryApiKeyEnv', 'FILBOT_AI_SECONDARY_API_KEY_ENV'],
  '--ai-endpoints': ['endpoints', 'FILBOT_AI_ENDPOINTS'],
  '--ai-profile-analysis-endpoint': ['profileAnalysisEndpointId', 'FILBOT_AI_PROFILE_ANALYSIS_ENDPOINT'],
  '--ai-timeout': ['timeoutMs', 'FILBOT_AI_TIMEOUT'],
  '--ai-queue-timeout': ['queueTimeoutMs', 'FILBOT_AI_QUEUE_TIMEOUT'],
  '--ai-turn-timeout': ['turnTimeoutMs', 'FILBOT_AI_TURN_TIMEOUT'],
  '--ai-reasoning-effort': ['reasoningEffort', 'FILBOT_AI_REASONING_EFFORT'],
  '--ai-max-queued': ['maxQueued', 'FILBOT_AI_MAX_QUEUED'],
  '--ai-max-active': ['maxActive', 'FILBOT_AI_MAX_ACTIVE'],
  '--ai-max-per-model': ['maxPerModel', 'FILBOT_AI_MAX_PER_MODEL'],
  '--ai-max-per-category': ['maxPerCategory', 'FILBOT_AI_MAX_PER_CATEGORY'],
  '--ai-chat-max-output-tokens': ['chatMaxOutputTokens', 'FILBOT_AI_CHAT_MAX_OUTPUT_TOKENS'],
  '--ai-tool-max-output-tokens': ['chatToolMaxOutputTokens', 'FILBOT_AI_TOOL_MAX_OUTPUT_TOKENS'],
  '--ai-model-limits': ['modelLimits', 'FILBOT_AI_MODEL_LIMITS'],
  '--ai-rate-limits': ['aiRateLimits', 'FILBOT_AI_RATE_LIMITS'],
  '--ai-budget-mode': ['aiBudgetMode', 'FILBOT_AI_BUDGET_MODE'],
  '--ai-usage-dir': ['aiUsageDir', 'FILBOT_AI_USAGE_DIR'],
  '--decision-interval': ['intervalMs', 'FILBOT_DECISION_INTERVAL'],
  '--agent-config': ['configPath', 'FILBOT_AGENT_CONFIG']
};

function validateTokenBudgets(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['global', 'providers', 'models', 'categories'].includes(key))) throw new Error('Invalid AI token budgets');
  const validateLimits = limits => {
    if (!limits || typeof limits !== 'object' || Array.isArray(limits) || Object.keys(limits).some(key => !['input', 'output', 'total', 'requests'].includes(key))) throw new Error('Invalid AI token budget scope');
    for (const amount of Object.values(limits)) if (amount !== null && (!Number.isSafeInteger(amount) || amount < 0)) throw new Error('AI token budgets must be non-negative safe integers or null');
  };
  validateLimits(value.global === undefined ? {} : value.global);
  for (const field of ['providers', 'models', 'categories']) if (value[field] !== undefined && (!value[field] || typeof value[field] !== 'object' || Array.isArray(value[field]) || Object.keys(value[field]).length > 128)) throw new Error('Invalid AI token budget scopes');
  for (const [key, limits] of Object.entries(value.providers || {})) {
    if (!/^[a-z0-9][a-z0-9._-]{1,63}$/u.test(key)) throw new Error('Invalid provider budget key');
    validateLimits(limits);
  }
  for (const [key, limits] of Object.entries(value.models || {})) {
    if (!key || key.length > 128 || /[\x00-\x20\x7f]/u.test(key)) throw new Error('Invalid model budget key');
    validateLimits(limits);
  }
  for (const [key, limits] of Object.entries(value.categories || {})) {
    if (!['profile_analysis', 'interactive_chat', 'agent_decision', 'background', 'maintenance'].includes(key)) throw new Error('Invalid AI request category budget');
    validateLimits(limits);
  }
}
function validateRateLimits(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['global', 'providers'].includes(key))) throw new Error('Invalid AI rate limits');
  const validateScope = scope => {
    if (!scope || typeof scope !== 'object' || Array.isArray(scope) || Object.keys(scope).some(key => !['requestsPerMinute', 'tokensPerMinute'].includes(key))) throw new Error('Invalid AI rate-limit scope');
    for (const amount of Object.values(scope)) if (amount !== null && (!Number.isSafeInteger(amount) || amount < 1 || amount > 100000000)) throw new Error('AI rate limits must be positive safe integers or null');
  };
  validateScope(value.global === undefined ? {} : value.global);
  if (value.providers !== undefined && (!value.providers || typeof value.providers !== 'object' || Array.isArray(value.providers) || Object.keys(value.providers).length > 128)) throw new Error('Invalid AI provider rate limits');
  for (const [key, scope] of Object.entries(value.providers || {})) {
    if (!/^[a-z0-9][a-z0-9._-]{1,63}$/u.test(key)) throw new Error('Invalid provider rate-limit key');
    validateScope(scope);
  }
}
function parseAgentConfig(args = [], env = process.env, readFile = fs.readFileSync) {
  const cli = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--allow-world-changes') { cli.allowWorldChanges = true; continue; }
    if (args[i] === '--allow-creative-follow-flight') { cli.mirrorCreativeFlight = true; continue; }
    if (args[i] === '--owner-only') { cli.ownerOnly = true; continue; }
    const field = FIELDS[args[i]];
    if (!field || i + 1 >= args.length || args[i + 1].startsWith('--')) throw new Error('Invalid agent option or missing value: ' + args[i]);
    cli[field[0]] = args[++i];
  }
  const configPath = cli.configPath || env.FILBOT_AGENT_CONFIG;
  let file = {};
  if (configPath) {
    try { file = JSON.parse(readFile(configPath, 'utf8')); } catch (_) { throw new Error('Cannot read agent configuration file'); }
    if (!file || typeof file !== 'object' || Array.isArray(file)) throw new Error('Agent configuration must be an object');
    const allowed = new Set([...Object.values(FIELDS).map(field => field[0]).filter(field => field !== 'configPath'), 'mirrorCreativeFlight', 'ownerOnly', 'directToolSelection', 'aiBudgets', 'aiRateLimits']);
    if (Object.keys(file).some(key => !allowed.has(key))) throw new Error('Unknown agent configuration field');
  }
  const settings = { allowWorldChanges: false, mirrorCreativeFlight: false, ownerOnly: false, directToolSelection: true, mode: 'default', goal: 'auto', profile: 'default', profileDir: '', chatCooldownMs: 10000, chatInputCooldownMs: 5000, chatMaxRequestsPerMinute: 20, chatMaxConcurrentRequests: 4, chatSendIntervalMs: 1500, chatMode: 'canned', socialMode: 'balanced', socialIdentityPolicy: 'disabled', memoryShutdownTimeoutMs: 10000, socialMemoryDir: '', chatControlUsers: [], provider: 'ollama', model: '', baseUrl: '', apiKeyEnv: '', secondaryProvider: '', secondaryModel: '', secondaryBaseUrl: '', secondaryApiKeyEnv: '', endpoints: [], profileAnalysisEndpointId: '', scheduleEnabled: false, scheduleOnlineTime: '12:00', scheduleOfflineTime: '00:00', scheduleTimeZone: 'system', offlineChatLoggingEnabled: true, timeoutMs: 10000, queueTimeoutMs: 90000, turnTimeoutMs: 300000, reasoningEffort: '', maxQueued: 128, maxActive: 8, maxPerModel: 4, maxPerCategory: 64, chatMaxOutputTokens: 2048, chatToolMaxOutputTokens: 2048, intervalMs: 10000, modelLimits: {}, aiBudgetMode: 'warn', aiBudgets: {}, aiRateLimits: {}, aiUsageDir: '' };
  Object.assign(settings, file);
  if (env.FILBOT_MIRROR_CREATIVE_FLIGHT !== undefined) {
    const value = String(env.FILBOT_MIRROR_CREATIVE_FLIGHT).trim().toLowerCase();
    if (!['1', '0', 'true', 'false', 'yes', 'no'].includes(value)) throw new Error('FILBOT_MIRROR_CREATIVE_FLIGHT must be true or false');
    settings.mirrorCreativeFlight = ['1', 'true', 'yes'].includes(value);
  }
  if (env.FILBOT_OWNER_ONLY !== undefined) {
    const value = String(env.FILBOT_OWNER_ONLY).trim().toLowerCase();
    if (!['1', '0', 'true', 'false', 'yes', 'no'].includes(value)) throw new Error('FILBOT_OWNER_ONLY must be true or false');
    settings.ownerOnly = ['1', 'true', 'yes'].includes(value);
  }
  for (const [envName, settingName] of [
    ['FILBOT_SCHEDULE_ENABLED', 'scheduleEnabled'],
    ['FILBOT_OFFLINE_CHAT_LOGGING_ENABLED', 'offlineChatLoggingEnabled']
  ]) {
    if (env[envName] !== undefined) {
      const value = String(env[envName]).trim().toLowerCase();
      if (!['1', '0', 'true', 'false', 'yes', 'no'].includes(value)) throw new Error(envName + ' must be true or false');
      settings[settingName] = ['1', 'true', 'yes'].includes(value);
    }
  }
  if (typeof settings.scheduleEnabled !== 'boolean' || typeof settings.offlineChatLoggingEnabled !== 'boolean') {
    throw new Error('Schedule and offline chat logging flags must be booleans');
  }
  if (env.FILBOT_AI_DIRECT_TOOL_SELECTION !== undefined) {
    const value = String(env.FILBOT_AI_DIRECT_TOOL_SELECTION).trim().toLowerCase();
    if (!['1', '0', 'true', 'false', 'yes', 'no'].includes(value)) throw new Error('FILBOT_AI_DIRECT_TOOL_SELECTION must be true or false');
    settings.directToolSelection = ['1', 'true', 'yes'].includes(value);
  }
  if (typeof settings.directToolSelection !== 'boolean') throw new Error('directToolSelection must be a boolean');
  for (const [key, variable] of Object.values(FIELDS)) if (key !== 'configPath' && env[variable] !== undefined) settings[key] = env[variable];
  Object.assign(settings, Object.fromEntries(Object.entries(cli).filter(([key]) => key !== 'configPath')));
  if (typeof settings.scheduleOnlineTime !== 'string' || !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/u.test(settings.scheduleOnlineTime) ||
      typeof settings.scheduleOfflineTime !== 'string' || !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/u.test(settings.scheduleOfflineTime) ||
      settings.scheduleOnlineTime === settings.scheduleOfflineTime) throw new Error('Schedule times must be different HH:MM values');
  if (typeof settings.scheduleTimeZone !== 'string' || settings.scheduleTimeZone.length > 128) throw new Error('Invalid schedule time zone');
  if (settings.scheduleTimeZone !== 'system') {
    try { new Intl.DateTimeFormat('en', { timeZone: settings.scheduleTimeZone }).format(new Date()); }
    catch (_) { throw new Error('Invalid schedule time zone'); }
  }
  for (const key of ['modelLimits', 'endpoints']) {
    if (typeof settings[key] === 'string') { try { settings[key] = JSON.parse(settings[key]); } catch (_) { throw new Error('Invalid AI model limits JSON'); } }
  }
  if (cli.aiRateLimits !== undefined || env.FILBOT_AI_RATE_LIMITS !== undefined) {
    try { settings.aiRateLimits = JSON.parse(settings.aiRateLimits); } catch (_) { throw new Error('Invalid AI rate limits JSON'); }
  }
  if (env.FILBOT_AI_BUDGETS !== undefined) {
    try { settings.aiBudgets = JSON.parse(env.FILBOT_AI_BUDGETS); } catch (_) { throw new Error('Invalid AI token budgets JSON'); }
  }
  if (typeof settings.mirrorCreativeFlight !== 'boolean') throw new Error('mirrorCreativeFlight must be a boolean');
  if (typeof settings.ownerOnly !== 'boolean') throw new Error('ownerOnly must be a boolean');
  if (!['default', 'llm', 'hybrid', 'assisted'].includes(settings.mode)) throw new Error('Invalid agent mode');
  if (typeof settings.goal !== 'string') throw new Error('Goal must be a string');
  const follow = /^follow:([A-Za-z0-9_]{1,16})$/.exec(settings.goal);
  const craft = /^craft:(stick|crafting_table):([1-9][0-9]?)$/.exec(settings.goal);
  if (settings.goal && !['auto', 'collect_logs', 'obtain_wooden_pickaxe'].includes(settings.goal) && !(follow && isValidPlayerName(follow[1])) && !(craft && Number(craft[2]) <= 64)) {
    throw new Error('Goal must be empty, auto, collect_logs, obtain_wooden_pickaxe, follow:PLAYER, craft:stick:1..64, or craft:crafting_table:1..64; other tool progression goals are not implemented');
  }
  if (typeof settings.profile !== 'string' || !/^[a-z0-9][a-z0-9_-]{1,47}$/.test(settings.profile)) throw new Error('Invalid profile id');
  if (typeof settings.profileDir !== 'string' || settings.profileDir.length > 1024) throw new Error('Invalid profile directory');
  settings.chatCooldownMs = Number(settings.chatCooldownMs);
  if (!Number.isInteger(settings.chatCooldownMs) || settings.chatCooldownMs < 10000 || settings.chatCooldownMs > 600000) throw new Error('Chat cooldown must be 10000–600000 ms');
  settings.chatInputCooldownMs = Number(settings.chatInputCooldownMs);
  settings.chatMaxRequestsPerMinute = Number(settings.chatMaxRequestsPerMinute);
  settings.chatMaxConcurrentRequests = Number(settings.chatMaxConcurrentRequests);
  settings.chatSendIntervalMs = Number(settings.chatSendIntervalMs);
  if (!Number.isInteger(settings.chatInputCooldownMs) || settings.chatInputCooldownMs < 1000 || settings.chatInputCooldownMs > 60000) throw new Error('Chat input cooldown must be 1000–60000 ms');
  if (!Number.isInteger(settings.chatMaxRequestsPerMinute) || settings.chatMaxRequestsPerMinute < 1 || settings.chatMaxRequestsPerMinute > 600) throw new Error('Chat maximum requests per minute must be 1–600');
  if (!Number.isInteger(settings.chatMaxConcurrentRequests) || settings.chatMaxConcurrentRequests < 1 || settings.chatMaxConcurrentRequests > 16) throw new Error('Chat maximum concurrent requests must be 1–16');
  if (!Number.isInteger(settings.chatSendIntervalMs) || settings.chatSendIntervalMs < 500 || settings.chatSendIntervalMs > 60000) throw new Error('Chat send interval must be 500–60000 ms');
  if (!['off', 'canned', 'ai'].includes(settings.chatMode)) throw new Error('Chat mode must be off, canned, or ai');
  if (!['disabled', 'session'].includes(settings.socialIdentityPolicy)) throw new Error('Social identity policy must be disabled or session');
  if (typeof settings.chatControlUsers === 'string') {
    settings.chatControlUsers = settings.chatControlUsers.split(',').map(value => value.trim()).filter(Boolean);
  }
  if (!Array.isArray(settings.chatControlUsers) || settings.chatControlUsers.length > 64 ||
      settings.chatControlUsers.some(name => typeof name !== 'string' || !/^[A-Za-z0-9_]{1,16}$/u.test(name))) {
    throw new Error('Chat control users must be a comma-separated list or array of up to 64 Minecraft usernames');
  }
  settings.chatControlUsers = [...new Set(settings.chatControlUsers.map(name => name.toLowerCase()))];
  if (!['off', 'quiet', 'balanced', 'active'].includes(settings.socialMode)) throw new Error('Social mode must be off, quiet, balanced, or active');
  settings.memoryShutdownTimeoutMs = Number(settings.memoryShutdownTimeoutMs);
  if (!Number.isInteger(settings.memoryShutdownTimeoutMs) || settings.memoryShutdownTimeoutMs < 1000 || settings.memoryShutdownTimeoutMs > 120000) throw new Error('Memory shutdown timeout must be 1000–120000 ms');
  if (typeof settings.socialMemoryDir !== 'string' || settings.socialMemoryDir.length > 1024 || /[\x00-\x1f\x7f]/.test(settings.socialMemoryDir)) throw new Error('Invalid social memory directory');
  settings.target = follow ? follow[1] : null;
  settings.craftGoal = craft ? { item: craft[1], count: Number(craft[2]) } : null;
  if (!Array.isArray(settings.endpoints) || settings.endpoints.length > 32) throw new Error('FILBOT_AI_ENDPOINTS must be a JSON array with at most 32 endpoints');
  const endpointIds = new Set();
  settings.endpoints = settings.endpoints.map((endpoint, index) => {
    if (!endpoint || typeof endpoint !== 'object' || Array.isArray(endpoint) ||
        Object.keys(endpoint).some(key => !['id', 'provider', 'model', 'baseUrl', 'apiKeyEnv'].includes(key))) {
      throw new Error('Invalid AI endpoint at index ' + index);
    }
    const { id, provider, model, baseUrl, apiKeyEnv = '' } = endpoint;
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/u.test(id) || endpointIds.has(id) ||
        !['ollama', 'openai-compatible'].includes(provider) ||
        typeof model !== 'string' || !model || model.length > 128 || /[\\x00-\\x20\\x7f]/u.test(model) ||
        typeof baseUrl !== 'string' || !baseUrl || baseUrl.length > 2048 ||
        typeof apiKeyEnv !== 'string' || (apiKeyEnv && !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(apiKeyEnv))) {
      throw new Error('Invalid AI endpoint definition at index ' + index);
    }
    let url;
    try { url = new URL(baseUrl); } catch (_) { throw new Error('Invalid AI endpoint URL at index ' + index); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error('AI endpoint URL must be HTTP(S) without credentials, query or fragment');
    }
    if (apiKeyEnv && url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      throw new Error('Remote AI API keys require HTTPS');
    }
    if (apiKeyEnv && !env[apiKeyEnv]) throw new Error('Configured API key environment variable is empty for endpoint ' + id);
    if (!Object.hasOwn(settings.modelLimits, model)) {
      throw new Error('AI generation requires explicit model limits for endpoint model ' + model);
    }
    endpointIds.add(id);
    return { id, provider, model, baseUrl: url.toString().replace(/\\/+$/u, ''), apiKeyEnv };
  });
  const endpointsConfigured = settings.endpoints.length > 0;
  if (typeof settings.profileAnalysisEndpointId !== 'string' ||
      (settings.profileAnalysisEndpointId && !/^[a-z0-9][a-z0-9._-]{1,63}$/u.test(settings.profileAnalysisEndpointId))) {
    throw new Error('Invalid profile analysis endpoint ID');
  }
  if (settings.profileAnalysisEndpointId &&
      (!endpointsConfigured || !endpointIds.has(settings.profileAnalysisEndpointId))) {
    throw new Error('FILBOT_AI_PROFILE_ANALYSIS_ENDPOINT must match an ID in FILBOT_AI_ENDPOINTS');
  }
  if (endpointsConfigured) {
    settings.provider = settings.endpoints[0].provider;
    settings.model = settings.endpoints[0].model;
    settings.baseUrl = settings.endpoints[0].baseUrl;
    settings.apiKeyEnv = settings.endpoints[0].apiKeyEnv;
  }
  if (!['ollama', 'openai-compatible'].includes(settings.provider)) throw new Error('Provider must be ollama or openai-compatible');
  if (typeof settings.secondaryProvider !== 'string' || typeof settings.secondaryModel !== 'string' ||
      typeof settings.secondaryBaseUrl !== 'string' || typeof settings.secondaryApiKeyEnv !== 'string') throw new Error('Invalid secondary AI endpoint configuration');
  const secondaryFieldsSet = Boolean(settings.secondaryProvider || settings.secondaryModel || settings.secondaryBaseUrl || settings.secondaryApiKeyEnv);
  if (endpointsConfigured && secondaryFieldsSet) throw new Error('Use either FILBOT_AI_ENDPOINTS or the legacy secondary endpoint settings, not both');
  if (secondaryFieldsSet) {
    if (!['ollama', 'openai-compatible'].includes(settings.secondaryProvider)) throw new Error('Secondary provider must be ollama or openai-compatible');
    if (!settings.secondaryModel || settings.secondaryModel.length > 128 || /[\x00-\x1f\x7f]/u.test(settings.secondaryModel)) throw new Error('A valid secondary AI model is required');
    if (!settings.secondaryBaseUrl && settings.secondaryProvider === 'ollama') settings.secondaryBaseUrl = 'http://127.0.0.1:11434';
    if (!settings.secondaryBaseUrl || settings.secondaryBaseUrl.length > 2048) throw new Error('A secondary AI base URL is required');
    if (settings.secondaryApiKeyEnv && !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(settings.secondaryApiKeyEnv)) throw new Error('Invalid secondary API key environment variable name');
  }
  if (!settings.baseUrl && settings.provider === 'ollama') settings.baseUrl = 'http://127.0.0.1:11434';
  if (typeof settings.model !== 'string' || settings.model.length > 128 || /[\x00-\x1f\x7f]/.test(settings.model)) throw new Error('Invalid model');
  if (typeof settings.baseUrl !== 'string' || settings.baseUrl.length > 2048) throw new Error('Invalid AI base URL');
  if (typeof settings.apiKeyEnv !== 'string' || (settings.apiKeyEnv && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(settings.apiKeyEnv))) throw new Error('Invalid API key environment variable name');
  if (!['off', 'warn', 'strict'].includes(settings.aiBudgetMode)) throw new Error('AI budget mode must be off, warn, or strict');
  if (typeof settings.aiUsageDir !== 'string' || settings.aiUsageDir.length > 1024 || /[\x00-\x1f\x7f]/.test(settings.aiUsageDir)) throw new Error('Invalid AI usage directory');
  if (!settings.modelLimits || typeof settings.modelLimits !== 'object' || Array.isArray(settings.modelLimits) || Object.keys(settings.modelLimits).length > 128) throw new Error('Invalid AI model limits');
  for (const [model, limit] of Object.entries(settings.modelLimits)) {
    if (!model || model.length > 128 || /[\x00-\x20\x7f]/u.test(model) || !limit || typeof limit !== 'object' || Array.isArray(limit) || Object.keys(limit).some(key => !['context', 'maxInput', 'maxOutput', 'margin'].includes(key)) ||
        !Number.isSafeInteger(limit.context) || limit.context < 1 || limit.context > 10000000 || !Number.isSafeInteger(limit.maxInput) || limit.maxInput < 1 || limit.maxInput > limit.context ||
        !Number.isSafeInteger(limit.maxOutput) || limit.maxOutput < 1 || limit.maxOutput > limit.context || (limit.margin !== undefined && (!Number.isSafeInteger(limit.margin) || limit.margin < 0 || limit.margin > limit.context))) throw new Error('Invalid context limit for AI model ' + model);
  }
  if (secondaryFieldsSet && (!settings.model || !settings.baseUrl || !Object.hasOwn(settings.modelLimits, settings.model))) throw new Error('A complete primary AI endpoint and explicit model limits are required when a secondary endpoint is enabled');
  if (secondaryFieldsSet && settings.apiKeyEnv && !env[settings.apiKeyEnv]) throw new Error('Configured primary API key environment variable is empty');
  if (secondaryFieldsSet && !Object.hasOwn(settings.modelLimits, settings.secondaryModel)) throw new Error('AI generation requires explicit context, maxInput and maxOutput limits for the exact secondary model in modelLimits');
  if (secondaryFieldsSet && settings.secondaryApiKeyEnv && !env[settings.secondaryApiKeyEnv]) throw new Error('Configured secondary API key environment variable is empty');
  validateTokenBudgets(settings.aiBudgets);
  validateRateLimits(settings.aiRateLimits);
  if (settings.aiBudgetMode === 'strict') {
    const scopes = [settings.aiBudgets.global || {}, ...Object.values(settings.aiBudgets.providers || {}), ...Object.values(settings.aiBudgets.models || {}), ...Object.values(settings.aiBudgets.categories || {})];
    if (!scopes.some(scope => Object.values(scope).some(amount => Number.isSafeInteger(amount) && amount >= 0))) throw new Error('Strict AI budget mode requires at least one explicit numeric cap in aiBudgets');
  }
  settings.timeoutMs = Number(settings.timeoutMs);
  settings.queueTimeoutMs = Number(settings.queueTimeoutMs);
  settings.turnTimeoutMs = Number(settings.turnTimeoutMs);
  settings.intervalMs = Number(settings.intervalMs);
  if (!Number.isInteger(settings.timeoutMs) || settings.timeoutMs < 100 || settings.timeoutMs > 60000) throw new Error('AI request timeout must be 100–60000 ms');
  if (!Number.isInteger(settings.queueTimeoutMs) || settings.queueTimeoutMs < 1000 || settings.queueTimeoutMs > 120000) throw new Error('AI queue timeout must be 1000–120000 ms');
  if (!Number.isInteger(settings.turnTimeoutMs) || settings.turnTimeoutMs < 1000 || settings.turnTimeoutMs > 600000) throw new Error('AI turn timeout must be 1000–600000 ms');
  if (settings.reasoningEffort !== '' && !['low', 'medium', 'high'].includes(settings.reasoningEffort)) throw new Error('AI reasoning effort must be empty, low, medium, or high');
  if (!Number.isInteger(settings.intervalMs) || settings.intervalMs < 1000 || settings.intervalMs > 300000) throw new Error('Decision interval must be 1000–300000 ms');
  for (const [key, min, max, label] of [
    ['maxQueued', 1, 128, 'AI maximum queued requests'], ['maxActive', 1, 32, 'AI maximum active requests'],
    ['maxPerModel', 1, 32, 'AI maximum requests per model'], ['maxPerCategory', 1, 128, 'AI maximum requests per category'],
    ['chatMaxOutputTokens', 128, 65536, 'AI chat maximum output tokens'], ['chatToolMaxOutputTokens', 128, 65536, 'AI tool maximum output tokens']
  ]) {
    settings[key] = Number(settings[key]);
    if (!Number.isInteger(settings[key]) || settings[key] < min || settings[key] > max) throw new Error(label + ' must be ' + min + '–' + max);
  }
  if (settings.maxPerModel > settings.maxActive) throw new Error('AI maximum requests per model cannot exceed maximum active requests');
  if (settings.maxPerCategory > settings.maxQueued) throw new Error('AI maximum requests per category cannot exceed maximum queued requests');
  if (settings.mode !== 'default' || settings.chatMode === 'ai') {
    if (!settings.model || !settings.baseUrl) throw new Error('AI agent modes or AI chat require --ai-model and --ai-base-url');
    if (!Object.hasOwn(settings.modelLimits, settings.model)) throw new Error('AI generation requires explicit context, maxInput and maxOutput limits for the exact configured model in modelLimits');
    const outputLimit = settings.modelLimits[settings.model].maxOutput;
    if (settings.chatMaxOutputTokens > outputLimit || settings.chatToolMaxOutputTokens > outputLimit) throw new Error('Chat/tool output token settings cannot exceed the configured model maxOutput');
    if (settings.apiKeyEnv && !env[settings.apiKeyEnv]) throw new Error('Configured API key environment variable is empty');
  }
  if (settings.baseUrl) {
    let url;
    try { url = new URL(settings.baseUrl); } catch (_) { throw new Error('Invalid AI base URL'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('AI base URL must be HTTP(S) without credentials, query or fragment');
    if (settings.apiKeyEnv && url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Remote API keys require HTTPS');
    settings.baseUrl = url.toString().replace(/\/+$/, '');
  }
  if (settings.secondaryBaseUrl) {
    let url;
    try { url = new URL(settings.secondaryBaseUrl); } catch (_) { throw new Error('Invalid secondary AI base URL'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Secondary AI base URL must be HTTP(S) without credentials, query or fragment');
    if (settings.secondaryApiKeyEnv && url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Remote secondary API keys require HTTPS');
    settings.secondaryBaseUrl = url.toString().replace(/\/+$/, '');
  }
  return settings;
}
module.exports = { parseAgentConfig };
