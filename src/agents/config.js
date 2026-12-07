'use strict';

const fs = require('node:fs');
const { isValidPlayerName } = require('../behavior/follow-recovery');
const FIELDS = {
  '--agent': ['mode', 'FILBOT_AGENT'],
  '--goal': ['goal', 'FILBOT_AGENT_GOAL'],
  '--profile': ['profile', 'FILBOT_PROFILE'],
  '--profile-dir': ['profileDir', 'FILBOT_PROFILE_DIR'],
  '--chat-cooldown': ['chatCooldownMs', 'FILBOT_CHAT_COOLDOWN'],
  '--chat-mode': ['chatMode', 'FILBOT_CHAT_MODE'],
  '--social-identity-policy': ['socialIdentityPolicy', 'FILBOT_SOCIAL_IDENTITY_POLICY'],
  '--social-mode': ['socialMode', 'FILBOT_SOCIAL_MODE'],
  '--memory-shutdown-timeout': ['memoryShutdownTimeoutMs', 'FILBOT_MEMORY_SHUTDOWN_TIMEOUT'],
  '--social-memory-dir': ['socialMemoryDir', 'FILBOT_SOCIAL_MEMORY_DIR'],
  '--ai-provider': ['provider', 'FILBOT_AI_PROVIDER'],
  '--ai-model': ['model', 'FILBOT_AI_MODEL'],
  '--ai-base-url': ['baseUrl', 'FILBOT_AI_BASE_URL'],
  '--ai-api-key-env': ['apiKeyEnv', 'FILBOT_AI_API_KEY_ENV'],
  '--ai-timeout': ['timeoutMs', 'FILBOT_AI_TIMEOUT'],
  '--decision-interval': ['intervalMs', 'FILBOT_DECISION_INTERVAL'],
  '--agent-config': ['configPath', 'FILBOT_AGENT_CONFIG']
};

function parseAgentConfig(args = [], env = process.env, readFile = fs.readFileSync) {
  const cli = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--allow-world-changes') { cli.allowWorldChanges = true; continue; }
    const field = FIELDS[args[i]];
    if (!field || i + 1 >= args.length || args[i + 1].startsWith('--')) throw new Error('Invalid agent option or missing value: ' + args[i]);
    cli[field[0]] = args[++i];
  }
  const configPath = cli.configPath || env.FILBOT_AGENT_CONFIG;
  let file = {};
  if (configPath) {
    try { file = JSON.parse(readFile(configPath, 'utf8')); } catch (_) { throw new Error('Cannot read agent configuration file'); }
    if (!file || typeof file !== 'object' || Array.isArray(file)) throw new Error('Agent configuration must be an object');
    const allowed = new Set(Object.values(FIELDS).map(field => field[0]).filter(field => field !== 'configPath'));
    if (Object.keys(file).some(key => !allowed.has(key))) throw new Error('Unknown agent configuration field');
  }
  const settings = { allowWorldChanges: false, mode: 'default', goal: '', profile: 'default', profileDir: '', chatCooldownMs: 60000, chatMode: 'canned', socialMode: 'off', socialIdentityPolicy: 'disabled', memoryShutdownTimeoutMs: 10000, socialMemoryDir: '', provider: 'ollama', model: '', baseUrl: '', apiKeyEnv: '', timeoutMs: 10000, intervalMs: 10000 };
  Object.assign(settings, file);
  for (const [key, variable] of Object.values(FIELDS)) if (key !== 'configPath' && env[variable] !== undefined) settings[key] = env[variable];
  Object.assign(settings, Object.fromEntries(Object.entries(cli).filter(([key]) => key !== 'configPath')));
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
  if (!['off', 'canned', 'ai'].includes(settings.chatMode)) throw new Error('Chat mode must be off, canned, or ai');
  if (!['disabled', 'session'].includes(settings.socialIdentityPolicy)) throw new Error('Social identity policy must be disabled or session');
  if (!['off', 'quiet', 'balanced', 'active'].includes(settings.socialMode)) throw new Error('Social mode must be off, quiet, balanced, or active');
  settings.memoryShutdownTimeoutMs = Number(settings.memoryShutdownTimeoutMs);
  if (!Number.isInteger(settings.memoryShutdownTimeoutMs) || settings.memoryShutdownTimeoutMs < 1000 || settings.memoryShutdownTimeoutMs > 120000) throw new Error('Memory shutdown timeout must be 1000–120000 ms');
  if (typeof settings.socialMemoryDir !== 'string' || settings.socialMemoryDir.length > 1024 || /[\x00-\x1f\x7f]/.test(settings.socialMemoryDir)) throw new Error('Invalid social memory directory');
  settings.target = follow ? follow[1] : null;
  settings.craftGoal = craft ? { item: craft[1], count: Number(craft[2]) } : null;
  if (!['ollama', 'openai-compatible'].includes(settings.provider)) throw new Error('Provider must be ollama or openai-compatible');
  if (!settings.baseUrl && settings.provider === 'ollama') settings.baseUrl = 'http://127.0.0.1:11434';
  if (typeof settings.model !== 'string' || settings.model.length > 128 || /[\x00-\x1f\x7f]/.test(settings.model)) throw new Error('Invalid model');
  if (typeof settings.baseUrl !== 'string' || settings.baseUrl.length > 2048) throw new Error('Invalid AI base URL');
  if (typeof settings.apiKeyEnv !== 'string' || (settings.apiKeyEnv && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(settings.apiKeyEnv))) throw new Error('Invalid API key environment variable name');
  settings.timeoutMs = Number(settings.timeoutMs);
  settings.intervalMs = Number(settings.intervalMs);
  if (!Number.isInteger(settings.timeoutMs) || settings.timeoutMs < 100 || settings.timeoutMs > 60000) throw new Error('AI timeout must be 100–60000 ms');
  if (!Number.isInteger(settings.intervalMs) || settings.intervalMs < 1000 || settings.intervalMs > 300000) throw new Error('Decision interval must be 1000–300000 ms');
  if (settings.mode !== 'default' || settings.chatMode === 'ai') {
    if (!settings.model || !settings.baseUrl) throw new Error('AI agent modes or AI chat require --ai-model and --ai-base-url');
    if (settings.apiKeyEnv && !env[settings.apiKeyEnv]) throw new Error('Configured API key environment variable is empty');
  }
  if (settings.baseUrl) {
    let url;
    try { url = new URL(settings.baseUrl); } catch (_) { throw new Error('Invalid AI base URL'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('AI base URL must be HTTP(S) without credentials, query or fragment');
    if (settings.apiKeyEnv && url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Remote API keys require HTTPS');
    settings.baseUrl = url.toString().replace(/\/+$/, '');
  }
  return settings;
}
module.exports = { parseAgentConfig };
