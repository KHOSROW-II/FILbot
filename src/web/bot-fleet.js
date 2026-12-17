'use strict';

const path = require('node:path');
const { parseProxyUrl } = require('../behavior/proxy-connector');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { fork } = require('node:child_process');
const { authorizeServer, normalizeHost, normalizePort, formatAuthorizationFailure } = require('../behavior/server-authorization');
const { parseAgentConfig } = require('../agents/config');
const { createPacketWorkerPool } = require('./packet-worker-pool');

const MAX_BOTS = 8;
const MAX_FLAGS_LENGTH = 8192;
const VALUE_FLAGS = new Set([
  '--agent', '--goal', '--profile', '--profile-dir', '--chat-cooldown',
  '--chat-max-requests-per-minute', '--chat-max-concurrent-requests',
  '--chat-send-interval', '--schedule-online-time', '--schedule-offline-time',
  '--schedule-timezone', '--chat-mode', '--social-identity-policy',
  '--chat-control-users', '--social-mode', '--memory-shutdown-timeout',
  '--social-memory-dir', '--agent-config', '--ai-provider', '--ai-model', '--ai-base-url',
  '--ai-api-key-env', '--ai-secondary-provider', '--ai-secondary-model',
  '--ai-secondary-base-url', '--ai-secondary-api-key-env', '--ai-endpoints',
  '--ai-profile-analysis-endpoint', '--ai-timeout', '--ai-queue-timeout',
  '--ai-turn-timeout', '--ai-reasoning-effort', '--ai-max-queued',
  '--ai-max-active', '--ai-max-per-model', '--ai-max-per-category',
  '--ai-chat-max-output-tokens', '--ai-tool-max-output-tokens',
  '--ai-model-limits', '--ai-rate-limits', '--ai-budget-mode',
  '--ai-usage-dir', '--decision-interval'
]);
const BOOLEAN_FLAGS = new Set([
  '--allow-world-changes', '--allow-creative-follow-flight', '--owner-only'
]);

function tokenizeFlags(value) {
  if (Array.isArray(value)) {
    if (value.length > 80 || value.some(item => typeof item !== 'string')) {
      throw new TypeError('Agent flags must be a string or an array of at most 80 strings');
    }
    return value.slice();
  }
  const input = value === undefined || value === null ? '' : String(value);
  if (input.length > MAX_FLAGS_LENGTH || /[\u0000-\u001f\u007f]/u.test(input)) {
    throw new TypeError('Agent flags are too long or contain control characters');
  }
  const result = [];
  let token = '';
  let quote = '';
  let escaped = false;
  let active = false;
  for (const char of input) {
    if (escaped) {
      token += char;
      escaped = false;
      active = true;
      continue;
    }
    if (char === '\\' && quote) {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = '';
      else token += char;
      active = true;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      active = true;
      continue;
    }
    if (/\s/u.test(char)) {
      if (active) {
        result.push(token);
        token = '';
        active = false;
      }
      continue;
    }
    token += char;
    active = true;
  }
  if (escaped || quote) throw new TypeError('Unclosed quote or escape in agent flags');
  if (active) result.push(token);
  if (result.length > 80) throw new TypeError('At most 40 agent flag/value pairs are accepted');
  return result;
}

function parseAgentFlags(value, options = {}) {
  const args = tokenizeFlags(value);
  const normalized = [];
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (BOOLEAN_FLAGS.has(flag)) {
      normalized.push(flag);
      continue;
    }
    if (!VALUE_FLAGS.has(flag)) throw new TypeError('Unsupported agent flag: ' + String(flag).slice(0, 80));
    const argument = args[index + 1];
    if (typeof argument !== 'string' || !argument || argument.startsWith('--') ||
        argument.length > 2048 || /[\u0000-\u001f\u007f]/u.test(argument)) {
      throw new TypeError('Missing or invalid value for ' + flag);
    }
    if (flag === '--agent-config') {
      const root = path.resolve(options.root || process.cwd());
      const target = path.resolve(root, argument);
      if (target !== root && !target.startsWith(root + path.sep)) {
        throw new TypeError('--agent-config must stay inside the project directory');
      }
    }
    normalized.push(flag, argument);
    index += 1;
  }
  parseAgentConfig(normalized, options.env || process.env);
  return normalized;
}

function normalizeBotConfig(input, options = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Bot configuration must be an object');
  }
  const host = normalizeHost(input.host);
  const port = normalizePort(input.port === undefined || input.port === '' ? 25565 : input.port);
  const username = String(input.username || '').trim();
  if (!/^[A-Za-z0-9_]{1,16}$/u.test(username)) {
    throw new TypeError('Username must contain 1–16 letters, numbers or underscores');
  }
  const version = String(input.version || '1.20.4').trim();
  if (!/^\d{1,2}\.\d{1,2}(?:\.\d{1,2})?$/u.test(version)) {
    throw new TypeError('Minecraft version must look like 1.20.4');
  }
  const env = options.env || process.env;
  const authorization = authorizeServer(host, port, env.FILBOT_ALLOWED_SERVERS);
  if (!authorization.allowed && options.allowUnlisted !== true) throw new Error(formatAuthorizationFailure(authorization));
  const autoAuthAttempts = input.autoAuthAttempts === undefined || input.autoAuthAttempts === ''
    ? 0 : Number(input.autoAuthAttempts);
  if (!Number.isInteger(autoAuthAttempts) || autoAuthAttempts < 0 || autoAuthAttempts > 10) {
    throw new RangeError('Auto-auth attempts must be between 0 and 10');
  }
  const forceAuthMode = String(input.forceAuthMode || '').trim().toLowerCase();
  if (forceAuthMode && !['login', 'register'].includes(forceAuthMode)) {
    throw new TypeError('Force-auth mode must be login or register');
  }
  if (forceAuthMode && autoAuthAttempts === 0) {
    throw new TypeError('Force-auth requires auto-auth attempts');
  }
  const agentFlags = parseAgentFlags(input.agentFlags || '', { root: options.root, env });
  const legacyProxyUrl = String(input.proxyUrl || '').trim();
  const rawProxyUrls = Array.isArray(input.proxyUrls)
    ? input.proxyUrls.map(value => String(value || '').trim())
    : null;
  if (rawProxyUrls && rawProxyUrls.length > 2) throw new RangeError('A bot can have at most two reconnect worker proxies');
  if (rawProxyUrls && rawProxyUrls.length === 2 && Boolean(rawProxyUrls[0]) !== Boolean(rawProxyUrls[1])) {
    throw new TypeError('Configure both reconnect worker proxies or leave both empty');
  }
  const proxyUrls = rawProxyUrls
    ? rawProxyUrls.filter(Boolean)
    : (legacyProxyUrl ? [legacyProxyUrl] : []);
  const parsedProxyUrls = proxyUrls.map(value => parseProxyUrl(value));
  const normalizedProxyUrls = parsedProxyUrls.map(proxy => proxy.url);
  if (parsedProxyUrls.length === 2 &&
      (parsedProxyUrls[0].host.toLowerCase() === parsedProxyUrls[1].host.toLowerCase() &&
        parsedProxyUrls[0].port === parsedProxyUrls[1].port)) {
    throw new TypeError('Reconnect Worker 1 and Worker 2 must use different proxy endpoints');
  }
  const proxyUrl = normalizedProxyUrls[0] || '';
  return { host, port, username, version, autoAuthAttempts, forceAuthMode, agentFlags, proxyUrl, proxyUrls: normalizedProxyUrls };
}

function safeLine(value) {
  return String(value || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '').slice(0, 2000);
}

function createBotFleetManager(options = {}) {
  const root = path.resolve(options.root || process.cwd());
  const env = options.env || process.env;
  const forkProcess = options.fork || fork;
  const maxBots = Number.isInteger(options.maxBots) ? Math.max(1, Math.min(8, options.maxBots)) : MAX_BOTS;
  const includePrimary = options.includePrimary !== false;
  const requireProxyPool = options.requireProxyPool === true;
  const isProxyPoolActive = typeof options.isProxyPoolActive === 'function'
    ? options.isProxyPoolActive
    : () => requireProxyPool;
  function proxyPoolIsActive() {
    try { return Boolean(isProxyPoolActive()); }
    catch (_) { return requireProxyPool; }
  }
  const primaryConfig = options.primary && typeof options.primary === 'object'
    ? {
      host: normalizeHost(options.primary.host),
      port: normalizePort(options.primary.port),
      username: String(options.primary.username || '').toLowerCase()
    } : null;
  const getPrimaryPacketStatus = typeof options.getPrimaryPacketStatus === 'function'
    ? options.getPrimaryPacketStatus : null;
  const sendPrimaryPacket = typeof options.sendPrimaryPacket === 'function'
    ? options.sendPrimaryPacket : null;
  const bots = new Map();
  const onChange = typeof options.onChange === 'function' ? options.onChange : () => {};
  function notifyChange() {
    try {
      onChange([...bots.values()].map(bot => ({
        ...bot.config,
        agentFlags: bot.config.agentFlags.slice()
      })));
    } catch (error) {
      process.emitWarning('Could not persist Bot Fleet session definitions: ' + String(error && error.message || 'unknown error'));
    }
  }
  const childStopTimeouts = {
    gracefulMs: options.childStopTimeouts && options.childStopTimeouts.gracefulMs !== undefined ? options.childStopTimeouts.gracefulMs : 5000,
    terminateMs: options.childStopTimeouts && options.childStopTimeouts.terminateMs !== undefined ? options.childStopTimeouts.terminateMs : 5000,
    killMs: options.childStopTimeouts && options.childStopTimeouts.killMs !== undefined ? options.childStopTimeouts.killMs : 2000
  };
  if (Object.values(childStopTimeouts).some(value => !Number.isInteger(value) || value < 1 || value > 120000)) {
    throw new TypeError('Invalid bot child shutdown timeouts');
  }
  let nextRequestId = 0;
  let closed = false;

  function snapshot(bot) {
    return {
      id: bot.id,
      primary: false,
      username: bot.config.username,
      server: bot.config.host + ':' + bot.config.port,
      connected: Boolean(bot.status && bot.status.connected),
      state: bot.state,
      status: bot.status || {},
      createdAt: bot.createdAt,
      config: {
        host: bot.config.host,
        port: bot.config.port,
        version: bot.config.version,
        autoAuthAttempts: bot.config.autoAuthAttempts,
        forceAuthMode: bot.config.forceAuthMode,
        agentFlags: bot.config.agentFlags.slice(),
        proxyUrl: bot.config.proxyUrl || '',
        proxyUrls: Array.isArray(bot.config.proxyUrls) ? bot.config.proxyUrls.slice() : (bot.config.proxyUrl ? [bot.config.proxyUrl] : [])
      },
      agentFlags: bot.config.agentFlags.slice()
    };
  }

  function publishLine(bot, channel, line) {
    const target = channel === 'chat' ? bot.chat : bot.logs;
    target.push(safeLine(line));
    if (target.length > 700) target.splice(0, target.length - 700);
  }

  function handleMessage(bot, message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'fleet:status') {
      bot.status = message.status && typeof message.status === 'object' ? message.status : {};
      const reportedState = String(bot.status.state || '').trim().toLowerCase();
      const supportedStates = new Set([
        'starting', 'connecting', 'reconnecting', 'waiting', 'offline',
        'disconnected', 'stopping', 'stopped', 'failed'
      ]);
      bot.state = bot.status.connected === true
        ? 'connected'
        : supportedStates.has(reportedState)
          ? reportedState
          : (bot.state === 'starting' ? 'starting' : 'disconnected');
      return;
    }
    if (message.type === 'fleet:line') {
      publishLine(bot, message.channel, message.line);
      return;
    }
    if (message.type === 'fleet:response') {
      const pending = bot.pending.get(message.requestId);
      if (!pending) return;
      clearTimeout(pending.timer);
      bot.pending.delete(message.requestId);
      if (message.ok) pending.resolve(message.result);
      else pending.reject(new Error(safeLine(message.error || 'Bot request failed')));
    }
  }

  function spawnBot(config, options = {}) {
    if (closed) throw new Error('Bot fleet is shutting down');
    const offlineReason = String(options.offlineReason || '').trim();
    const waitingForProxyPool = !offlineReason && requireProxyPool && proxyPoolIsActive() &&
      !(Array.isArray(config.proxyUrls) && config.proxyUrls.length === 2);
    const effectiveOfflineReason = offlineReason || (waitingForProxyPool
      ? 'Waiting for Proxy Pool to assign two distinct healthy worker proxies'
      : '');
    const reservedPrimary = includePrimary ? 1 : 0;
    if (bots.size + reservedPrimary >= maxBots) throw new Error('The panel supports up to ' + maxBots + ' bot sessions');
    if (primaryConfig && primaryConfig.host === config.host &&
        primaryConfig.port === config.port &&
        primaryConfig.username === config.username.toLowerCase()) {
      throw new Error('That username is already used by the primary bot on this server');
    }
    for (const current of bots.values()) {
      const processStillRunning = Boolean(current.child && current.child.exitCode === null);
      const sessionStillActive = current.state !== 'stopped' && current.state !== 'failed';
      if (current.config.host === config.host && current.config.port === config.port &&
          current.config.username.toLowerCase() === config.username.toLowerCase() &&
          (processStillRunning || sessionStillActive)) {
        throw new Error('That username is already assigned to an active bot on this server');
      }
    }

    const id = 'bot-' + crypto.randomBytes(6).toString('hex');
    const identityKey = crypto.createHash('sha256')
      .update(config.host + ':' + config.port + '|' + config.username.toLowerCase())
      .digest('hex').slice(0, 24);
    const authDirectory = path.join(root, 'data', 'fleet', identityKey);
    fs.mkdirSync(authDirectory, { recursive: true, mode: 0o700 });
    const childEnv = {
      ...env,
      FILBOT_FLEET_CHILD: '1',
      FILBOT_FLEET_BOT_ID: id,
      FILBOT_WEB_DASHBOARD_ENABLED: 'false',
      FILBOT_TUI_ENABLED: 'false',
      FILBOT_AUTH_FILE: path.join(authDirectory, 'auth-data.json'),
      FILBOT_LOG_ROOT: path.join(authDirectory, 'logs', 'structured'),
      FILBOT_BOT_STATE_DIR: authDirectory,
      FILBOT_AI_CONTEXT_SETTINGS_FILE: path.join(authDirectory, 'ai-context-settings.json'),
      FILBOT_TOOL_CONTROLS_FILE: path.join(authDirectory, 'tool-controls.json'),
      FILBOT_PROXY_POOL_ASSIGNMENTS_ACTIVE: requireProxyPool && proxyPoolIsActive() ? '1' : '0'
    };
    delete childEnv.FILBOT_PROXY_WORKER_1_URL;
    delete childEnv.FILBOT_PROXY_WORKER_2_URL;
    if (config.proxyUrls && config.proxyUrls.length === 2) {
      childEnv.FILBOT_PROXY_WORKER_1_URL = config.proxyUrls[0];
      childEnv.FILBOT_PROXY_WORKER_2_URL = config.proxyUrls[1];
      delete childEnv.FILBOT_PROXY_URL;
    } else if (config.proxyUrl) {
      childEnv.FILBOT_PROXY_URL = config.proxyUrl;
    } else {
      delete childEnv.FILBOT_PROXY_URL;
    }
    if (!config.autoAuthAttempts || !config.forceAuthMode) delete childEnv.FILBOT_AUTH_PASSWORD;
    const args = [
      config.host, String(config.port), config.username, config.version,
      '0', String(config.autoAuthAttempts), config.forceAuthMode,
      ...config.agentFlags
    ];
    // Definitions restored from an old allowlist remain visible but offline.
    // They never spawn a process until the operator explicitly authorizes and edits them.
    const child = effectiveOfflineReason ? null : forkProcess(path.join(root, 'src', 'scripts', 'connect.js'), args, {
      cwd: root,
      env: childEnv,
      silent: true
    });
    const bot = {
      id, config, child,
      state: offlineReason ? 'failed' : waitingForProxyPool ? 'waiting' : 'starting',
      status: {
        connected: false,
        username: config.username,
        server: config.host + ':' + config.port,
        state: offlineReason ? 'failed' : waitingForProxyPool ? 'waiting' : 'starting',
        ...(offlineReason ? { authorized: false, error: offlineReason } : {}),
        ...(waitingForProxyPool ? { proxyPoolAssignmentRequired: true, error: effectiveOfflineReason } : {})
      },
      chat: [], logs: [], pending: new Map(), createdAt: new Date().toISOString()
    };
    bots.set(id, bot);
    if (offlineReason) {
      publishLine(bot, 'logs', '[FLEET] Restored as offline: ' + offlineReason);
    } else if (waitingForProxyPool) {
      publishLine(bot, 'logs', '[FLEET] ' + effectiveOfflineReason + '. No direct Minecraft connection will be attempted.');
    }
    notifyChange();

    if (child) {
      child.on('message', message => handleMessage(bot, message));
      // Drain stdout even though application logs are forwarded over IPC. A full
      // child stdout pipe would otherwise back-pressure the Mineflayer process.
      if (child.stdout) child.stdout.on('data', () => {});
      child.on('error', error => {
        bot.state = 'failed';
        publishLine(bot, 'logs', '[FLEET] Process error: ' + (error && error.message || 'unknown error'));
      });
      child.on('exit', (code, signal) => {
        bot.state = 'stopped';
        bot.status = { ...(bot.status || {}), connected: false, state: 'stopped', exitCode: code, signal };
        publishLine(bot, 'logs', '[FLEET] Bot process exited (' + (signal || code || 0) + ')');
        for (const pending of bot.pending.values()) {
          clearTimeout(pending.timer);
          pending.reject(new Error('Bot process exited'));
        }
        bot.pending.clear();
      });
      if (child.stderr) {
        let pendingText = '';
        child.stderr.on('data', chunk => {
          pendingText += chunk.toString('utf8');
          const lines = pendingText.split(/\r?\n/u);
          pendingText = lines.pop() || '';
          for (const line of lines) if (line.trim()) publishLine(bot, 'logs', '[STDERR] ' + line);
          if (pendingText.length > 4000) {
            publishLine(bot, 'logs', '[STDERR] ' + pendingText.slice(0, 4000));
            pendingText = '';
          }
        });
        child.stderr.on('end', () => {
          if (pendingText.trim()) publishLine(bot, 'logs', '[STDERR] ' + pendingText);
        });
      }
    }
    return snapshot(bot);
  }

  function getBot(id) {
    if (id === 'primary' || id === undefined || id === null || id === '') return null;
    const bot = bots.get(String(id));
    if (!bot) throw new Error('Unknown bot session');
    return bot;
  }

  function waitForChildExit(child, timeoutMs) {
    if (!child || child.exitCode !== null) return Promise.resolve(true);
    return new Promise(resolve => {
      let settled = false;
      const finish = exited => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.removeListener('exit', onExit);
        resolve(exited || child.exitCode !== null);
      };
      const onExit = () => finish(true);
      const timer = setTimeout(() => finish(false), timeoutMs);
      child.once('exit', onExit);
      if (child.exitCode !== null) finish(true);
    });
  }

  async function ensureChildStopped(child, { gracefulMs = childStopTimeouts.gracefulMs, terminateMs = childStopTimeouts.terminateMs, killMs = childStopTimeouts.killMs } = {}) {
    if (!child || child.exitCode !== null) return true;
    if (await waitForChildExit(child, gracefulMs)) return true;
    try { child.kill('SIGTERM'); } catch (_) {}
    if (await waitForChildExit(child, terminateMs)) return true;
    try { child.kill('SIGKILL'); } catch (_) {}
    return waitForChildExit(child, killMs);
  }

  function request(id, action, payload = {}, timeoutMs = 5000) {
    const bot = getBot(id);
    if (!bot || !bot.child || bot.child.exitCode !== null || !bot.child.connected) {
      return Promise.reject(new Error('Bot process is not running'));
    }
    const requestId = ++nextRequestId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        bot.pending.delete(requestId);
        reject(new Error('Bot request timed out'));
      }, timeoutMs);
      bot.pending.set(requestId, { resolve, reject, timer });
      bot.child.send({ type: 'fleet:request', requestId, action, payload }, error => {
        if (!error) return;
        const pending = bot.pending.get(requestId);
        if (!pending) return;
        clearTimeout(pending.timer);
        bot.pending.delete(requestId);
        reject(error);
      });
    });
  }

  function addBot(input) {
    // Proxy endpoints are never accepted from the Bot Editor or its API payload.
    // Only the Proxy Pool assignment callback may attach Worker 1 / Worker 2.
    const botInput = requireProxyPool ? { ...input, proxyUrl: '', proxyUrls: [] } : input;
    const config = normalizeBotConfig(botInput, { root, env });
    return spawnBot(config);
  }

  function restoreBot(input) {
    const host = normalizeHost(input && input.host);
    const port = normalizePort(input && (input.port === undefined || input.port === '' ? 25565 : input.port));
    const authorization = authorizeServer(host, port, env.FILBOT_ALLOWED_SERVERS);
    const restoreInput = requireProxyPool ? { ...input, proxyUrl: '', proxyUrls: [] } : input;
    if (authorization.allowed) return spawnBot(normalizeBotConfig(restoreInput, { root, env }));
    const config = normalizeBotConfig(restoreInput, { root, env, allowUnlisted: true });
    return spawnBot(config, { offlineReason: formatAuthorizationFailure(authorization) });
  }

  async function updateBot(id, input) {
    const current = getBot(id);
    const inputHost = normalizeHost(input && input.host);
    const inputPort = normalizePort(input && (input.port === undefined || input.port === '' ? 25565 : input.port));
    const inputUsername = String(input && input.username || '').trim().toLowerCase();
    const sameIdentity = current.config.host === inputHost && current.config.port === inputPort &&
      current.config.username.toLowerCase() === inputUsername;
    const retainedProxyUrls = requireProxyPool
      ? (sameIdentity
        ? (Array.isArray(current.config.proxyUrls) ? current.config.proxyUrls.slice(0, 2) : (current.config.proxyUrl ? [current.config.proxyUrl] : []))
        : [])
      : (Array.isArray(input.proxyUrls) ? input.proxyUrls.slice(0, 2) : (input.proxyUrl ? [input.proxyUrl] : []));
    const config = normalizeBotConfig({
      ...input,
      proxyUrl: retainedProxyUrls[0] || '',
      proxyUrls: retainedProxyUrls
    }, { root, env });
    if (primaryConfig && primaryConfig.host === config.host &&
        primaryConfig.port === config.port &&
        primaryConfig.username === config.username.toLowerCase()) {
      throw new Error('That username is already used by the primary bot on this server');
    }
    for (const candidate of bots.values()) {
      if (candidate.id === current.id) continue;
      const processStillRunning = Boolean(candidate.child && candidate.child.exitCode === null);
      const sessionStillActive = candidate.state !== 'stopped' && candidate.state !== 'failed';
      if (candidate.config.host === config.host && candidate.config.port === config.port &&
          candidate.config.username.toLowerCase() === config.username.toLowerCase() &&
          (processStillRunning || sessionStillActive)) {
        throw new Error('That username is already assigned to an active bot on this server');
      }
    }
    // A bot's connection identity and Mineflayer options are process-start
    // settings. Apply edits by gracefully stopping the old process and
    // creating a fresh child with a new session ID and the same private auth
    // directory derived from its server+username identity.
    await removeBot(current.id);
    return spawnBot(config);
  }

  async function setProxyAssignment(id, proxyUrls) {
    const current = getBot(id);
    if (!Array.isArray(proxyUrls) || (proxyUrls.length !== 0 && proxyUrls.length !== 2)) {
      throw new TypeError('Proxy Pool must assign either zero or two worker proxies');
    }
    const normalized = proxyUrls.map(value => String(value || '').trim());
    if (normalized.length === 2 && normalized.some(value => !value)) {
      throw new TypeError('Proxy Pool worker assignments must contain two proxy URLs');
    }
    const config = normalizeBotConfig({
      ...current.config,
      proxyUrl: normalized[0] || '',
      proxyUrls: normalized
    }, { root, env });
    const existing = Array.isArray(current.config.proxyUrls)
      ? current.config.proxyUrls.slice(0, 2)
      : (current.config.proxyUrl ? [current.config.proxyUrl] : []);
    const resumeDirectConnection = config.proxyUrls.length === 0 && current.state === 'waiting' && !proxyPoolIsActive();
    if (JSON.stringify(existing) === JSON.stringify(config.proxyUrls) && !resumeDirectConnection) return snapshot(current);
    await removeBot(current.id);
    return spawnBot(config);
  }

  async function removeBot(id) {
    const bot = getBot(id);
    try { await request(bot.id, 'stop', {}, 3000); } catch (_) {}
    const stopped = await ensureChildStopped(bot.child);
    if (!stopped || (bot.child && bot.child.exitCode === null)) {
      bot.state = 'failed';
      publishLine(bot, 'logs', '[FLEET] Stop failed: child process did not exit after SIGTERM/SIGKILL; session retained to prevent an overlapping replacement.');
      throw new Error('Bot process did not exit; the old session is retained and no replacement was started');
    }
    bots.delete(bot.id);
    notifyChange();
    return { ok: true, id: bot.id };
  }

  function list(primaryStatus = {}) {
    const primary = {
      id: 'primary',
      primary: true,
      username: String(primaryStatus.username || (primaryConfig && primaryConfig.username) || 'Main session'),
      server: String(primaryStatus.server || (primaryConfig && primaryConfig.host + ':' + primaryConfig.port) || '—'),
      connected: Boolean(primaryStatus.connected),
      state: String(primaryStatus.state || (primaryStatus.connected ? 'connected' : 'disconnected')).toLowerCase(),
      status: primaryStatus,
      config: primaryConfig && getPrimaryPacketStatus && sendPrimaryPacket
        ? { host: primaryConfig.host, port: primaryConfig.port } : null
    };
    return includePrimary ? [primary, ...[...bots.values()].map(snapshot)] : [...bots.values()].map(snapshot);
  }

  function getStatus(id, primaryStatus = {}) {
    if (!id || id === 'primary') return { ...primaryStatus, id: 'primary', primary: true };
    const bot = getBot(id);
    return { ...(bot.status || {}), id: bot.id, primary: false, username: bot.config.username, server: bot.config.host + ':' + bot.config.port, connected: Boolean(bot.status && bot.status.connected), state: bot.state };
  }

  function getConsole(id, primaryConsole = {}) {
    if (!id || id === 'primary') return primaryConsole;
    const bot = getBot(id);
    return { chat: bot.chat.slice(-700), logs: bot.logs.slice(-700) };
  }

  function packetStatus(id, primaryStatus = {}) {
    if (!id || id === 'primary') return primaryStatus;
    return request(id, 'packet:status', {}, 3000);
  }

  function sendPacket(id, action, payload = {}) {
    if (!['packet:send', 'packet:start', 'packet:stop'].includes(action)) {
      return Promise.reject(new Error('Unsupported packet action'));
    }
    return request(id, action, payload, 4000);
  }

  function packetCatalog(id, stage = 'play') {
    if (!['auto', 'login', 'configuration', 'play'].includes(stage)) {
      return Promise.reject(new Error('Unsupported packet catalog stage'));
    }
    return request(id, 'packet:catalog', { stage }, 4000);
  }

  async function close() {
    if (closed) return false;
    closed = true;
    const results = await Promise.all([...bots.keys()].map(async id => {
      const bot = bots.get(id);
      if (!bot || !bot.child || bot.child.exitCode !== null) return true;
      try { await request(id, 'stop', {}, 3000); } catch (_) {}
      const stopped = await ensureChildStopped(bot.child);
      if (!stopped || bot.child.exitCode === null) {
        bot.state = 'failed';
        publishLine(bot, 'logs', '[FLEET] Shutdown could not confirm process exit.');
        return false;
      }
      return true;
    }));
    if (results.some(result => !result)) {
      closed = false;
      throw new Error('One or more bot child processes did not exit; the fleet remains available for a safe retry');
    }
    return true;
  }

  const packetWorkerPool = createPacketWorkerPool({
    env,
    listBots: () => {
      const primaryWorker = includePrimary && primaryConfig && getPrimaryPacketStatus && sendPrimaryPacket
        ? [{
          id: 'primary',
          primary: true,
          username: primaryConfig.username,
          config: { host: primaryConfig.host, port: primaryConfig.port }
        }]
        : [];
      return [...primaryWorker, ...[...bots.values()].map(snapshot)];
    },
    getPacketStatus: id => id === 'primary' && getPrimaryPacketStatus
      ? getPrimaryPacketStatus()
      : packetStatus(id),
    sendPacket: (id, action, payload) => id === 'primary' && sendPrimaryPacket
      ? sendPrimaryPacket(action, payload)
      : sendPacket(id, action, payload)
  });

  return Object.freeze({ addBot, restoreBot, updateBot, setProxyAssignment, removeBot, request, sendCommand: (id, command) => request(id, 'command', { command }), sendPacket, packetStatus, packetCatalog, startPacketPool: input => packetWorkerPool.start(input), stopPacketPool: () => packetWorkerPool.stop(), packetPoolStatus: () => packetWorkerPool.status(), list, getStatus, getConsole, close });
}

module.exports = {
  MAX_BOTS,
  VALUE_FLAGS,
  BOOLEAN_FLAGS,
  tokenizeFlags,
  parseAgentFlags,
  normalizeBotConfig,
  createBotFleetManager
};
