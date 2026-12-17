'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createOwnerAuth } = require('../auth/owner-auth');
const {
  parseServerEndpoint,
  formatServerEndpoint
} = require('../behavior/server-authorization');
const { createBotFleetManager, parseAgentFlags } = require('../web/bot-fleet');
const { createWebDashboard } = require('../web/dashboard');
const { parseDashboardAccessConfig } = require('./dashboard-access');
const { createProxyPool } = require('./proxy-pool');
const { authorizeServer } = require('../behavior/server-authorization');

const DEFAULT_SETTINGS = Object.freeze({
  schemaVersion: 1,
  allowedServers: [],
  defaults: {
    version: '1.20.4',
    autoAuthAttempts: 0,
    forceAuthMode: '',
    agentFlags: ''
  }
});

function normalizeSettings(input, env = process.env) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Dashboard settings must be an object');
  }
  const rawServers = input.allowedServers === undefined ? [] : input.allowedServers;
  if (!Array.isArray(rawServers) || rawServers.length > 64 ||
      rawServers.some(value => typeof value !== 'string')) {
    throw new TypeError('Authorized servers must be an array of at most 64 endpoint strings');
  }
  const servers = new Map();
  for (const raw of rawServers) {
    const endpoint = parseServerEndpoint(raw);
    const formatted = formatServerEndpoint(endpoint);
    servers.set(formatted.toLowerCase(), formatted);
  }
  const defaults = input.defaults && typeof input.defaults === 'object' && !Array.isArray(input.defaults)
    ? input.defaults : {};
  const version = String(defaults.version || '1.20.4').trim();
  if (!/^\d{1,2}\.\d{1,2}(?:\.\d{1,2})?$/u.test(version)) {
    throw new TypeError('Default Minecraft version must look like 1.20.4');
  }
  const autoAuthAttempts = defaults.autoAuthAttempts === undefined || defaults.autoAuthAttempts === ''
    ? 0 : Number(defaults.autoAuthAttempts);
  if (!Number.isInteger(autoAuthAttempts) || autoAuthAttempts < 0 || autoAuthAttempts > 10) {
    throw new RangeError('Default auto-auth attempts must be between 0 and 10');
  }
  const forceAuthMode = String(defaults.forceAuthMode || '').trim().toLowerCase();
  if (forceAuthMode && !['login', 'register'].includes(forceAuthMode)) {
    throw new TypeError('Default force-auth mode must be login or register');
  }
  if (forceAuthMode && autoAuthAttempts === 0) {
    throw new TypeError('Default force-auth requires auto-auth attempts');
  }
  const agentFlags = String(defaults.agentFlags || '');
  const candidateEnv = {
    ...env,
    FILBOT_ALLOWED_SERVERS: [...servers.values()].join(',')
  };
  const normalizedFlags = parseAgentFlags(agentFlags, { root: process.cwd(), env: candidateEnv });
  return {
    schemaVersion: 1,
    allowedServers: [...servers.values()].sort(),
    defaults: { version, autoAuthAttempts, forceAuthMode, agentFlags: normalizedFlags.join(' ') }
  };
}

function readSettings(filePath, env = process.env) {
  let descriptor;
  try {
    const linkStat = fs.lstatSync(filePath);
    if (!linkStat.isFile() || linkStat.isSymbolicLink()) {
      throw new Error('Dashboard settings file is not a safe regular file');
    }
    descriptor = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile() || stat.size > 64 * 1024) {
      throw new Error('Dashboard settings file is not a safe regular file');
    }
    const value = JSON.parse(fs.readFileSync(descriptor, 'utf8'));
    return normalizeSettings(value, env);
  } catch (error) {
    if (error.code === 'ENOENT') {
      const allowedServers = String(env.FILBOT_ALLOWED_SERVERS || '')
        .split(',')
        .map(value => value.trim())
        .filter(Boolean);
      return normalizeSettings({ ...DEFAULT_SETTINGS, allowedServers }, env);
    }
    throw error;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function writeSettings(filePath, value) {
  const directory = path.dirname(filePath);
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error('Dashboard settings directory must be a real directory');
  }
  try { fs.chmodSync(directory, 0o700); } catch (_) {}
  const temporary = filePath + '.tmp-' + process.pid + '-' + require('node:crypto').randomBytes(6).toString('hex');
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL |
    (fs.constants.O_NOFOLLOW || 0);
  const descriptor = fs.openSync(temporary, flags, 0o600);
  try {
    fs.writeFileSync(descriptor, JSON.stringify(value, null, 2) + '\n');
    fs.fsyncSync(descriptor);
  } catch (error) {
    try { fs.closeSync(descriptor); } catch (_) {}
    try { fs.unlinkSync(temporary); } catch (_) {}
    throw error;
  }
  fs.closeSync(descriptor);
  try {
    fs.renameSync(temporary, filePath);
    try { fs.chmodSync(filePath, 0o600); } catch (_) {}
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch (_) {}
    throw error;
  }
}
function resolveDashboardBinding(options = {}, env = process.env) {
  const hasManagedPort = Boolean(env.PORT);
  const isRailway = Boolean(env.RAILWAY_ENVIRONMENT || env.RAILWAY_PROJECT_ID || env.RAILWAY_SERVICE_ID);
  const configuredHost = options.host || env.FILBOT_WEB_DASHBOARD_HOST;
  const host = String(configuredHost || (isRailway || hasManagedPort ? '0.0.0.0' : '127.0.0.1')).trim();
  const configuredPort = options.port === undefined
    ? env.FILBOT_WEB_DASHBOARD_PORT || env.PORT || 8765
    : options.port;
  const port = Number(configuredPort);
  if (!host) throw new TypeError('Dashboard host must not be empty');
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError('Dashboard port must be an integer between 0 and 65535');
  }
  return { host, port };
}

function createDashboardBase(options = {}) {
  const root = path.resolve(options.root || process.cwd());
  const env = options.env || process.env;
  const dataRoot = path.resolve(root, 'data');
  const dataDirectory = path.join(dataRoot, 'dashboard-base');
  const settingsPath = path.join(dataDirectory, 'settings.json');
  const botSessionsPath = path.join(dataDirectory, 'bots.json');
  fs.mkdirSync(dataRoot, { recursive: true });
  const dataStat = fs.lstatSync(dataRoot);
  if (!dataStat.isDirectory() || dataStat.isSymbolicLink()) throw new Error('Dashboard data root must be a real directory');
  fs.mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
  const settingsStat = fs.lstatSync(dataDirectory);
  if (!settingsStat.isDirectory() || settingsStat.isSymbolicLink()) throw new Error('Dashboard settings directory must be a real directory');
  try { fs.chmodSync(dataDirectory, 0o700); } catch (_) {}
  let settings = readSettings(settingsPath, env);
  env.FILBOT_ALLOWED_SERVERS = settings.allowedServers.join(',');

  const ownerAuth = options.ownerAuth || createOwnerAuth();
  // Dashboard login secrets are not needed by child bot workers.
  const fleetEnv = { ...env };
  delete fleetEnv.FILBOT_WEB_DASHBOARD_PASSWORD;
  delete fleetEnv.FILBOT_WEB_DASHBOARD_SECONDARY_PASSWORD;
  let botFleet = null;
  let restoringBots = true;
  let savedBotState = { bots: [] };
  const preservedBotDefinitions = [];
  function persistBotSessions(configs) {
    if (restoringBots) return;
    const toSafeConfig = config => ({
      host: config.host, port: config.port, username: config.username, version: config.version,
      autoAuthAttempts: config.autoAuthAttempts, forceAuthMode: config.forceAuthMode || '',
      agentFlags: Array.isArray(config.agentFlags) ? config.agentFlags.slice() : [],
    });
    const safeConfigs = Array.isArray(configs) ? configs.slice(0, 8).map(toSafeConfig) : [];
    const identity = config => String(config.host || '').toLowerCase() + ':' + Number(config.port || 25565) + '|' + String(config.username || '').toLowerCase();
    const seen = new Set(safeConfigs.map(identity));
    for (const config of preservedBotDefinitions) {
      if (safeConfigs.length >= 8) break;
      if (!config || typeof config !== 'object' || Array.isArray(config) || seen.has(identity(config))) continue;
      safeConfigs.push(toSafeConfig(config));
      seen.add(identity(config));
    }
    writeSettings(botSessionsPath, { schemaVersion: 1, bots: safeConfigs });
    savedBotState = { schemaVersion: 1, bots: safeConfigs };
  }
  try {
    const stat = fs.lstatSync(botSessionsPath);
    if (stat.isFile() && !stat.isSymbolicLink() && stat.size <= 128 * 1024) {
      const descriptor = fs.openSync(botSessionsPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      try {
        const parsed = JSON.parse(fs.readFileSync(descriptor, 'utf8'));
        if (parsed && parsed.schemaVersion === 1 && Array.isArray(parsed.bots)) savedBotState = parsed;
      } finally { fs.closeSync(descriptor); }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') process.emitWarning('Could not restore saved bot session definitions: ' + error.message);
  }
  const proxyPool = createProxyPool({
    root,
    fetch: options.fetch,
    probe: options.proxyProbe,
    getBotSessions: () => botFleet.list().filter(bot => !bot.primary && !(bot.status && bot.status.authorized === false)),
    authorizeTarget: (hostName, targetPort) => authorizeServer(hostName, targetPort, env.FILBOT_ALLOWED_SERVERS).allowed,
    onAssignments: async (assignments, context = {}) => {
      const assignmentKey = (username, hostName, targetPort) =>
        String(hostName || '').toLowerCase() + ':' + Number(targetPort) + '\u0000' + String(username || '').toLowerCase();
      const byServerUsername = new Map();
      for (const assignment of assignments) {
        const proxyUrls = Array.isArray(assignment.proxyUrls)
          ? assignment.proxyUrls.map(value => String(value || '').trim())
          : [];
        // Apply only complete pairs. If no healthy reserve exists, preserve the
        // previous pair rather than silently dropping a worker or using direct access.
        if (proxyUrls.length !== 2 || !proxyUrls[0] || !proxyUrls[1]) continue;
        for (const member of assignment.members || []) {
          byServerUsername.set(assignmentKey(member.username, member.host, member.port), proxyUrls);
        }
      }
      const current = botFleet.list().filter(bot => !bot.primary && !(bot.status && bot.status.authorized === false));
      for (const bot of current) {
        const assignmentKeyValue = assignmentKey(bot.username, bot.config && bot.config.host, bot.config && bot.config.port);
        const existingProxyUrls = Array.isArray(bot.config && bot.config.proxyUrls)
          ? bot.config.proxyUrls.slice(0, 2)
          : (bot.config && bot.config.proxyUrl ? [bot.config.proxyUrl] : []);
        const desiredProxyUrls = context.clear === true ? []
          : (byServerUsername.get(assignmentKeyValue) || existingProxyUrls);
        const resumeWaitingDirect = context.clear === true && existingProxyUrls.length === 0 && bot.state === 'waiting';
        if (JSON.stringify(desiredProxyUrls) === JSON.stringify(existingProxyUrls) && !resumeWaitingDirect) continue;
        await botFleet.setProxyAssignment(bot.id, desiredProxyUrls);
      }
      persistBotSessions(botFleet.list().filter(bot => !bot.primary).map(bot => bot.config));
    }
  });

  botFleet = createBotFleetManager({
    root,
    env: fleetEnv,
    maxBots: 8,
    includePrimary: false,
    requireProxyPool: true,
    isProxyPoolActive: () => proxyPool.status().running,
    fork: options.fork,
    onChange: persistBotSessions
  });
  const restoreErrors = [];
  for (const config of savedBotState.bots.slice(0, 8)) {
    try { botFleet.restoreBot(config); }
    catch (error) {
      restoreErrors.push(String(config.username || 'Bot') + ': ' + error.message);
      preservedBotDefinitions.push(config);
    }
  }
  restoringBots = false;
  persistBotSessions(botFleet.list().filter(bot => !bot.primary).map(bot => bot.config));
  for (const restoreError of restoreErrors) {
    process.emitWarning('Could not restore a saved Bot Fleet session: ' + restoreError);
  }

  function getStorageStatus() {
    const fileStatus = filePath => {
      try {
        const stat = fs.lstatSync(filePath);
        return {
          exists: stat.isFile() && !stat.isSymbolicLink(),
          size: stat.isFile() ? stat.size : 0,
          modifiedAt: stat.isFile() ? stat.mtime.toISOString() : null
        };
      } catch (error) {
        return { exists: false, size: 0, modifiedAt: null, error: error.code === 'ENOENT' ? null : error.message };
      }
    };
    let writable = false;
    try { fs.accessSync(dataRoot, fs.constants.R_OK | fs.constants.W_OK); writable = true; } catch (_) {}
    return {
      dataDirectory: path.relative(root, dataRoot).split(path.sep).join('/'),
      writable,
      botDefinitions: fileStatus(botSessionsPath),
      dashboardSettings: fileStatus(settingsPath),
      configuredBots: savedBotState.bots.length,
      restoredBots: botFleet.list().filter(bot => !bot.primary).length,
      restoreErrors: restoreErrors.slice(0, 20)
    };
  }

  const { host, port } = resolveDashboardBinding(options, env);
  const password = options.password === undefined
    ? String(env.FILBOT_WEB_DASHBOARD_PASSWORD || '') : String(options.password || '');
  const accessConfig = parseDashboardAccessConfig(env);

  function getSettings() {
    return JSON.parse(JSON.stringify(settings));
  }

  function updateSettings(input) {
    const next = normalizeSettings(input, env);
    const allowed = new Set(next.allowedServers.map(value => {
      const endpoint = parseServerEndpoint(value);
      return endpoint.host + '\u0000' + endpoint.port;
    }));
    const revokedSessions = botFleet.list().filter(bot => !bot.primary && bot.config &&
      !(bot.status && bot.status.authorized === false) &&
      !allowed.has(bot.config.host + String.fromCharCode(0) + bot.config.port));
    if (revokedSessions.length) {
      const labels = revokedSessions.map(bot => bot.username + ' @ ' + bot.server).join(', ');
      throw new Error('Stop these bot sessions before removing their server from the allowlist: ' + labels);
    }
    writeSettings(settingsPath, next);
    settings = next;
    env.FILBOT_ALLOWED_SERVERS = settings.allowedServers.join(',');
    fleetEnv.FILBOT_ALLOWED_SERVERS = env.FILBOT_ALLOWED_SERVERS;
    return getSettings();
  }

  const dashboard = createWebDashboard({
    root,
    host,
    port,
    password,
    accessConfig,
    env,
    ownerAuth,
    dashboardBase: true,
    botFleet,
    proxyPool,
    getStatus: botId => botId === 'primary'
      ? { connected: false, username: 'Dashboard host', server: 'No bot selected' }
      : botFleet.getStatus(botId),
    getConsole: botId => botId === 'primary' ? { chat: [], logs: [] } : botFleet.getConsole(botId),
    getLogDirectory: botId => {
      if (!botId || botId === 'primary') return path.join(root, 'logs', 'structured');
      const bot = botFleet.list().find(item => item.id === botId && item.config);
      if (!bot) throw new Error('Unknown bot session');
      const identityKey = crypto.createHash('sha256')
        .update(bot.config.host + ':' + bot.config.port + '|' + bot.config.username.toLowerCase())
        .digest('hex').slice(0, 24);
      return path.join(root, 'data', 'fleet', identityKey, 'logs', 'structured');
    },
    getCommands: () => [],
    getAiContextSettings: botId => {
      if (!botId || botId === 'primary') throw new Error('Select a bot session first');
      return botFleet.request(botId, 'ai-context:get', {}, 5000);
    },
    onAiContextSettingChange: ({ key, enabled } = {}, botId) => {
      if (!botId || botId === 'primary') throw new Error('Select a bot session first');
      return botFleet.request(botId, 'ai-context:set', { key, enabled }, 5000);
    },
    getTools: botId => {
      if (!botId || botId === 'primary') return [];
      return botFleet.request(botId, 'tools:list', {}, 5000);
    },
    onToolToggle: ({ name, enabled } = {}, botId) => {
      if (!botId || botId === 'primary') throw new Error('Select a bot session first');
      return botFleet.request(botId, 'tools:toggle', { name, enabled }, 5000);
    },
    onToolAccessChange: ({ name, access } = {}, botId) => {
      if (!botId || botId === 'primary') throw new Error('Select a bot session first');
      return botFleet.request(botId, 'tools:access', { name, access }, 5000);
    },
    onToolToggleAll: (enabled, botId) => {
      if (!botId || botId === 'primary') throw new Error('Select a bot session first');
      return botFleet.request(botId, 'tools:toggle-all', { enabled }, 5000);
    },
    onTool: ({ name, arguments: args = {} } = {}, botId) => {
      if (!botId || botId === 'primary') throw new Error('Select a bot session first');
      return botFleet.request(botId, 'tools:execute', { name, arguments: args }, 120000);
    },
    getDeveloperTools: botId => {
      if (!botId || botId === 'primary') return [];
      return botFleet.request(botId, 'developer-tools:list', {}, 5000);
    },
    getDeveloperToolContext: botId => {
      if (!botId || botId === 'primary') throw new Error('Select a bot session first');
      return botFleet.request(botId, 'developer-tools:context', {}, 10000);
    },
    onDeveloperTool: ({ name, arguments: args = {} } = {}, botId) => {
      if (!botId || botId === 'primary') throw new Error('Select a bot session first');
      return botFleet.request(botId, 'developer-tools:execute', { name, arguments: args }, 120000);
    },
    onCommand: (command, botId) => {
      if (!botId || botId === 'primary') throw new Error('Select a bot session first');
      return botFleet.sendCommand(botId, command);
    },
    onCustomPacket: (action, payload, botId) => {
      if (!botId || botId === 'primary') throw new Error('Select a bot session first');
      if (action === 'send') return botFleet.sendPacket(botId, 'packet:send', payload);
      if (action === 'start') return botFleet.sendPacket(botId, 'packet:start', payload);
      if (action === 'stop') return botFleet.sendPacket(botId, 'packet:stop');
      throw new Error('Unsupported packet action');
    },
    onPacketPoolAction: (action, payload) => {
      if (action === 'start') return botFleet.startPacketPool(payload);
      if (action === 'stop') return botFleet.stopPacketPool();
      throw new Error('Unsupported Packet Worker Pool action');
    },
    getPacketPoolStatus: () => botFleet.packetPoolStatus(),
    getPacketStatus: botId => {
      if (!botId || botId === 'primary') throw new Error('Select a bot session first');
      return botFleet.packetStatus(botId);
    },
    getPacketCatalog: (botId, stage) => {
      if (!botId || botId === 'primary') throw new Error('Select a bot session first');
      return botFleet.packetCatalog(botId, stage);
    },
    getDashboardSettings: getSettings,
    onDashboardSettingsChange: updateSettings,
    getStorageStatus
  });

  let started = false;
  async function start() {
    if (started) return dashboard.address();
    // Restored bot definitions are deliberately stripped of proxy URLs; reapply
    // only pairs persisted by Proxy Pool before any Fleet process is launched.
    await proxyPool.reapplyAssignments();
    const address = await dashboard.start();
    started = true;
    return address;
  }
  async function close() {
    if (!started) return false;
    started = false;
    proxyPool.close();
    await dashboard.close();
    await botFleet.close();
    return true;
  }
  return Object.freeze({ start, close, ownerAuth, botFleet, proxyPool, getSettings, updateSettings, getStorageStatus, address: dashboard.address, restoreErrors });
}

module.exports = {
  DEFAULT_SETTINGS,
  resolveDashboardBinding,
  normalizeSettings,
  readSettings,
  writeSettings,
  createDashboardBase
};
