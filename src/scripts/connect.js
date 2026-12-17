// MCPTool interactive terminal dashboard
// Drop-in replacement for src/scripts/connect.js
// Requires: mineflayer and blessed

'use strict';

try { require('../bootstrap/environment').loadEnvironment(); }
catch (error) { console.error(error.message); process.exit(2); }

const mineflayer = require('mineflayer');
const blessed = require('blessed');
const {
  pathfinder: pathfinderPlugin,
  Movements: PathfinderMovements,
  goals: { GoalFollow, GoalNear }
} = require('mineflayer-pathfinder');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const authEngine = require('../auth/auth-engine');
const { resolveAuthStoreFile, loadAuthStoreFile, writeAuthStoreFile } = require('../auth/auth-store-file');
const { createOwnerAuth, shouldAcceptOwnerOnlyChat } = require('../auth/owner-auth');
const ownerAuth = createOwnerAuth();
const commandCompletion = require('../terminal/command-completion');
const vanillaClient = require('../behavior/vanilla-client');
const { attachSonarCompatibility } = require('../behavior/sonar-compatibility');
const { installServerAbilities } = require('../behavior/server-abilities');
const { createMovementLifecycle } = require('../behavior/movement-lifecycle');
const {
  isCreativeFlightTarget,
  isEntitySprinting,
  getCreativeFlightLookAngles,
  hasSustainedCreativeFlight,
  shouldMirrorCreativeFlight
} = require('../behavior/follow-movement');
const { installMovementTickEnd } = require('../behavior/movement-tick-end');
const {
  isCreativeFlightAllowed,
  getEffectiveFlyingState
} = require('../behavior/creative-flight');
const { createFlightRequestController } = require('../behavior/flight-request-controller');
const {
  DEFAULT_FOLLOW_RANGE,
  configureSafeFollowMovements,
  createFollowGoal,
  setDynamicFollowGoal,
  createFollowProximityController,
  FOLLOW_HOLD_DISTANCE,
  FOLLOW_RESUME_DISTANCE,
  shouldAllowFollowSprint,
  shouldRepathAfterFollowStall,
  FOLLOW_STALL_WINDOW_MS,
  createFollowCorrectionBurstTracker,
  shouldRepathAfterServerCorrection,
  FOLLOW_CORRECTION_REPATH_COOLDOWN_MS,
  FOLLOW_CORRECTION_REPATH_MIN_DISTANCE,
  PATHFINDER_TICK_TIMEOUT_MS
} = require('../behavior/pathfinding-follow');
const SessionLogger = require('../diagnostics/session-logger');
const { MovementLogger } = require('../diagnostics/movement-logger');
const { installFollowLookSmoothing } = require('../behavior/smooth-look');
const { createFollowDiagnosticsSnapshot } = require('../behavior/follow-diagnostics');
const { createReconnectController } = require('../behavior/reconnect-controller');
const { createReconnectWorkerPair } = require('../behavior/reconnect-worker-pair');
const {
  getRandomizedLinearReconnectDelayMs,
  getKickReconnectPolicy
} = require('../behavior/reconnect-retry-policy');
const { createOperatingSchedule } = require('../behavior/operating-schedule');
const { createOfflineChatLogger } = require('../diagnostics/offline-chat-logger');
const { createOfflineChatControl } = require('../diagnostics/offline-chat-control');
const { createAmbientMotion } = require('../behavior/ambient-motion');
const { createWebDashboard } = require('../web/dashboard');
const { createBotFleetManager } = require('../web/bot-fleet');
const { CustomPacketSender } = require('../web/custom-packet-sender');
const { getProtocolPacketCatalog } = require('../web/protocol-catalog');
const { getDeveloperToolCatalog, listStoredProfilePlayers, runDeveloperTool } = require('../web/developer-tools');
const { createOfflineProfileRecovery } = require('../social/offline-profile-recovery');
const { parseAgentConfig } = require('../agents/config');
const { createFollowAgent } = require('../agents/follow-agent');
const { createAiPauseState } = require('../agents/ai-pause-state');
const { createCraftAgent } = require('../agents/craft-agent');
const { recordAgentEvent } = require('../diagnostics/agent-events');
const { createAutoAgent } = require('../agents/auto-agent');
const { createResourceHost } = require('../world/resource-host');
const { createCraftingHost } = require('../world/crafting-host');
const { safetyReason } = require('../cognition/goal-catalog');
const { createWorldModel } = require('../cognition/world-model');
const { createExperienceMemory } = require('../cognition/experience-memory');
const { createProfileRegistry, createProfileResponder } = require('../ai/profile-registry');
const { createPlayerConversation } = require('../ai/player-conversation');
const { createChatContextSettings } = require('../ai/chat-context-settings');
const { createGameTools, parseRankPriorityOverrides, ALL_TOOLS, READ_ONLY_TOOL_NAMES } = require('../ai/game-tools');
const { createToolControls } = require('../ai/tool-controls');
const toolControls = createToolControls({
  tools: ALL_TOOLS,
  filePath: process.env.FILBOT_TOOL_CONTROLS_FILE ||
    path.resolve(process.cwd(), 'data', 'ai', 'tool-controls.json')
});
const sharedChatContextSettingsPath = path.resolve(process.cwd(), 'data', 'ai', 'chat-context-settings.json');
const chatContextSettings = createChatContextSettings({
  filePath: process.env.FILBOT_AI_CONTEXT_SETTINGS_FILE || sharedChatContextSettingsPath,
  legacyFilePath: process.env.FILBOT_AI_CONTEXT_SETTINGS_FILE ? sharedChatContextSettingsPath : null
});
const { scopeForServer } = require('../social/memory-store');
const { createAsyncMemoryStore } = require('../social/async-memory-store');
const { runMemoryCommand } = require('../social/memory-commands');
const { createServerObserver } = require('../social/server-observer');
const { createSocialContext } = require('../social/social-context');
const { createSocialInitiative } = require('../social/initiative');
const { createEncryptedPlayerProfileStore } = require('../social/encrypted-player-profile-store');
const { createSemanticProfileExtractor } = require('../social/semantic-profile-extractor');
const { createPlayerAnalyzerFocus, resumeAgentUnlessFocused } = require('../social/player-analyzer-focus');
const { parsePlayerAnalyzerFocusCommand } = require('../social/player-analyzer-focus-command');
const { createIdentityResolver, normalizeUuid } = require('../social/identity');
const { createPrivacyGuard } = require('../social/privacy-guard');
const { createChatIdentityBinding } = require('../social/chat-identity-binding');
const { routeAiChat } = require('../social/ai-chat-router');
const { WOODS, WOOD_INPUTS } = require('../skills/inventory-crafting');
const { ProviderRegistry } = require('../ai/provider-registry');
const { createRequestManager } = require('../ai/request-manager');
const { createProviderBalancer } = require('../ai/provider-balancer');
const { createTokenManager } = require('../ai/token-manager');
const { createUsageLedger } = require('../ai/usage-ledger');
const { runProviderSmokeTest } = require('../ai/provider-smoke-test');
const { createStructuredLogger } = require('../diagnostics/structured-logger');
const { getNearbyEntityRows } = require('../terminal/entity-panel');
const { createDegradedLogger } = require('../diagnostics/degraded-logger');
const { loggingConfig } = require('../diagnostics/logging-config');
const { startPerformanceMonitor } = require('../diagnostics/performance-monitor');
const { createOpenAICompatibleProvider } = require('../ai/providers/openai-compatible');
const { createChatTransportMonitor } = require('../diagnostics/chat-transport-monitor');
const { createKickAnalyzer } = require('../diagnostics/kick-analysis');
const { createChatSendQueue } = require('../behavior/chat-send-queue');
const { createOllamaProvider } = require('../ai/providers/ollama');
const { FollowIntent } = require('../behavior/follow-intent');
const {
  DEFAULT_TARGET_LOST_TPA_DELAY_MS,
  DEFAULT_TARGET_TPA_COOLDOWN_MS,
  isValidPlayerName,
  parseTpaCooldownMessage,
  FollowTargetLifecycle,
  shouldRequestInitialTargetTpa,
  shouldRequestTargetTpa
} = require('../behavior/follow-recovery');
const { FollowTrailTracker, createTrailWaypointProgress, DEFAULT_FOLLOW_TRAIL_MAX_AGE_MS } = require('../behavior/follow-trail');
const { flattenChatComponentText } = require('../behavior/chat-component-text');
const { extractPublicPlayerMessage } = require('../social/public-chat-profile');
const { parseIncomingTpaRequest, parseTpaAcceptFeedback, shouldAcceptIncomingTpa } = require('../behavior/tpa-requests');
const { BotBridge } = require('../gtui/bot-bridge');
const { wrapTerminalLine, terminalWidth } = require('../terminal/text-layout');
const { getPanelContentWidth, getPanelVisibleRows, wrapPanelLines } = require('../terminal/panel-layout');
const { toFinglish } = require('../terminal/finglish');
const { chatMessageToAnsi, toFinglishAnsi, wrapAnsiText } = require('../terminal/ansi-chat');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const { buildMineflayerOptions } = require('../terminal/mineflayer-options');
const { computeDashboardLayout } = require('../terminal/dashboard-layout');
const { isCtrlCKey } = require('../terminal/dashboard-input');
const { CommandLineEditor } = require('../terminal/command-line-editor');
const {
  ALLOWLIST_ENVIRONMENT_VARIABLE,
  authorizeServer,
  formatAuthorizationFailure
} = require('../behavior/server-authorization');

if (process.argv.length < 6) {
  console.error('Usage: node connect.js <host> <port> <username> <version> <spaces>');
  process.exit(1);
}

let host = process.argv[2];
let port = Number(process.argv[3]);
const username = process.argv[4];
const version = process.argv[5];
const spaces = process.argv[6] || '0';
const autoAuthAttempts = Number.parseInt(process.argv[7] || '0', 10);
const autoAuth = Number.isInteger(autoAuthAttempts) && autoAuthAttempts > 0;
const forceAuthMode = String(process.argv[8] || '').toLowerCase();
const authPasswordOverride = String(process.env.FILBOT_AUTH_PASSWORD || '');
const postLoginCommands = String(process.env.FILBOT_POST_LOGIN_COMMANDS || '').split(';').map(value => value.trim()).filter(Boolean);
const postLoginDelayMs = Math.round(Number(process.env.FILBOT_POST_LOGIN_DELAY || 5) * 1000);
const postLoginIntervalMs = Math.round(Number(process.env.FILBOT_POST_LOGIN_INTERVAL || 3) * 1000);
if (authPasswordOverride && (!autoAuth || !forceAuthMode)) { console.error('--auth-password requires both --auto-auth and --force-auth.'); process.exit(2); }
if (authPasswordOverride && Buffer.byteLength(authPasswordOverride, 'utf8') > 256) { console.error('--auth-password must not exceed 256 bytes.'); process.exit(2); }
if (postLoginCommands.length > 20 || postLoginCommands.some(command => command.length > 256 || /[\r\n\u0000-\u001f]/u.test(command))) { console.error('--post-login-commands accepts up to 20 commands, each 1–256 printable characters.'); process.exit(2); }
if (!Number.isFinite(postLoginDelayMs) || postLoginDelayMs < 0 || postLoginDelayMs > 3600000 || !Number.isFinite(postLoginIntervalMs) || postLoginIntervalMs < 100 || postLoginIntervalMs > 3600000) { console.error('Invalid post-login timing.'); process.exit(2); }
if (forceAuthMode && !['login', 'register'].includes(forceAuthMode)) {
  console.error('Invalid force-auth mode. Use login or register.');
  process.exit(2);
}
if (forceAuthMode && !autoAuth) {
  console.error('--force-auth requires --auto-auth.');
  process.exit(2);
}
const registerCommand = (process.env.FILBOT_REGISTER_COMMAND || 'register').trim().replace(/^\/+/, '');
const loginCommand = (process.env.FILBOT_LOGIN_COMMAND || 'login').trim().replace(/^\/+/, '');

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Invalid port.');
  process.exit(1);
}

let agentConfig;
try {
  agentConfig = parseAgentConfig(process.argv.slice(9));
} catch (error) {
  console.error('Invalid agent configuration: ' + error.message);
  process.exit(2);
}
function readBooleanEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = String(raw).trim().toLowerCase();
  if (!['1', '0', 'true', 'false', 'yes', 'no'].includes(value)) throw new Error(name + ' must be true or false');
  return ['1', 'true', 'yes'].includes(value);
}
function readBoundedNumberEnv(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) throw new Error(name + ' must be between ' + min + ' and ' + max);
  return value;
}
let ambientMotionEnabled, webDashboardEnabled, webDashboardHost, webDashboardPort, webDashboardPassword, terminalUiEnabled, ambientMotionOptions;
try {
  ambientMotionEnabled = readBooleanEnv('FILBOT_AMBIENT_MOTION_ENABLED', false);
  webDashboardEnabled = readBooleanEnv('FILBOT_WEB_DASHBOARD_ENABLED', true);
  webDashboardHost = String(process.env.FILBOT_WEB_DASHBOARD_HOST || '127.0.0.1').trim();
  webDashboardPort = readBoundedNumberEnv('FILBOT_WEB_DASHBOARD_PORT', 8765, 1, 65535);
  webDashboardPassword = String(process.env.FILBOT_WEB_DASHBOARD_PASSWORD || '');
  terminalUiEnabled = readBooleanEnv('FILBOT_TUI_ENABLED', Boolean(process.stdin.isTTY && process.stdout.isTTY));
  const loopbackDashboard = webDashboardHost === 'localhost' || webDashboardHost === '::1' || webDashboardHost === '::ffff:127.0.0.1' || webDashboardHost.startsWith('127.');
  if (webDashboardPassword && (Buffer.byteLength(webDashboardPassword, 'utf8') < 16 || Buffer.byteLength(webDashboardPassword, 'utf8') > 1024)) throw new Error('FILBOT_WEB_DASHBOARD_PASSWORD must contain 16–1024 bytes');
  if (webDashboardEnabled && !loopbackDashboard && !webDashboardPassword) throw new Error('Set FILBOT_WEB_DASHBOARD_PASSWORD (at least 16 bytes) before exposing the dashboard beyond loopback');
  const ambientMinIntervalMs = readBoundedNumberEnv('FILBOT_AMBIENT_MOTION_MIN_INTERVAL_MS', 20000, 5000, 3600000);
  const ambientMaxIntervalMs = readBoundedNumberEnv('FILBOT_AMBIENT_MOTION_MAX_INTERVAL_MS', 40000, ambientMinIntervalMs, 3600000);
  const ambientMinStepMs = readBoundedNumberEnv('FILBOT_AMBIENT_MOTION_MIN_STEP_MS', 800, 100, 1500);
  const ambientMaxStepMs = readBoundedNumberEnv('FILBOT_AMBIENT_MOTION_MAX_STEP_MS', 1600, ambientMinStepMs, 3000);
  const ambientMaxRadiusBlocks = readBoundedNumberEnv('FILBOT_AMBIENT_MOTION_RADIUS_BLOCKS', 5, 1, 16);
  ambientMotionOptions = {
    minIntervalMs: ambientMinIntervalMs,
    maxIntervalMs: ambientMaxIntervalMs,
    minStepMs: ambientMinStepMs,
    maxStepMs: ambientMaxStepMs,
    maxRadiusBlocks: ambientMaxRadiusBlocks,
    lookDurationMs: readBoundedNumberEnv('FILBOT_AMBIENT_MOTION_LOOK_MS', 900, 300, 2500),
    maxLookYaw: readBoundedNumberEnv('FILBOT_AMBIENT_MOTION_LOOK_YAW', 1.1, 0.2, 1.6),
    maxLookPitch: readBoundedNumberEnv('FILBOT_AMBIENT_MOTION_LOOK_PITCH', 0.3, 0.05, 0.6)
  };
} catch (error) {
  console.error('Invalid web/ambient configuration: ' + error.message);
  process.exit(2);
}
let profiles, activeProfile;
try {
  profiles = createProfileRegistry({ customDir: agentConfig.profileDir || null });
  activeProfile = profiles.get(agentConfig.profile);
} catch (error) {
  console.error('Invalid profile configuration: ' + error.message);
  process.exit(2);
}
const profileResponder = createProfileResponder({ getProfile: () => activeProfile });
let serverAuthorization;
try {
  serverAuthorization = authorizeServer(host, port, process.env[ALLOWLIST_ENVIRONMENT_VARIABLE]);
} catch (error) {
  console.error(`Invalid ${ALLOWLIST_ENVIRONMENT_VARIABLE} configuration: ${error.message}`);
  process.exit(2);
}
if (!serverAuthorization.allowed) {
  console.error(formatAuthorizationFailure(serverAuthorization));
  process.exit(3);
}
host = serverAuthorization.target.host;
port = serverAuthorization.target.port;
// One application-scoped logger survives reconnects. Invalid configuration is
// reported before attempting a network connection.
let structuredLog, logConfig;
try { logConfig = loggingConfig(); structuredLog = createStructuredLogger(logConfig); }
catch (error) {
  if (error.code !== 'LOG_BUDGET_UNSUPPORTED' || !logConfig) { console.error('Invalid logging configuration: ' + error.message); process.exit(2); }
  structuredLog = createDegradedLogger(logConfig);
  console.error('Structured logging disabled: configured storage budget cannot yet be safely enforced. Records will be rejected; inspect logging status.');
}
let connectionSessionId = null, movementTraceId = null;
function diagnostic(subsystem, level, event, context = {}, binding = {}) {
  try { if (structuredLog) structuredLog.child(subsystem, binding)[level](event, context); } catch (_) {}
}
function traced(fn, binding = {}) { return structuredLog ? structuredLog.withTrace(fn, binding) : fn(); }
diagnostic('system', 'info', 'APP_START');
const performanceMonitor = startPerformanceMonitor(structuredLog, {
  intervalMs: logConfig.performanceSampleMs,
  directory: logConfig.directory
});

let bot = null;
let agent = null;
let ready = false;
let shuttingDown = false;
let operatorDisconnected = false;
let statusTimer = null;
let forceAuthTimer = null;
let forceAuthTriggered = false;
let postLoginTimers = [];
let postLoginScheduled = false;
const emergencyLocks = { chat: false, movement: false, ai: false, commands: false, actions: false };
let aiWasPausedBeforeEmergencyLock = false;
let movement = null;
let followTimer = null;
let followUsername = null;
const followIntent = new FollowIntent();
let followMovements = null;
let followLastGoalPosition = null;
let followLastGoalAt = 0;
let followLastSprintState = null;
const followProximityController = createFollowProximityController();
const followCorrectionTracker = createFollowCorrectionBurstTracker();
let followLastPathStatus = null;
let followLastNoPathLogAt = 0;
let followLastCorrectionRepathAt = 0;
let followLastStallRepathAt = 0;
let followProgressSample = null;
let followLastPhysicsPosition = null;
let followFlightMode = false;
let followFlightController = null;
let followFlightWarningShown = false;
let movementLifecycle = null;
let movementControlsNeedRelease = false;
let serverAbilitiesCleanup = null;
let followFlightDecisionSignature = null;
let followAirborneSince = 0;
let followTargetLifecycle = new FollowTargetLifecycle();
let followFlightHeadingGated = null;
let followTrailTracker = new FollowTrailTracker();
const followTrailProgress = createTrailWaypointProgress();
let followTrailLastGoal = null;
let followTrailLastGoalAt = 0;
let followTrailGoalActive = false;
let followTrailWaypoints = [];
let followTrailWaypointIndex = 0;
const FOLLOW_TRAIL_WAYPOINT_REACHED_DISTANCE = 1.4;
const FOLLOW_TRAIL_WAYPOINT_GOAL_RADIUS = 1.25;
let followFlightSprintAllowed = false;
let incomingTpaLastAcceptedAt = 0;
let pendingOwnerTpaAccept = null;
const followTpaLastSentAtByTarget = new Map();
const followTpaServerCooldownUntilByTarget = new Map();
const MAX_TRACKED_FOLLOW_TPA_TARGETS = 128;
let followLookAtAt = 0;
let behaviorMonitor = null;
let chatProtocolWriteCount = 0;
let movementTickEndCleanup = null;
let followLookSmoothingCleanup = null;
let sessionLogger = null;
let movementLogger = null;
let gtuiBridge = null;
let ambientMotion = null;
let ambientMotionRequested = ambientMotionEnabled;
let playerAnalyzerFollowTarget = null;
let webDashboard = null;
let botFleet = null;
let loginIdentitySubmitted = false;
const isFleetChild = process.env.FILBOT_FLEET_CHILD === '1' && typeof process.send === 'function';
let reconnectWorkerPair;
try {
  reconnectWorkerPair = createReconnectWorkerPair({
    proxyUrls: isFleetChild
      ? [process.env.FILBOT_PROXY_WORKER_1_URL, process.env.FILBOT_PROXY_WORKER_2_URL]
      : [],
    fallbackProxyUrl: process.env.FILBOT_PROXY_URL
  });
} catch (error) {
  console.error('Invalid reconnect worker configuration: ' + error.message);
  process.exit(2);
}
const proxyPoolAssignmentsActive = isFleetChild && process.env.FILBOT_PROXY_POOL_ASSIGNMENTS_ACTIVE === '1';
if (proxyPoolAssignmentsActive && !reconnectWorkerPair.status().enabled) {
  console.error('Bot Fleet sessions require two Proxy Pool-assigned worker proxies while Start assignments is active; refusing a direct connection.');
  process.exit(2);
}
let connectionWorkerId = null;
let fleetStatusTimer = null;
const customPacketSender = new CustomPacketSender({
  getClient: () => bot && bot._client,
  // Permit protocol-valid login/configuration probes after TCP and Minecraft
  // login have started, even before the bot reaches the play/spawn state.
  isReady: () => Boolean(!shuttingDown && bot && bot._client && bot._client.ended !== true),
  getIdentity: () => ({ username, server: host + ':' + port }),
  isIdentitySubmitted: () => loginIdentitySubmitted
});
function packetCatalogForStage(requestedStage) {
  const stage = requestedStage === 'auto' ? (bot && bot._client && bot._client.state) : requestedStage;
  const effectiveStage = ['login', 'configuration', 'play'].includes(stage) ? stage : 'play';
  return getProtocolPacketCatalog(require('minecraft-data')(version), effectiveStage);
}
function sendFleetIpc(message, callback) {
  if (!isFleetChild || !process.connected || typeof process.send !== 'function') return false;
  try { process.send(message, typeof callback === 'function' ? callback : undefined); return true; } catch (_) { return false; }
}
const processStartedAt = Date.now();
let chatTransportMonitor = null;
let chatSendQueue = null;
let reconnectController = null;
let sonarCompatibility = null;
let sonarReconnectAttempted = false;
let sonarReconnectPending = false;
let sonarReconnectResetTimer = null;
let kickReconnectEligible = false;
let kickReconnectAttempts = 0;
let kickReconnectDelayOverrideMs = null;
let kickReconnectPolicy = null;
let autoReconnectBlocked = false;
let reconnectScheduledAt = null;
let lastConnectionEventReason = null;
let lastReconnectMode = null;
let lastReconnectDelayMs = null;
let manualRestartOverrideSchedule = false;
let scheduleOffline = false;
let operatingSchedule = null;
let networkDiagnosticsTimer = null;
let networkDiagnosticsClient = null;
let networkPacketListener = null;
let lastInboundPacketAt = 0;
let lastKeepAlivePacketAt = 0;
let lastEventLoopWarningAt = 0;
const eventLoopDelay = monitorEventLoopDelay({ resolution: 20 });
const kickAnalyzer = createKickAnalyzer();
const authFile = resolveAuthStoreFile({ root: process.cwd(), configuredPath: process.env.FILBOT_AUTH_FILE });
const authKey = host + ':' + port + '|' + username;
const serverKey = authEngine.normalizeServerKey(host, port);
let authStore = { version: 2, accounts: {}, serverProfiles: {} };
let authSession = authEngine.createSession();
let authProfile = authEngine.createServerProfile(host, port);

function saveAuthStore() {
  writeAuthStoreFile(authFile, authStore);
}

function loadAuthStore() {
  authStore = loadAuthStoreFile(authFile);
  if (!authStore.accounts[authKey]) authStore.accounts[authKey] = { host, port, username, password: null, accountStatus: 'unknown', evidence: [] };
  if (!authStore.serverProfiles[serverKey]) authStore.serverProfiles[serverKey] = authEngine.createServerProfile(host, port);
  authProfile = authStore.serverProfiles[serverKey];
  saveAuthStore();
}

function getAuthRecord() { return authStore.accounts[authKey]; }

function saveAuthRecord(record) {
  authStore.accounts[authKey] = { host, port, username, ...record, updatedAt: new Date().toISOString() };
  saveAuthStore();
}

function persistAuthState() {
  const record = getAuthRecord();
  record.accountStatus = record.accountStatus || 'unknown';
  const migrationEvidence = (record.evidence || []).filter(item => item && item.type === 'legacy_pending_unverified');
  record.evidence = [...migrationEvidence, ...authSession.evidence.slice(-50)].slice(-50);
  record.session = { status: authSession.status, lastDimension: authSession.lastDimension, spawnCount: authSession.spawnCount, updatedAt: new Date().toISOString() };
  authStore.serverProfiles[serverKey] = authProfile;
  saveAuthStore();
}

function makeRandomPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const length = crypto.randomInt(8, 13);
  let password = '';
  for (let i = 0; i < length; i++) password += alphabet[crypto.randomInt(0, alphabet.length)];
  return password;
}

function performAuthAction(action, force = false) {
  if (!autoAuth || !bot || shuttingDown || authSession.antibotPaused) return;
  const record = getAuthRecord();
  const password = action === 'register' ? (authPasswordOverride || record.password || makeRandomPassword()) : (authPasswordOverride || record.password);
  const commandInfo = authEngine.markCommandSent(record, authSession, action, password, Math.min(10, Math.max(1, autoAuthAttempts)), { login: loginCommand, register: registerCommand, force }, authPasswordOverride || null);
  if (!commandInfo) return;
  persistAuthState(); // Persist pending/in-flight state before enqueueing.
  let failureHandled = false;
  const handleSendFailure = error => {
    if (failureHandled) return;
    failureHandled = true;
    diagnostic('authentication', 'warn', 'AUTH_COMMAND_FAILED', {}, { sessionId: connectionSessionId });
    authEngine.applyLifecycleEvent(record, authSession, { type: 'error', reason: 'auth command send failed' }, authProfile);
    persistAuthState();
    const code = error && typeof error.code === 'string' && /^[A-Z0-9_]{2,64}$/u.test(error.code)
      ? error.code : 'CHAT_SEND_FAILED';
    log('ERROR', 'Authentication command could not be sent (' + code + ').');
  };
  if (!sendChat(commandInfo.command, null, handleSendFailure)) {
    handleSendFailure(Object.assign(new Error('Chat outbox rejected authentication command'), { code: 'CHAT_QUEUE_REJECTED' }));
    return;
  }
  diagnostic('authentication', 'info', 'AUTH_COMMAND_QUEUED', {}, { sessionId: connectionSessionId });
  log('AUTH', action === 'login' ? 'Login command queued; waiting for explicit server confirmation.' : 'Registration command queued once; waiting for explicit server confirmation.');
}

function schedulePostLoginCommands() {
  if (postLoginScheduled || !postLoginCommands.length) return;
  postLoginScheduled = true;
  const queueSpacingMs = chatSendQueue && chatSendQueue.status
    ? chatSendQueue.status().intervalMs : 3500;
  const effectiveIntervalMs = Math.max(postLoginIntervalMs, queueSpacingMs);
  log('AUTH', 'Scheduling ' + postLoginCommands.length + ' post-login command(s): first in ' + (postLoginDelayMs / 1000) + 's, then every ' + (effectiveIntervalMs / 1000) + 's (chat queue minimum).');
  postLoginCommands.forEach((command, index) => {
    const timer = setTimeout(() => {
      if (!ready || !bot || shuttingDown || emergencyLocks.commands || emergencyLocks.chat) {
        log('WARN', 'Post-login command ' + (index + 1) + ' skipped because the bot is offline or locked.');
        return;
      }
      const queued = sendChat(command.startsWith('/') ? command : '/' + command,
        null,
        error => log('ERROR', 'Post-login command ' + (index + 1) + ' failed to leave the chat queue (' +
          (error && error.code || 'CHAT_SEND_FAILED') + ').'));
      if (!queued) {
        log('ERROR', 'Post-login command ' + (index + 1) + ' was not queued; check chat/command locks and the outgoing chat queue.');
        return;
      }
      log('AUTH', 'Post-login command ' + (index + 1) + '/' + postLoginCommands.length + ' queued to Mineflayer.');
    }, postLoginDelayMs + index * effectiveIntervalMs);
    postLoginTimers.push(timer);
    if (timer.unref) timer.unref();
  });
}
function clearPostLoginCommands() {
  for (const timer of postLoginTimers) clearTimeout(timer);
  postLoginTimers = [];
  postLoginScheduled = false;
}

function handleAuthMessage(rawMessage) {
  if (!autoAuth || !bot || shuttingDown) return;
  const evidence = authEngine.classifyMessage(cleanText(rawMessage), authProfile);
  if ((evidence.type === 'unclassified' || evidence.type === 'none') &&
      postLoginCommands.length && authSession.inFlightCommand === 'login') {
    diagnostic('authentication', 'debug', 'POST_LOGIN_AUTH_CONFIRMATION_UNCLASSIFIED', {
      messageLength: typeof rawMessage === 'string' ? rawMessage.length : 0
    }, { sessionId: connectionSessionId });
  }
  if (evidence.type === 'unclassified' || evidence.type === 'none') return;
  kickAnalyzer.record('authentication_event');
  if (evidence.type === 'login_required' || evidence.type === 'already_registered') authProfile.authentication.loginRequired = 'confirmed';
  else if (evidence.type === 'register_required') authProfile.authentication.registrationRequired = 'confirmed';
  authProfile.authentication.chatPrompts = 'observed';
  const result = authEngine.applyMessageEvidence(getAuthRecord(), authSession, evidence, { autoAuth: autoAuth && !forceAuthMode });
  if (result.action === 'pause') {
    kickAnalyzer.record('antibot_challenge');
    aiPauseState.pauseManually(agent);
    authProfile.antibot.challengeObserved = true;
    authProfile.antibot.automationPaused = true;
    log('WARN', 'AntiBot challenge detected. Authentication automation is paused; no challenge interaction will be attempted.');
  } else if (result.action === 'login') {
    log('AUTH', 'Explicit login-required evidence received.');
    performAuthAction('login');
  } else if (result.action === 'register') {
    log('AUTH', 'Explicit register-required evidence received.');
    performAuthAction('register');
  } else if (evidence.type === 'login_success') {
    diagnostic('authentication', 'info', 'AUTH_CONFIRMED', { confidence: evidence.confidence }, { sessionId: connectionSessionId });
    log('AUTH', 'Server explicitly confirmed successful login.');
    schedulePostLoginCommands();
  } else if (evidence.type === 'register_success') {
    diagnostic('authentication', 'info', 'REGISTRATION_CONFIRMED', { confidence: evidence.confidence }, { sessionId: connectionSessionId });
    log('AUTH', 'Server confirmed account registration; waiting for login confirmation before post-login commands.');
  } else if (evidence.type === 'trusted_transfer_success') {
    log('AUTH', 'A manually configured trusted server marker confirmed registration; login is still required before post-login commands.');
  }
  persistAuthState();
}


function getFollowTpaTargetValue(map, playerName) {
  if (typeof playerName !== 'string') return 0;
  const key = playerName.toLowerCase();
  if (!map.has(key)) return 0;
  const value = map.get(key);
  // Keep the bounded target history least-recently-used rather than letting a
  // frequently followed player age out while other names are tried.
  map.delete(key);
  map.set(key, value);
  return value;
}

function setFollowTpaTargetValue(map, playerName, value) {
  if (typeof playerName !== 'string') return;
  const key = playerName.toLowerCase();
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_TRACKED_FOLLOW_TPA_TARGETS) {
    map.delete(map.keys().next().value);
  }
}

function handleFollowTpaCooldownMessage(rawMessage) {
  if (!followUsername) return;

  const now = Date.now();
  const lastSentAt = getFollowTpaTargetValue(followTpaLastSentAtByTarget, followUsername);
  // Only associate a cooldown response with a recent TPA we actually sent.
  // This avoids treating an unrelated player's chat as a server rejection.
  if (!lastSentAt || now - lastSentAt > 10 * 60 * 1000) return;

  const cooldown = parseTpaCooldownMessage(cleanText(rawMessage));
  if (!cooldown) return;

  const retryAt = Math.max(
    getFollowTpaTargetValue(followTpaServerCooldownUntilByTarget, followUsername),
    now + cooldown.retryAfterMs
  );
  setFollowTpaTargetValue(followTpaServerCooldownUntilByTarget, followUsername, retryAt);

  const detail = {
    target: followUsername,
    retryAfterMs: Math.max(0, retryAt - now),
    retryAt: new Date(retryAt).toISOString(),
    durationSource: cooldown.durationSource,
    serverMessage: cooldown.message
  };

  if (movementLogger && movementLogger.active) {
    movementLogger.record('follow_tpa_server_cooldown', detail);
  }
  if (sessionLogger) {
    sessionLogger.write({
      kind: 'follow',
      name: 'tpa_server_cooldown',
      state: bot && bot._client && bot._client.state || 'unknown',
      detail
    });
  }

  const waitSeconds = Math.ceil(detail.retryAfterMs / 1000);
  log('WARN', `Server TPA cooldown detected for ${followUsername}; next request is blocked for about ${waitSeconds}s (${cooldown.durationSource}).`);
}

function trySendFollowTpaRequest(reason, now = Date.now()) {
  if (!bot || !followUsername) return false;
  if (!isValidPlayerName(followUsername)) {
    log('WARN', `Cannot send TPA for invalid Minecraft player name: ${followUsername}.`);
    return false;
  }

  const lastSentAt = getFollowTpaTargetValue(followTpaLastSentAtByTarget, followUsername);
  const blockedUntil = getFollowTpaTargetValue(followTpaServerCooldownUntilByTarget, followUsername);
  if (!shouldRequestInitialTargetTpa({ now, lastSentAt, blockedUntil })) {
    if (reason === 'follow_started') {
      const waitMs = blockedUntil > now
        ? blockedUntil - now
        : Math.max(0, DEFAULT_TARGET_TPA_COOLDOWN_MS - (now - lastSentAt));
      const cooldownType = blockedUntil > now ? 'server' : 'per-target';
      log('INFO', `Skipping initial /tpa ${followUsername}; ${cooldownType} cooldown remains for about ${Math.ceil(waitMs / 1000)}s.`);
    }
    return false;
  }

  const command = `/tpa ${followUsername}`;
  if (!sendChat(command)) return false;

  setFollowTpaTargetValue(followTpaLastSentAtByTarget, followUsername, now);
  const detail = {
    target: followUsername,
    command,
    reason,
    cooldownMs: DEFAULT_TARGET_TPA_COOLDOWN_MS
  };
  if (movementLogger && movementLogger.active) {
    movementLogger.record('follow_tpa_request', detail);
  }
  if (sessionLogger) {
    sessionLogger.write({
      kind: 'follow',
      name: 'tpa_request',
      state: bot._client && bot._client.state || 'unknown',
      detail
    });
  }

  if (reason === 'follow_started') {
    log('INFO', `Queued initial ${command} as follow started; continuing to pathfind if the target remains visible.`);
  } else if (reason === 'target_never_acquired') {
    log('INFO', `Target ${followUsername} is outside visibility and has no recoverable trail; queued initial ${command}.`);
  } else {
    log('INFO', `Target ${followUsername} has been missing for at least 60 seconds; queued ${command}.`);
  }
  return true;
}

function handleIncomingTpaRequest(rawMessage) {
  if (!bot || !ready || shuttingDown) return false;
  const request = parseIncomingTpaRequest(cleanText(rawMessage));
  if (!request) return false;

  const now = Date.now();
  if (!shouldAcceptIncomingTpa({ now, lastAcceptedAt: incomingTpaLastAcceptedAt })) {
    return false;
  }

  try {
    if (!sendChat(request.command)) return false;
    incomingTpaLastAcceptedAt = now;
    const detail = { command: request.command, message: request.message };
    if (movementLogger && movementLogger.active) {
      movementLogger.record('incoming_tpa_accepted', detail);
    }
    if (sessionLogger) {
      sessionLogger.write({
        kind: 'follow',
        name: 'incoming_tpa_accepted',
        state: bot._client && bot._client.state || 'unknown',
        detail
      });
    }
    log('INFO', 'Incoming teleport request queued for acceptance with /tpaccept.');
    return true;
  } catch (error) {
    log('WARN', 'Could not accept incoming teleport request: ' + error.message);
    return false;
  }
}

function observePlayerPopulation(initialSpawn = false) {
  if (!bot || !bot.players) return;
  const count = Object.keys(bot.players).filter(name => name.toLowerCase() !== username.toLowerCase()).length;
  authEngine.recordPlayerPopulation(authProfile, count, initialSpawn);
  persistAuthState();
}

function scheduleForcedAuth() {
  if (!forceAuthMode || !autoAuth || forceAuthTriggered) return;
  if (forceAuthTimer) clearTimeout(forceAuthTimer);
  log('AUTH', 'Force auth mode: waiting 5 seconds after first spawn before sending /' + forceAuthMode + '.');
  forceAuthTimer = setTimeout(() => {
    forceAuthTimer = null;
    if (!bot || !ready || shuttingDown) return;
    if (authSession.antibotPaused) {
      log('WARN', 'Forced auth was cancelled because an AntiBot challenge was detected.');
      return;
    }
    const record = getAuthRecord();
    if (forceAuthMode === 'login' && !authPasswordOverride && !record.password) {
      log('ERROR', 'Force login requested, but no saved password exists for this account.');
      return;
    }
    forceAuthTriggered = true;
    performAuthAction(forceAuthMode, true);
  }, 5000);
}

function observeAuthLifecycle(type, reason = '') {
  if (['respawn', 'kick', 'error', 'disconnect'].includes(type)) diagnostic('authentication', 'info', 'AUTH_LIFECYCLE_' + type.toUpperCase(), {}, { sessionId: connectionSessionId });
  authEngine.applyLifecycleEvent(getAuthRecord(), authSession, { type, reason, dimension: bot && bot.game ? bot.game.dimension : null }, authProfile);
  persistAuthState();
}
const chatLines = [];
const logLines = [];
const MAX_LINES = 700;
const panelWidths = { chat: 36, status: 36, logs: 36 };
const pendingPanelUpdates = new Map();
let panelRenderTimer = null;

const screen = blessed.screen({
  smartCSR: true,
  title: `FILbot — ${host}:${port}`,
  fullUnicode: true,
  dockBorders: false
});
// Railway and other process supervisors do not provide an interactive TTY.
// Keep the shared command/log model alive, but do not emit terminal escape sequences.
if (!terminalUiEnabled) screen.render = () => {};

const chatPanel = blessed.box({
  parent: screen,
  top: 0,
  left: 0,
  width: 1,
  height: 1,
  label: ' SERVER CHAT ',
  border: { type: 'line' },
  noOverflow: true,
  wrap: false,
  tags: false,
  style: {
    border: { fg: 'cyan' },
    label: { fg: 'cyan', bold: true },
    fg: 'white'
  }
});

const statusPanel = blessed.box({
  parent: screen,
  top: 0,
  left: 1,
  width: 1,
  height: 1,
  label: ' BOT / SERVER STATUS ',
  border: { type: 'line' },
  noOverflow: true,
  wrap: false,
  tags: false,
  style: {
    border: { fg: 'green' },
    label: { fg: 'green', bold: true },
    fg: 'white'
  }
});

const logPanel = blessed.box({
  parent: screen,
  top: 1,
  left: 1,
  width: 1,
  height: 1,
  label: ' BOT EVENTS / LOGS ',
  border: { type: 'line' },
  noOverflow: true,
  wrap: false,
  tags: false,
  style: {
    border: { fg: 'yellow' },
    label: { fg: 'yellow', bold: true },
    fg: 'white'
  }
});


const divider = blessed.box({
  parent: screen,
  top: 0,
  left: 0,
  width: 1,
  height: 1,
  content: '',
  border: { type: 'line', left: true, right: false, top: false, bottom: false },
  style: { fg: 'gray', border: { fg: 'gray' } },
  tags: false
});

const input = blessed.textbox({
  parent: screen,
  bottom: 0,
  left: 0,
  width: '100%',
  height: 3,
  label: ' COMMAND INPUT  (Enter: run · ↑/↓: history · ←/→: cursor · Home/End: line) ',
  border: { type: 'line' },
  inputOnFocus: true,
  keys: true,
  mouse: true,
  cursor: 'line',
  style: {
    border: { fg: 'white' },
    label: { fg: 'white', bold: true },
    fg: 'white',
    focus: { border: { fg: 'cyan' } }
  }
});

let completionState = null;
let completionRequest = 0;
let commandLineEditor = null;

// Blessed's Textbox appends typed characters and explicitly leaves directional
// editing unimplemented. FILbot owns the command-line editing model so cursor
// movement, insertion and command history behave consistently.
const defaultInputListener = input._listener;
const baseUpdateInputCursor = input._updateCursor.bind(input);
input._updateCursor = function(get) {
  baseUpdateInputCursor(get);
  if (!commandLineEditor || screen.focused !== input) return;
  const remaining = commandLineEditor.getTextAfterCursor().replace(/\t/g, screen.tabc);
  const columns = input.strWidth(remaining);
  if (columns > 0 && screen.program && typeof screen.program.cub === 'function') {
    screen.program.cub(columns);
  }
};

commandLineEditor = new CommandLineEditor({
  setInputValue: value => input.setValue(value),
  render: () => screen.render(),
  updateCursor: () => input._updateCursor(true),
  maxHistory: 100
});

input._listener = function(ch, key) {
  if (commandLineEditor.handle(ch, key)) return;
  if ((key && String(key.name).toLowerCase() === 'tab') || ch === '\t') {
    completeInput().catch(error => log('ERROR', `Completion error: ${error.message}`));
    return;
  }
  return defaultInputListener.call(this, ch, key);
};

async function completeInput() {
  const current = commandLineEditor.getValue();
  if (!current) return;

  // Repeated Tab cycles the same result set instead of issuing another request.
  if (completionState && current === completionState.lastValue && completionState.items.length) {
    completionState.index = (completionState.index + 1) % completionState.items.length;
    completionState.lastValue = completionState.items[completionState.index];
    commandLineEditor.setValue(completionState.lastValue);
    return;
  }

  const serverContext = commandCompletion.parseServerCommandInput(current);
  let matches = [];

  if (serverContext) {
    if (!ready || !bot) return log('WARN', 'Server tab completion requires a connected bot.');
    const requestId = ++completionRequest;
    try {
      // Mineflayer asks the server for protocol-level suggestions. Servers may
      // disable or filter these suggestions, so an empty result is valid.
      const result = await bot.tabComplete(serverContext.query, true, false, 3000);
      if (requestId !== completionRequest || commandLineEditor.getValue() !== current) return;
      matches = commandCompletion.normalizeServerSuggestions(result, serverContext.prefix);
    } catch (error) {
      if (requestId === completionRequest) log('WARN', `Server tab completion failed: ${error.message}`);
      return;
    }
  } else {
    const players = bot && bot.players ? Object.keys(bot.players) : [];
    let files = [];
    try { files = fs.readdirSync(path.resolve(process.cwd(), 'files')).filter(name => !name.startsWith('.')); } catch (_) {}
    matches = commandCompletion.getLocalCompletions(current, players, files);
  }

  if (!matches.length) {
    completionState = null;
    return log('INFO', 'No completion matches. The server may not expose suggestions for this command.');
  }

  completionState = { items: matches, index: 0, lastValue: matches[0] };
  commandLineEditor.setValue(matches[0]);
  if (matches.length > 1) {
    log('DATA', `Tab matches (${matches.length}): ${matches.slice(0, 12).join(' | ')}`);
  }
}

// Clear each previous rectangle before replacing Blessed's position object.
// This also removes stale edge cells when the terminal is resized.
function applyPanelPosition(element, rectangle) {
  element.clearPos();
  element.position = {
    left: rectangle.left,
    top: rectangle.top,
    width: rectangle.width,
    height: rectangle.height
  };
}

// Each frame owns its content directly. Blessed clips content within the
// bordered element itself; there is no second child viewport to drift or leak.
function layoutPanels() {
  const layout = computeDashboardLayout(screen.width, screen.height);

  applyPanelPosition(chatPanel, layout.chat);
  applyPanelPosition(statusPanel, layout.status);
  applyPanelPosition(logPanel, layout.logs);
  applyPanelPosition(divider, layout.divider);
  applyPanelPosition(input, layout.input);

  for (const [panel, visible] of [
    [chatPanel, layout.visibility.chat],
    [statusPanel, layout.visibility.status],
    [logPanel, layout.visibility.logs],
    [divider, layout.visibility.divider]
  ]) {
    if (visible) panel.show();
    else panel.hide();
  }

  panelWidths.chat = layout.chat.width;
  panelWidths.status = layout.status.width;
  panelWidths.logs = layout.logs.width;
  redrawPanel(chatPanel, chatLines, panelWidths.chat);
  redrawPanel(logPanel, logLines, panelWidths.logs);
  renderStatus();
}

function timestamp() {
  return new Date().toLocaleTimeString([], { hour12: false });
}

function cleanText(value) {
  return String(value ?? '')
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/§[0-9a-fk-or]/gi, '')
    .replace(/\r/g, '');
}

function getPanelRenderLimit(panel) {
  const height = Math.max(1, Number(panel && panel.height) || 20);
  // Retain a modest working set, then clip to the exact visible row count.
  return Math.max(12, Math.min(110, Math.ceil(height * 2)));
}

function redrawPanel(panel, target, outerWidth) {
  const recentEntries = target.slice(-getPanelRenderLimit(panel));
  let rendered;
  if (panel === chatPanel) {
    const contentWidth = getPanelContentWidth(panel, outerWidth, 1);
    // Blessed's legacy strWidth under-measures some modern grapheme/emoji
    // sequences. Use the same grapheme-aware width table as our terminal layout
    // code so the final printable cell stays inside the chat frame.
    rendered = recentEntries.flatMap(entry => wrapAnsiText(entry, contentWidth, terminalWidth));
  } else {
    rendered = wrapPanelLines(recentEntries, panel, outerWidth, 1);
  }
  const visibleRows = getPanelVisibleRows(panel);
  panel.setContent(rendered.slice(-visibleRows).join('\n'));
}

function queuePanelRender(target, panel, outerWidth) {
  pendingPanelUpdates.set(panel, { target, innerWidth: outerWidth });
  // Coalesce bursts. Rendering remains on the UI event loop but is capped at
  // roughly 8 frames/s rather than redrawing all history for each chat packet.
  if (!panelRenderTimer) panelRenderTimer = setTimeout(flushPanelUpdates, 120);
}

function flushPanelUpdates() {
  panelRenderTimer = null;
  if (shuttingDown) return;
  for (const [panel, update] of pendingPanelUpdates) {
    redrawPanel(panel, update.target, update.innerWidth);
  }
  pendingPanelUpdates.clear();
  screen.render();
}

function addLine(target, panel, prefix, message) {
  const compact = cleanText(message)
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/§[0-9a-fk-orx]/gi, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  // Logs remain plain Finglish/English. Server formatting is only honored
  // by the dedicated chat renderer below.
  const displayText = toFinglish(compact);
  const line = `[${timestamp()}] ${prefix}${displayText}`;
  target.push(line);
  if (isFleetChild) sendFleetIpc({
    type: 'fleet:line',
    channel: target === chatLines ? 'chat' : 'logs',
    line
  });
  if (target.length > MAX_LINES) target.splice(0, target.length - MAX_LINES);
  if (!terminalUiEnabled && target === logLines) {
    try { process.stdout.write(line + '\n'); } catch (_) {}
  }
  const outerWidth = panel === chatPanel ? panelWidths.chat : panelWidths.logs;
  queuePanelRender(target, panel, outerWidth);
}

function log(level, message) {
  const shortLevel = ({ CONNECTED: 'UP', DISCONNECTED: 'DOWN', 'NETWORK/CLIENT ERROR': 'ERR' })[level] || level;
  addLine(logLines, logPanel, `[${shortLevel}] `, message);
}

diagnostic('security', 'info', 'OWNER_AUTH_CODE_GENERATED', { code: ownerAuth.snapshot().code, status: 'Active' });
log('AUTH', ownerAuth.display());
if (postLoginCommands.length) {
  log('AUTH', 'Configured ' + postLoginCommands.length + ' post-login command(s); waiting for confirmed Minecraft login. First command delay: ' +
    (postLoginDelayMs / 1000) + 's.');
}
if (!terminalUiEnabled) log('INFO', 'Blessed terminal UI disabled because this process has no interactive TTY; use the authenticated Web Console.');
if (webDashboardEnabled) {
  botFleet = createBotFleetManager({
    root: process.cwd(), env: process.env, maxBots: 8,
    primary: { host, port, username },
    getPrimaryPacketStatus: () => customPacketSender.status(),
    sendPrimaryPacket: (action, payload = {}) => {
      if (shuttingDown) throw new Error('FILbot is shutting down');
      if (action === 'packet:start') return customPacketSender.start(payload);
      if (action === 'packet:stop') return customPacketSender.stop();
      throw new Error('Unsupported primary Packet Worker Pool action');
    }
  });
  webDashboard = createWebDashboard({
    botFleet,
    root: process.cwd(), logDirectory: logConfig.directory, ownerAuth, host: webDashboardHost, port: webDashboardPort, password: webDashboardPassword,
    getConsole: botId => botFleet ? botFleet.getConsole(botId, { chat: chatLines, logs: logLines }) : ({ chat: chatLines, logs: logLines }),
    getAiContextSettings: botId => botId && botId !== 'primary'
      ? botFleet.request(botId, 'ai-context:get', {}, 5000)
      : chatContextSettings.get(),
    onAiContextSettingChange: ({ key, enabled } = {}, botId) => {
      if (shuttingDown) throw new Error('FILbot is shutting down');
      return botId && botId !== 'primary'
        ? botFleet.request(botId, 'ai-context:set', { key, enabled }, 5000)
        : chatContextSettings.set(key, enabled);
    },
    getCommands: () => COMMAND_CATALOG,
    getTools: botId => botId && botId !== 'primary'
      ? botFleet.request(botId, 'tools:list', {}, 5000)
      : ALL_TOOLS.map(tool => ({
        function: tool.function,
        readOnly: READ_ONLY_TOOL_NAMES.includes(tool.function.name),
        enabled: toolControls.isEnabled(tool.function.name),
        access: toolControls.getAccess(tool.function.name)
      })),
    onToolToggle: ({ name, enabled } = {}, botId) => {
      if (shuttingDown) return false;
      return botId && botId !== 'primary'
        ? botFleet.request(botId, 'tools:toggle', { name, enabled }, 5000)
        : toolControls.setEnabled(name, enabled);
    },
    onToolAccessChange: ({ name, access } = {}, botId) => {
      if (shuttingDown) return false;
      return botId && botId !== 'primary'
        ? botFleet.request(botId, 'tools:access', { name, access }, 5000)
        : toolControls.setAccess(name, access);
    },
    onToolToggleAll: (enabled, botId) => {
      if (shuttingDown) return false;
      return botId && botId !== 'primary'
        ? botFleet.request(botId, 'tools:toggle-all', { enabled }, 5000)
        : toolControls.setAll(enabled);
    },
    getDeveloperTools: botId => botId && botId !== 'primary'
      ? botFleet.request(botId, 'developer-tools:list', {}, 5000)
      : getDeveloperToolCatalog(),
    getDeveloperToolContext: async botId => {
      if (botId && botId !== 'primary') return botFleet.request(botId, 'developer-tools:context', {}, 10000);
      const candidates = new Set();
      try {
        for (const player of Object.values(bot && bot.players || {})) {
          if (player && typeof player.username === 'string') candidates.add(player.username);
        }
      } catch (_) {}
      try {
        if (await socialMemoryReady) {
          const records = await socialMemory.list({ includeExpired: true });
          for (const record of records) if (record && typeof record.player === 'string') candidates.add(record.player);
        }
      } catch (_) {}
      let profilePlayers = [];
      try {
        profilePlayers = await listStoredProfilePlayers({
          root: process.cwd(), host, port, candidates: [...candidates], env: process.env
        });
      } catch (error) {
        diagnostic('web', 'warn', 'DEVELOPER_PROFILE_INDEX_FAILED', { code: error.code || 'PROFILE_INDEX_ERROR' });
      }
      const profileStatus = playerProfileStore.status();
      return {
        server: { host, port },
        profilePlayers,
        profileStorage: {
          enabled: profileStatus.enabled,
          keyConfiguration: profileStatus.keyConfiguration
        }
      };
    },
    onDeveloperTool: ({ name, arguments: args = {} } = {}, botId) => {
      if (shuttingDown) throw new Error('FILbot is shutting down');
      if (botId && botId !== 'primary') return botFleet.request(botId, 'developer-tools:execute', { name, arguments: args }, 120000);
      return runDeveloperTool({
        name, arguments: args, root: process.cwd(), host, port, env: process.env,
        recoverPlayerProfile: input => offlineProfileRecovery.recover(input)
      });
    },
    onTool: async ({ name, arguments: args = {} } = {}, botId) => {
      if (shuttingDown) throw new Error('FILbot is shutting down');
      if (botId && botId !== 'primary') return botFleet.request(botId, 'tools:execute', { name, arguments: args }, 120000);
      if (!toolControls.isEnabled(name)) return { status: 'tool_disabled' };
      const owner = ownerAuth.snapshot().owner;
      const ownerOnline = Boolean(owner && isAuthenticatedOwnerOnline(owner.username));
      if (!toolControls.isAllowed(name, { isOwner: ownerOnline })) return { status: 'not_authorized' };
      const readOnly = READ_ONLY_TOOL_NAMES.includes(name);
      let sender = username;
      let bound = false;
      if (!readOnly || toolControls.getAccess(name) === 'owner_only') {
        if (!ownerOnline) return { status: 'owner_auth_required' };
        sender = owner.username;
        bound = true;
      }
      return traced(() => chatGameTools.execute({
        name, arguments: args, sender, bound, message: 'Authenticated web dashboard tool invocation'
      }), { sessionId: connectionSessionId });
    },
    onCommand: (command, botId) => {
      if (shuttingDown) throw new Error('FILbot is shutting down');
      if (botId && botId !== 'primary') return botFleet.sendCommand(botId, command);
      return traced(() => executeCommand(command), { sessionId: connectionSessionId });
    },
    onCustomPacket: (action, payload, botId) => {
      if (shuttingDown) throw new Error('FILbot is shutting down');
      if (botId && botId !== 'primary') return botFleet.sendPacket(botId, 'packet:' + action, payload);
      if (action === 'send') return customPacketSender.sendOnce(payload);
      if (action === 'start') return customPacketSender.start(payload);
      if (action === 'stop') return customPacketSender.stop();
      throw new Error('Unsupported custom packet action');
    },
    getPacketStatus: botId => {
      if (botId && botId !== 'primary') return botFleet.packetStatus(botId);
      return customPacketSender.status();
    },
    onPacketPoolAction: (action, payload) => {
      if (shuttingDown) throw new Error('FILbot is shutting down');
      if (action === 'start') return botFleet.startPacketPool(payload);
      if (action === 'stop') return botFleet.stopPacketPool();
      throw new Error('Unsupported Packet Worker Pool action');
    },
    getPacketPoolStatus: () => botFleet.packetPoolStatus(),
    getPacketCatalog: (botId, stage) => {
      if (botId && botId !== 'primary') return botFleet.packetCatalog(botId, stage);
      return packetCatalogForStage(stage);
    },
    onPlayerAnalyzerFocus: enabled => {
      if (shuttingDown) throw new Error('FILbot is shutting down');
      return traced(async () => {
        await executeCommand('player analyzer full focus ' + (enabled ? 'on' : 'off'));
        return playerAnalyzerFocus.status();
      }, { sessionId: connectionSessionId });
    },
    getStatus: botId => {
      const p = bot && bot.entity && bot.entity.position;
      const players = bot && bot.players ? Object.values(bot.players).filter(player => player.username.toLowerCase() !== username.toLowerCase()).length : 0;
      const uptimeSeconds = Math.max(0, Math.floor((Date.now() - processStartedAt) / 1000));
      const uptime = [Math.floor(uptimeSeconds / 3600), Math.floor((uptimeSeconds % 3600) / 60), uptimeSeconds % 60]
        .map(value => String(value).padStart(2, '0')).join(':');
      const connected = Boolean(ready && bot && bot._client && bot._client.state === 'play');
      const retryInMs = reconnectScheduledAt === null ? null : Math.max(0, reconnectScheduledAt - Date.now());
      const primarySnapshot = {
        connected,
        state: shuttingDown ? 'stopping' : connected ? 'connected'
          : (autoReconnectBlocked || operatorDisconnected || scheduleOffline) ? 'offline'
            : reconnectScheduledAt !== null ? 'waiting' : 'starting',
        server: host + ':' + port, username, players,
        health: bot && Number.isFinite(bot.health) ? bot.health : null,
        food: bot && Number.isFinite(bot.food) ? bot.food : null,
        dimension: bot && bot.game ? bot.game.dimension : null,
        position: p && [p.x, p.y, p.z].every(Number.isFinite) ? [p.x, p.y, p.z].map(value => value.toFixed(2)).join(', ') : null,
        ping: bot && bot.player && Number.isFinite(bot.player.ping) ? bot.player.ping : null,
        protocolState: bot && bot._client ? String(bot._client.state || 'unknown') : 'offline',
        lastDisconnectReason: lastConnectionEventReason,
        reconnectWorkers: reconnectWorkerPair.status(),
        reconnect: {
          mode: lastReconnectMode,
          lastDelayMs: lastReconnectDelayMs,
          nextAttemptAt: reconnectScheduledAt === null ? null : new Date(reconnectScheduledAt).toISOString(),
          remainingMs: retryInMs,
          lastReason: lastConnectionEventReason
        },
        uptime,
        playerAnalyzerFullFocus: playerAnalyzerFocus.isEnabled()
      };
      return botFleet ? botFleet.getStatus(botId, primarySnapshot) : primarySnapshot;
    },
    getAmbientMotion: () => ambientMotion ? ambientMotion.status() : { enabled: ambientMotionRequested && !playerAnalyzerFocus.isEnabled(), state: 'waiting_for_spawn' },
    onAmbientToggle: enabled => {
      ambientMotionRequested = enabled;
      return ambientMotion ? ambientMotion.setEnabled(playerAnalyzerFocus.isEnabled() ? false : enabled) : enabled;
    },
    onAmbientStop: () => { if (ambientMotion) ambientMotion.stop('web_panel_stop'); }
  });
  webDashboard.start().then(address => {
    const shownHost = address.address === '::' ? '[::]' : address.address;
    log('WEB', 'Control panel listening at http://' + shownHost + ':' + address.port + ' (' + (webDashboardPassword ? 'panel password' : 'six-digit Owner code') + ' required; 5 failed attempts = 15-minute lockout).');
    if (address.address !== '127.0.0.1' && address.address !== '::1' && address.address !== '::ffff:127.0.0.1') {
      log('WARN', 'Web panel is bound beyond loopback. Use a firewall and HTTPS reverse proxy before remote exposure.');
    }
  }).catch(error => {
    log('ERROR', 'Web control panel failed to start: ' + error.message);
    webDashboard = null;
  });
}
if (agentConfig.ownerOnly) {
  log('INFO', 'Owner-only chat is enabled. Only the one-time authenticated Owner can trigger chat responses and chat-initiated actions; other player messages are ignored.');
}

function chat(message) {
  // Mineflayer's ChatMessage.toAnsi() contains the server-provided Minecraft
  // colors and formatting (bold/italic/underline/strikethrough). Keep these
  // SGR spans only in this chat panel; all other panels stay plain text.
  const formatted = toFinglishAnsi(chatMessageToAnsi(message), toFinglish);
  const chatLine = `[${timestamp()}] ${formatted}`;
  chatLines.push(chatLine);
  if (isFleetChild) sendFleetIpc({ type: 'fleet:line', channel: 'chat', line: chatLine });
  if (chatLines.length > MAX_LINES) chatLines.splice(0, chatLines.length - MAX_LINES);
  queuePanelRender(chatLines, chatPanel, panelWidths.chat);
}

function entityPositionLabel(entity) {
  const p = entity && entity.position;
  return p && [p.x, p.y, p.z].every(Number.isFinite)
    ? `(${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})`
    : '(not in view)';
}

function renderStatus() {
  const p = bot && bot.entity ? bot.entity.position : null;
  const playerRecords = bot && bot.players
    ? Object.values(bot.players).filter(player => player.username.toLowerCase() !== username.toLowerCase())
    : [];
  const playerCount = playerRecords.length;
  const ping = bot && bot.player && Number.isFinite(bot.player.ping)
    ? `${bot.player.ping} ms` : 'unknown';
  const position = p
    ? `${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}`
    : 'not spawned';
  const health = bot && Number.isFinite(bot.health) ? `${bot.health}/20` : 'unknown';
  const food = bot && Number.isFinite(bot.food) ? `${bot.food}/20` : 'unknown';
  const dimension = bot && bot.game ? (bot.game.dimension || 'unknown') : 'unknown';
  if (bot && bot.game && dimension !== 'unknown' && dimension !== authSession.lastDimension) {
    authEngine.applyLifecycleEvent(getAuthRecord(), authSession, { type: 'dimension', dimension }, authProfile);
    persistAuthState();
  }
  const held = bot && bot.heldItem ? bot.heldItem.name : 'empty';
  const moveState = movement || 'idle';
  const behavior = behaviorMonitor ? behaviorMonitor.getSnapshot() : null;
  const behaviorState = behavior ? behavior.lifecycleStage + '/' + behavior.protocolState : 'initializing';
  const physicsState = behavior ? behavior.physics.initialization : 'pending';
  const physicsTicks = behavior ? behavior.physics.ticks : 0;
  const visibleEntities = getNearbyEntityRows(bot, {
    radius: Number(process.env.FILBOT_STATUS_ENTITY_RADIUS) || undefined,
    limit: Number(process.env.FILBOT_STATUS_ENTITY_LIMIT) || undefined
  });
  const logging = structuredLog ? structuredLog.status() : null;
  const loggingState = !logging ? 'OFF'
    : logging.failures.total > 0 || ['failed', 'inspection_required'].includes(logging.recovery.state) ? `DEGRADED (${logging.failures.total})`
      : logging.storage.coordinator === 'ready' ? 'READY' : 'STARTING';

  const content = [
    `Connection : ${ready ? 'CONNECTED' : 'CONNECTING / OFFLINE'}`,
    `Logging    : ${loggingState}`,
    `Target     : ${host}:${port}`,
    `Bot        : ${username} | MC ${version} | Ping ${ping}`,
    `Vitals     : HP ${health} | Food ${food} | ${dimension}`,
    `Position   : ${position}`,
    `Held       : ${held} | Movement: ${moveState}`,
    `Client     : ${behaviorState} | physics: ${physicsState} | ticks: ${physicsTicks}`,
    `Players (${playerCount}):`,
    ...playerRecords.map(player =>
      ` • ${player.username} ${entityPositionLabel(player.entity)}`),
    `Visible entities (${visibleEntities.rows.length}/${visibleEntities.total} within ${visibleEntities.radius} blocks):`,
    ...visibleEntities.rows.map(entry => entry.text)
  ];
  const statusRows = wrapPanelLines(content.map(toFinglish), statusPanel, panelWidths.status, 1);
  statusPanel.setContent(statusRows.slice(0, getPanelVisibleRows(statusPanel)).join('\n'));
  screen.render();
}

function getFlightRequestPending() {
  return followFlightController ? followFlightController.pending : null;
}

function hasFlightRequestPending() {
  return getFlightRequestPending() !== null;
}

function isMovementReady() {
  return Boolean(movementLifecycle && movementLifecycle.isReady());
}

function getFollowDiagnosticsSnapshot() {
  if (!bot || !followUsername) return null;
  try {
    return createFollowDiagnosticsSnapshot({
      bot,
      followUsername,
      followFlightMode,
      followFlightPending: getFlightRequestPending(),
      movement,
      pathStatus: followLastPathStatus,
      lastGoalPosition: followLastGoalPosition,
      lastGoalAt: followLastGoalAt,
      now: Date.now(),
      isTargetSprinting: isEntitySprinting
    });
  } catch (error) {
    return { active: true, error: String(error && error.message ? error.message : error).slice(0, 160) };
  }
}

function releaseFollowMovementControls() {
  if (!bot) return;
  // Ground pathfinding owns forward/sprint while a ground path goal is active.
  // This cleanup runs only after that goal is cleared (or while flight/manual
  // steering owns movement), so two active controllers never fight over inputs.
  for (const control of ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']) {
    try { bot.setControlState(control, false); } catch (_) {}
  }
}

function releaseAllMovementOwners() {
  stopGroundFollowPath();
  releaseFollowMovementControls();
  if (gtuiBridge) gtuiBridge.releaseAllControls({ force: true });
}

function suspendMovementForLifecycle(reason) {
  if (agent) agent.suspend();
  const canSendMovementPackets = Boolean(bot && bot._client && bot._client.state === 'play');
  if (canSendMovementPackets) {
    releaseAllMovementOwners();
    movementControlsNeedRelease = false;
  } else {
    // Do not emit Play-state entity_action packets during configuration. Defer
    // clearing Pathfinder and GTUI state until Mineflayer applies the next
    // position correction and resumes physics in Play.
    movementControlsNeedRelease = true;
  }
  followFlightMode = false;
  followFlightHeadingGated = null;
  followProgressSample = null;
  followTrailProgress.reset();
  followLastPhysicsPosition = null;
  followProximityController.reset();
  followCorrectionTracker.reset();
  movement = followUsername
    ? `following ${followUsername} [movement suspended: ${reason}]`
    : null;
  const detail = { reason, followActive: Boolean(followUsername), deferredRelease: movementControlsNeedRelease };
  if (movementLogger && movementLogger.active) {
    movementLogger.record('movement_lifecycle_suspended', detail);
  }
  if (sessionLogger) {
    sessionLogger.write({
      kind: 'movement',
      name: 'lifecycle_suspended',
      state: bot && bot._client && bot._client.state || 'unknown',
      detail
    });
  }
}

function resumeMovementAfterLifecycle(reason) {
  if (!movementControlsNeedRelease) return;
  releaseAllMovementOwners();
  movementControlsNeedRelease = false;
  if (!followUsername) stopFollowFlight();
  const detail = { reason, followActive: Boolean(followUsername) };
  if (movementLogger && movementLogger.active) {
    movementLogger.record('movement_lifecycle_resumed', detail);
  }
  if (sessionLogger) {
    sessionLogger.write({
      kind: 'movement',
      name: 'lifecycle_resumed',
      state: bot && bot._client && bot._client.state || 'unknown',
      detail
    });
  }
}

function cleanupMovementIntegrations() {
  movementControlsNeedRelease = false;
  if (followFlightController) {
    followFlightController.cleanup();
    followFlightController = null;
  }
  if (movementLifecycle) {
    movementLifecycle.cleanup();
    movementLifecycle = null;
  }
  if (serverAbilitiesCleanup) {
    serverAbilitiesCleanup();
    serverAbilitiesCleanup = null;
  }
}

function requestFollowFlight(enabled, now = Date.now()) {
  if (!followFlightController) return false;
  const result = followFlightController.request(enabled, now);
  if (!result.ok) {
    if (!followFlightWarningShown) {
      const reason = result.reason === 'creative_flight_not_allowed'
        ? 'the server has not granted Creative flight to this bot'
        : result.reason === 'protocol_client_unavailable'
          ? 'the Minecraft protocol client is unavailable'
          : result.error ? result.error.message : result.reason;
      log('WARN', `Creative flight was not requested: ${reason}.`);
      followFlightWarningShown = true;
    }
    return false;
  }
  if (!result.ready) return false;
  return true;
}

function stopFollowFlight() {
  const wasFlyingOrPending = getEffectiveFlyingState(bot) ||
    Boolean(followFlightController && followFlightController.pending === true);
  followFlightMode = false;
  followFlightHeadingGated = null;
  if (!wasFlyingOrPending || !followFlightController) return false;
  const result = followFlightController.request(false);
  if (!result.ok) {
    log('WARN', 'Could not request Creative flight release: ' + result.reason);
  } else if (result.sent) {
    log('INFO', 'Sent the Creative flight-off toggle while stopping follow.');
  }
  return true;
}

function updateCreativeFlightFollow(target, targetSprinting, now) {
  if (!requestFollowFlight(true, now)) {
    releaseFollowMovementControls();
    movement = `following ${followUsername} [flight request pending]`;
    return false;
  }

  const own = bot.entity.position;
  const goal = target.position;
  const dx = goal.x - own.x;
  const dy = goal.y - own.y;
  const dz = goal.z - own.z;
  const horizontalDistance = Math.hypot(dx, dz);
  const totalDistance = Math.hypot(horizontalDistance, dy);
  const chasing = totalDistance > 2.5;

  // Aim using horizontal heading plus a bounded pitch. lookAt() becomes
  // azimuth-unstable when the target is almost directly above/below, which
  // previously caused large yaw changes while there was no horizontal chase.
  const aim = getCreativeFlightLookAngles(own, goal, bot.entity.yaw);
  if (chasing && now - followLookAtAt >= 50) {
    followLookAtAt = now;
    try {
      Promise.resolve(bot.look(aim.yaw, aim.pitch, true)).catch(() => {});
    } catch (_) {}
  }

  // Forward motion is projected along body yaw. During a sharp turn, pause
  // horizontal travel instead of continuing along the stale heading. Keep
  // jump/sneak active so the bot can climb or descend while it turns.
  const desiredYaw = aim.yaw;
  const yawError = Math.atan2(
    Math.sin(desiredYaw - bot.entity.yaw),
    Math.cos(desiredYaw - bot.entity.yaw)
  );
  const headingErrorDegrees = yawError * 180 / Math.PI;
  const headingAligned = Math.abs(headingErrorDegrees) <= 55;
  const allowSprint = shouldAllowFollowSprint(totalDistance, followFlightSprintAllowed);
  followFlightSprintAllowed = allowSprint;
  const headingGated = !headingAligned && horizontalDistance > 1.2;
  if (followFlightHeadingGated !== headingGated) {
    followFlightHeadingGated = headingGated;
    if (movementLogger && movementLogger.active) {
      movementLogger.record('flight_heading_gate', {
        gated: headingGated,
        errorDegrees: headingErrorDegrees,
        desiredYaw,
        maxErrorDegrees: 55
      });
    }
  }

  // The pinned prismarine-physics commit handles creative flight speed,
  // gravity suppression, and jump/sneak altitude changes using entity.flying.
  try {
    bot.setControlState('forward', horizontalDistance > 1.2 && headingAligned);
    bot.setControlState('back', false);
    bot.setControlState('left', false);
    bot.setControlState('right', false);
    bot.setControlState('sprint', horizontalDistance > 1.2 && headingAligned && (allowSprint || targetSprinting));
    bot.setControlState('jump', dy > 0.85);
    bot.setControlState('sneak', dy < -0.85);
  } catch (_) {}

  followFlightMode = true;
  movement = `following ${followUsername} [creative flight${headingGated ? '+turning' : allowSprint || targetSprinting ? '+sprint' : ''}]`;
  return true;
}

function stopGroundFollowPath() {
  try {
    if (bot && bot.pathfinder && bot.pathfinder.goal) {
      bot.pathfinder.setGoal(null);
    }
  } catch (error) {
    log('WARN', 'Could not stop the ground pathfinder: ' + error.message);
  }
  followLastGoalPosition = null;
  followLastGoalAt = 0;
  followLastSprintState = null;
  followLastPathStatus = null;
}

function stopMovement(reason = 'follow_stopped', options = {}) {
  const stoppedFollowTarget = followUsername;
  if (options.preserveFollowIntent === true) {
    const targetToPreserve = stoppedFollowTarget || followIntent.getTarget();
    if (targetToPreserve) followIntent.remember(targetToPreserve);
  } else {
    followIntent.clear();
  }
  if (movementLogger && movementLogger.active) movementLogger.stop(reason);
  if (stoppedFollowTarget && sessionLogger) {
    sessionLogger.write({
      kind: 'follow',
      name: 'stopped',
      state: bot && bot._client && bot._client.state || 'unknown',
      detail: { target: stoppedFollowTarget, movement, reason }
    });
  }
  if (followTimer) clearInterval(followTimer);
  followTimer = null;
  followUsername = null;
  followAirborneSince = 0;
  followTargetLifecycle.reset();
  followTrailTracker.reset();
  followTrailProgress.reset();
  followTrailLastGoal = null;
  followTrailLastGoalAt = 0;
  followTrailGoalActive = false;
  followTrailWaypoints = [];
  followTrailWaypointIndex = 0;
  followFlightSprintAllowed = false;
  followFlightHeadingGated = null;
  followFlightDecisionSignature = null;
  followLastCorrectionRepathAt = 0;
  followLastStallRepathAt = 0;
  followProgressSample = null;
  followLastPhysicsPosition = null;
  followLookAtAt = 0;
  followProximityController.reset();
  followCorrectionTracker.reset();
  if (!bot) {
    movement = null;
    return;
  }
  if (bot._client && bot._client.state === 'play') {
    stopGroundFollowPath();
    stopFollowFlight();
    releaseFollowMovementControls();
    if (gtuiBridge) gtuiBridge.releaseAllControls({ force: true });
  } else {
    movementControlsNeedRelease = true;
    followFlightMode = false;
    followFlightHeadingGated = null;
  }
  movement = null;
  renderStatus();
}

function setMovement(control) {
  if (emergencyLocks.movement) { log('WARN', 'Movement is emergency-locked. Use force-lock unlock movement.'); return; }
  if (!ready || !bot) {
    log('WARN', 'Bot is not connected yet.');
    return;
  }
  if (!isMovementReady()) {
    log('WARN', 'Movement is suspended until the bot is spawned, unmounted, alive, and back in the Play state.');
    return;
  }
  const allowed = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'];
  if (!allowed.includes(control)) {
    log('ERROR', `Unknown movement: ${control}`);
    return;
  }
  const next = !bot.getControlState(control);
  if (next) {
    stopMovement();
    bot.setControlState(control, true);
    movement = control;
  } else {
    bot.setControlState(control, false);
    movement = null;
  }
  log('INFO', `${control} ${next ? 'enabled' : 'disabled'}`);
  renderStatus();
}

function updateGroundFollowPath(target, allowSprint, now, targetSprinting = false) {
  if (followProximityController.paused) return;
  if (!bot || !bot.pathfinder || !followMovements) {
    if (!followFlightWarningShown) {
      log('ERROR', 'Ground pathfinding is unavailable; check mineflayer-pathfinder installation.');
      followFlightWarningShown = true;
    }
    return;
  }

  if (followLastSprintState !== allowSprint) {
    configureSafeFollowMovements(followMovements, allowSprint);
    bot.pathfinder.setMovements(followMovements);
    followLastSprintState = allowSprint;
    followLastGoalPosition = null;
    followLastGoalAt = 0;
  }

  // GoalFollow references the live target entity. Register it as a dynamic
  // goal so mineflayer-pathfinder polls GoalFollow.hasChanged() and replans
  // when the moving target advances. The motion-aware proximity controller is
  // the sole owner of the wider stop/resume deadband.
  const currentGoal = bot.pathfinder.goal;
  if (!currentGoal || currentGoal.entity !== target) {
    const goal = createFollowGoal(GoalFollow, target, DEFAULT_FOLLOW_RANGE);
    setDynamicFollowGoal(bot.pathfinder, goal);
    followLastGoalPosition = {
      x: Math.floor(target.position.x),
      y: Math.floor(target.position.y),
      z: Math.floor(target.position.z)
    };
    followLastGoalAt = now;
    followLastPathStatus = 'pending';
    if (sessionLogger) {
      sessionLogger.write({
        kind: 'pathfinder',
        name: 'follow_goal',
        state: bot._client && bot._client.state || 'unknown',
        detail: {
          target: followUsername,
          goal: { x: goal.x, y: goal.y, z: goal.z, rangeSq: goal.rangeSq },
          targetPosition: followLastGoalPosition,
          allowSprint,
          targetSprinting,
          sprintPolicy: 'distance_hysteresis_only',
          dynamic: true,
          liveEntityGoal: true
        }
      });
    }
  } else if (followLastPathStatus === 'noPath' && now - followLastGoalAt >= 900) {
    // Retry against the same live entity; never replace it with a stale XYZ.
    setDynamicFollowGoal(bot.pathfinder, currentGoal);
    followLastGoalAt = now;
    followLastPathStatus = 'pending';
  }

  movement = `following ${followUsername} [route${allowSprint ? '+sprint' : ''}]`;
}

function recoverStalledGroundFollow(target, targetDistance, now, targetSprinting) {
  const ownPosition = bot && bot.entity && bot.entity.position;
  const targetPosition = target && target.position;
  const goal = bot && bot.pathfinder && bot.pathfinder.goal;
  const serverCorrectionBurst = followCorrectionTracker.isActive(now);

  if (!ready || !bot || !ownPosition || !targetPosition ||
      !goal || goal.entity !== target || followFlightMode ||
      hasFlightRequestPending() || followProximityController.paused ||
      serverCorrectionBurst || !Number.isFinite(targetDistance) ||
      followLastPathStatus === 'noPath') {
    followProgressSample = null;
    return false;
  }

  const current = {
    at: now,
    distance: targetDistance,
    position: {
      x: ownPosition.x,
      y: ownPosition.y,
      z: ownPosition.z
    }
  };

  if (!followProgressSample || now < followProgressSample.at ||
      now - followProgressSample.at < FOLLOW_STALL_WINDOW_MS) {
    if (!followProgressSample) followProgressSample = current;
    return false;
  }

  const previous = followProgressSample;
  const elapsedMs = now - previous.at;
  const distanceGain = current.distance - previous.distance;
  const botDisplacement = Math.hypot(
    current.position.x - previous.position.x,
    current.position.y - previous.position.y,
    current.position.z - previous.position.z
  );
  followProgressSample = current;

  if (!shouldRepathAfterFollowStall({
    followActive: Boolean(followUsername),
    flightMode: followFlightMode || getEffectiveFlyingState(bot),
    targetVisible: true,
    proximityPaused: followProximityController.paused,
    serverCorrectionBurst,
    elapsedMs,
    distanceGain,
    botDisplacement,
    now,
    lastRepathAt: followLastStallRepathAt
  })) {
    return false;
  }

  try {
    const freshGoal = createFollowGoal(GoalFollow, target, DEFAULT_FOLLOW_RANGE);
    setDynamicFollowGoal(bot.pathfinder, freshGoal);
    followLastGoalPosition = {
      x: Math.floor(targetPosition.x),
      y: Math.floor(targetPosition.y),
      z: Math.floor(targetPosition.z)
    };
    followLastGoalAt = now;
    followLastPathStatus = 'pending';
    followLastStallRepathAt = now;

    const detail = {
      reason: 'target_distance_growing_without_bot_progress',
      target: followUsername,
      elapsedMs,
      distanceBefore: previous.distance,
      distanceNow: current.distance,
      distanceGain,
      botDisplacement,
      targetSprinting: Boolean(targetSprinting),
      previousBotPosition: previous.position,
      currentBotPosition: current.position,
      targetPosition: followLastGoalPosition,
      collisionHorizontal: typeof bot.entity.isCollidedHorizontally === 'boolean'
        ? bot.entity.isCollidedHorizontally : null
    };

    if (movementLogger && movementLogger.active) {
      movementLogger.record('follow_stall_repath', detail);
    }
    if (sessionLogger) {
      sessionLogger.write({
        kind: 'pathfinder',
        name: 'follow_stall_repath',
        state: bot._client && bot._client.state || 'unknown',
        detail
      });
    }
    log('WARN', `Follow route rebuilt: target distance increased by ${distanceGain.toFixed(2)} blocks while the bot moved only ${botDisplacement.toFixed(2)} blocks over ${elapsedMs}ms.`);
    return true;
  } catch (error) {
    log('WARN', 'Could not rebuild a stalled follow route: ' + error.message);
    return false;
  }
}

function updateFollowTrailRecovery(now) {
  if (!bot || !bot.pathfinder || !followMovements || !bot.entity || !bot.entity.position) return;

  const lostSince = followTargetLifecycle.lostSince;
  const lostForMs = lostSince > 0 ? now - lostSince : Infinity;
  const recovery = followTrailTracker.getRecoveryPosition(now);

  // The recovery clock starts only after an acquired target disappears.
  // Stop all movement at the 60-second boundary, before the TPA fallback runs.
  if (!recovery || lostSince <= 0 || lostForMs >= DEFAULT_FOLLOW_TRAIL_MAX_AGE_MS) {
    if (followTrailGoalActive || bot.pathfinder.goal) {
      stopGroundFollowPath();
    }
    followTrailGoalActive = false;
    followTrailLastGoal = null;
    followTrailLastGoalAt = 0;
    followTrailWaypoints = [];
    followTrailWaypointIndex = 0;
    followTrailProgress.reset();
    releaseFollowMovementControls();
    movement = `following ${followUsername} [waiting for target / TPA]`;
    return;
  }

  const ownPosition = bot.entity.position;
  if (followTrailWaypoints.length === 0) {
    // Normally initialized on TARGET_LOST. Keep a safe fallback for a
    // one-sample trail or a recovery tick that arrives before initialization.
    followTrailWaypoints = followTrailTracker.getRecoveryWaypoints(ownPosition);
    followTrailWaypointIndex = 0;
  }

  // Walk the recorded breadcrumb route in chronological order. Once the bot
  // catches up with the last recorded point, continue toward the projected
  // position based on the target's latest measured heading.
  while (followTrailWaypointIndex < followTrailWaypoints.length) {
    const waypoint = followTrailWaypoints[followTrailWaypointIndex];
    const waypointDistance = Math.hypot(
      waypoint.x - ownPosition.x,
      waypoint.z - ownPosition.z
    );
    if (waypointDistance > FOLLOW_TRAIL_WAYPOINT_REACHED_DISTANCE) break;
    followTrailWaypointIndex += 1;
  }

  // An unreachable breadcrumb can otherwise trap recovery retrying the same
  // point. Try the next recorded point after sustained, grounded lack of
  // progress; A* still chooses only routes that need no digging or building.
  const shouldSkipWaypoint = followTrailProgress.shouldSkip({
    now,
    position: ownPosition,
    waypointIndex: followTrailWaypointIndex,
    waypointCount: followTrailWaypoints.length,
    status: followTrailGoalActive ? followLastPathStatus : null,
    onGround: bot.entity.onGround === true && !followCorrectionTracker.isActive(now)
  });
  if (shouldSkipWaypoint) {
    const skippedIndex = followTrailWaypointIndex;
    followTrailWaypointIndex += 1;
    const detail = { target: followUsername, skippedIndex, nextIndex: followTrailWaypointIndex,
      waypointCount: followTrailWaypoints.length, reason: 'no_ground_progress' };
    if (movementLogger && movementLogger.active) movementLogger.record('follow_trail_waypoint_skipped', detail);
    if (sessionLogger) sessionLogger.write({ kind: 'follow', name: 'trail_waypoint_skipped',
      state: bot._client && bot._client.state || 'unknown', detail });
    log('WARN', `No progress toward recorded waypoint ${skippedIndex + 1}; trying the next recorded point without changing blocks.`);
  }

  const followingRecordedTrail = followTrailWaypointIndex < followTrailWaypoints.length;
  const destination = followingRecordedTrail
    ? followTrailWaypoints[followTrailWaypointIndex]
    : recovery;
  const goal = {
    x: Math.floor(destination.x),
    y: Math.floor(ownPosition.y),
    z: Math.floor(destination.z)
  };
  const distance = Math.hypot(
    destination.x - ownPosition.x,
    destination.z - ownPosition.z
  );

  // If the bot has reached the end of the recorded route and the projected
  // target position is already within follow distance, wait there until TPA.
  if (!followingRecordedTrail && distance <= FOLLOW_HOLD_DISTANCE) {
    if (followTrailGoalActive || bot.pathfinder.goal) {
      stopGroundFollowPath();
    }
    followTrailGoalActive = false;
    followTrailLastGoal = null;
    followTrailLastGoalAt = 0;
    releaseFollowMovementControls();
    movement = `following ${followUsername} [last trail reached]`;
    return;
  }

  const allowSprint = shouldAllowFollowSprint(distance, followLastSprintState === true);
  if (followLastSprintState !== allowSprint) {
    configureSafeFollowMovements(followMovements, allowSprint);
    bot.pathfinder.setMovements(followMovements);
    followLastSprintState = allowSprint;
  }

  const destinationKind = followingRecordedTrail ? 'recorded_waypoint' : 'projected_heading';
  const destinationIndex = followingRecordedTrail ? followTrailWaypointIndex : null;
  const previous = followTrailLastGoal;
  const goalMoved = !previous ||
    Math.hypot(goal.x - previous.x, goal.z - previous.z) >= 2;
  const destinationChanged = !previous ||
    previous.kind !== destinationKind ||
    previous.waypointIndex !== destinationIndex;
  const retryNoPath = followLastPathStatus === 'noPath' && now - followTrailLastGoalAt >= 900;

  if (!followTrailGoalActive || !bot.pathfinder.goal ||
      goalMoved || destinationChanged || retryNoPath) {
    try {
      const goalRadius = followingRecordedTrail
        ? FOLLOW_TRAIL_WAYPOINT_GOAL_RADIUS
        : 2.5;
      bot.pathfinder.setGoal(new GoalNear(goal.x, goal.y, goal.z, goalRadius), false);
      followTrailGoalActive = true;
      followTrailLastGoal = {
        ...goal,
        kind: destinationKind,
        waypointIndex: destinationIndex
      };
      followTrailLastGoalAt = now;
      followLastPathStatus = 'pending';

      const detail = {
        target: followUsername,
        goal,
        recoveryStage: destinationKind,
        waypointIndex: destinationIndex,
        waypointCount: followTrailWaypoints.length,
        recoverySource: recovery.source,
        recoveryAgeMs: recovery.ageMs,
        projectedDistance: recovery.projectedDistance,
        distance,
        allowSprint
      };
      if (movementLogger && movementLogger.active) {
        movementLogger.record('follow_trail_recovery', detail);
      }
      if (sessionLogger) {
        sessionLogger.write({
          kind: 'follow',
          name: 'trail_recovery',
          state: bot._client && bot._client.state || 'unknown',
          detail
        });
      }

      if (followingRecordedTrail) {
        log('INFO', `Continuing recorded route (${followTrailWaypointIndex + 1}/${followTrailWaypoints.length}) toward ${goal.x}, ${goal.y}, ${goal.z}.`);
      } else {
        log('INFO', `Recorded route reached; continuing along the last movement heading toward ${goal.x}, ${goal.y}, ${goal.z}.`);
      }
    } catch (error) {
      log('WARN', 'Could not continue the last known follow route: ' + error.message);
      releaseFollowMovementControls();
    }
  }

  movement = followingRecordedTrail
    ? `following ${followUsername} [recorded trail ${followTrailWaypointIndex + 1}/${followTrailWaypoints.length}${allowSprint ? '+sprint' : ''}]`
    : `following ${followUsername} [last heading${allowSprint ? '+sprint' : ''}]`;
}

function getCurrentBotPositionSnapshot() {
  const position = bot && bot.entity && bot.entity.position;
  if (!position || ![position.x, position.y, position.z].every(Number.isFinite)) return null;
  return { x: position.x, y: position.y, z: position.z };
}

function rememberFollowPhysicsPosition() {
  const position = getCurrentBotPositionSnapshot();
  if (position) followLastPhysicsPosition = position;
}

function handleFollowServerCorrection() {
  if (!bot || !followUsername || !bot.pathfinder || shuttingDown) return;

  const previousPosition = followLastPhysicsPosition;
  const currentPosition = getCurrentBotPositionSnapshot();
  const correctionDistance = previousPosition && currentPosition
    ? Math.hypot(
        currentPosition.x - previousPosition.x,
        currentPosition.y - previousPosition.y,
        currentPosition.z - previousPosition.z
      )
    : null;
  // Every forced move is already applied to bot.entity by Mineflayer; retain
  // that authoritative position. A single small correction should not reset A*,
  // but the correction tracker below coalesces a burst into one recovery path.
  if (currentPosition) followLastPhysicsPosition = currentPosition;

  const goal = bot.pathfinder.goal;
  const targetPlayer = bot.players && bot.players[followUsername];
  const target = targetPlayer && targetPlayer.entity;
  const now = Date.now();
  const correctionBurst = followCorrectionTracker.record(correctionDistance, now);
  const inFlightMode = followFlightMode ||
    hasFlightRequestPending() ||
    getEffectiveFlyingState(bot);

  if (!shouldRepathAfterServerCorrection({
    followActive: Boolean(followUsername),
    flightMode: inFlightMode,
    targetVisible: Boolean(target && target.position),
    goalMatchesTarget: Boolean(goal && target && goal.entity === target),
    proximityPaused: followProximityController.paused,
    correctionBurst: correctionBurst.burstStarted,
    correctionDistance,
    now,
    lastRepathAt: followLastCorrectionRepathAt,
    cooldownMs: FOLLOW_CORRECTION_REPATH_COOLDOWN_MS,
    minCorrectionDistance: FOLLOW_CORRECTION_REPATH_MIN_DISTANCE
  })) {
    return;
  }

  followLastCorrectionRepathAt = now;
  const ownPosition = bot.entity && bot.entity.position;
  const targetPosition = target.position;
  const detail = {
    reason: correctionBurst.burstStarted
      ? 'repeated_small_server_position_corrections'
      : 'significant_server_position_correction',
    target: followUsername,
    correctionDistance,
    correctionBurst: correctionBurst.burstStarted,
    correctionCountInWindow: correctionBurst.count,
    correctionDistanceInWindow: correctionBurst.cumulativeDistance,
    minCorrectionDistance: FOLLOW_CORRECTION_REPATH_MIN_DISTANCE,
    cooldownMs: FOLLOW_CORRECTION_REPATH_COOLDOWN_MS,
    previousPosition,
    botPosition: ownPosition
      ? { x: ownPosition.x, y: ownPosition.y, z: ownPosition.z }
      : null,
    targetPosition: {
      x: targetPosition.x, y: targetPosition.y, z: targetPosition.z
    },
    goal: {
      x: Number.isFinite(goal.x) ? goal.x : null,
      y: Number.isFinite(goal.y) ? goal.y : null,
      z: Number.isFinite(goal.z) ? goal.z : null
    }
  };

  try {
    // Mineflayer has already applied the server's authoritative position.
    // Rebuild A* from that position while retaining the live entity-follow
    // update behavior for subsequent target movement.
    setDynamicFollowGoal(bot.pathfinder, goal);
    followLastGoalPosition = {
      x: Math.floor(targetPosition.x),
      y: Math.floor(targetPosition.y),
      z: Math.floor(targetPosition.z)
    };
    followLastGoalAt = now;
    followLastPathStatus = 'pending';

    if (movementLogger && movementLogger.active) {
      movementLogger.record('follow_server_correction_repath', detail);
    }
    if (sessionLogger) {
      sessionLogger.write({
        kind: 'pathfinder',
        name: 'server_correction_repath',
        state: bot._client && bot._client.state || 'unknown',
        detail
      });
    }
  } catch (error) {
    if (movementLogger && movementLogger.active) {
      movementLogger.record('follow_server_correction_repath_failed', {
        ...detail,
        error: String(error && error.message ? error.message : error).slice(0, 200)
      });
    }
    log('WARN', 'Could not rebuild the follow path after a server position correction: ' + error.message);
  }
}

async function navigateToCoordinate({ x, y, z, signal = null } = {}) {
  if (emergencyLocks.movement) return { status: 'blocked', reason: 'emergency_movement_lock' };
  if (!ready || !bot || !bot.entity || !isMovementReady() ||
      !bot.pathfinder || typeof bot.pathfinder.goto !== 'function' ||
      !followMovements || !bot._client || bot._client.state !== 'play') {
    return { status: 'unavailable', reason: 'movement_not_ready' };
  }
  const origin = bot.entity.position;
  const distance = Math.hypot(x - origin.x, y - origin.y, z - origin.z);
  if (!Number.isFinite(distance) || distance > 64) return { status: 'out_of_range', maxDistance: 64 };
  if (signal && signal.aborted) return { status: 'cancelled' };

  const currentAgent = agent;
  if (currentAgent && currentAgent.inventoryBusy()) return { status: 'inventory_busy' };
  if (currentAgent && currentAgent.snapshot().pending) return { status: 'agent_busy' };
  const wasPaused = Boolean(currentAgent && currentAgent.snapshot().paused);
  if (currentAgent && !wasPaused) currentAgent.pause();

  stopMovement('chat_navigation');
  const goal = new GoalNear(x, y, z, 1);
  let timeoutId = null;
  let abortHandler = null;
  let pathResetHandler = null;
  let stuckResets = 0;
  let timedOut = false;
  const abortPromise = new Promise((_, reject) => {
    abortHandler = () => {
      try { if (bot.pathfinder.goal === goal) bot.pathfinder.setGoal(null); } catch (_) {}
      reject(new Error('navigation cancelled'));
    };
    if (signal) signal.addEventListener('abort', abortHandler, { once: true });
  });
  const stuckPromise = new Promise((_, reject) => {
    pathResetHandler = reason => {
      const resetReason = typeof reason === 'string' ? reason : reason && reason.reason;
      if (resetReason !== 'stuck') return;
      stuckResets += 1;
      if (stuckResets >= 3) {
        try { if (bot.pathfinder.goal === goal) bot.pathfinder.setGoal(null); } catch (_) {}
        reject(new Error('navigation stuck after repeated pathfinder recovery attempts'));
      }
    };
    if (typeof bot.pathfinder.on === 'function') bot.pathfinder.on('path_reset', pathResetHandler);
  });
  movement = 'navigating to ' + x + ' ' + y + ' ' + z;
  renderStatus();
  try {
    await Promise.race([
      bot.pathfinder.goto(goal),
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          timedOut = true;
          try { if (bot.pathfinder.goal === goal) bot.pathfinder.setGoal(null); } catch (_) {}
          reject(new Error('navigation timeout'));
        }, 60000);
      }),
      abortPromise,
      stuckPromise
    ]);
    return { status: 'reached', target: { x, y, z } };
  } catch (error) {
    if (signal && signal.aborted) return { status: 'cancelled' };
    const reason = String(error && error.message || error).slice(0, 120);
    return { status: timedOut ? 'timeout' : /stuck/iu.test(reason) ? 'stuck' : 'no_path', reason };
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    if (signal && abortHandler) signal.removeEventListener('abort', abortHandler);
    if (bot && bot.pathfinder && pathResetHandler && typeof bot.pathfinder.removeListener === 'function') {
      bot.pathfinder.removeListener('path_reset', pathResetHandler);
    }
    try { if (bot && bot.pathfinder && bot.pathfinder.goal === goal) bot.pathfinder.setGoal(null); } catch (_) {}
    if (movement === 'navigating to ' + x + ' ' + y + ' ' + z) movement = null;
    if (currentAgent && !wasPaused && !shuttingDown && agent === currentAgent) currentAgent.resume();
    renderStatus();
  }
}

function followPlayer(playerName) {
  if (emergencyLocks.movement) return log('WARN', 'Movement is emergency-locked. Use force-lock unlock movement.');
  if (!ready || !bot) return log('WARN', 'Bot is not connected yet.');
  if (!isValidPlayerName(playerName)) return log('WARN', 'Usage: .follow <valid Minecraft player name>');
  const player = bot.players && bot.players[playerName];
  const initialTarget = player && player.entity;
  if (!bot.entity) return log('WARN', 'Bot has not spawned into the world yet.');
  if (!bot.pathfinder || !followMovements) return log('ERROR', 'Pathfinding is not initialized; wait for the bot to finish spawning.');

  stopMovement();
  movementTraceId = structuredLog ? structuredLog.newId() : null;
  diagnostic('movement', 'info', 'FOLLOW_REQUESTED', {}, { traceId: movementTraceId, sessionId: connectionSessionId });
  followUsername = playerName;
  followIntent.remember(playerName);
  rememberFollowPhysicsPosition();
  if (movementLogger) {
    try {
      const movementPath = movementLogger.start({ target: playerName, targetEntityId: initialTarget && Number.isInteger(initialTarget.id) ? initialTarget.id : null });
      log('INFO', 'Detailed follow movement trace is being written to ' + path.relative(process.cwd(), movementPath));
    } catch (error) {
      log('WARN', 'Could not start the dedicated movement log: ' + error.message);
    }
  }
  if (sessionLogger) {
    sessionLogger.write({
      kind: 'follow',
      name: 'started',
      state: bot._client && bot._client.state || 'unknown',
      detail: {
        target: playerName,
        targetEntityId: initialTarget && Number.isInteger(initialTarget.id) ? initialTarget.id : null,
        initialTargetPosition: initialTarget && initialTarget.position
          ? { x: initialTarget.position.x, y: initialTarget.position.y, z: initialTarget.position.z }
          : null
      }
    });
  }
  followFlightWarningShown = false;
  followFlightDecisionSignature = null;
  followFlightMode = false;
  followLastCorrectionRepathAt = 0;
  followLastStallRepathAt = 0;
  followProgressSample = null;
  followTargetLifecycle.reset();
  followTrailTracker.reset();
  followTrailProgress.reset();
  followTrailLastGoal = null;
  followTrailLastGoalAt = 0;
  followTrailGoalActive = false;
  followTrailWaypoints = [];
  followTrailWaypointIndex = 0;
  followFlightSprintAllowed = false;
  followFlightHeadingGated = null;
  followProximityController.reset();
  followCorrectionTracker.reset();
  followAirborneSince = 0;
  followLookAtAt = 0;
  movement = `following ${playerName}`;
  trySendFollowTpaRequest('follow_started');
  log('INFO', `Following ${playerName}. An initial TPA is attempted immediately when per-target and server cooldowns allow; pathfinding continues if the target remains visible. The 60-second recovery delay applies only after an acquired target goes missing. Use stop or .unfollow to cancel.`);

  followTimer = setInterval(() => {
    if (!ready || !bot || !followUsername) {
      stopMovement();
      return;
    }

    if (!isMovementReady()) {
      followProgressSample = null;
      // Lifecycle suspension already cleared controls in Play or deferred the
      // release until a fresh Play position update. Avoid setControlState here:
      // sprint/sneak changes write entity_action packets immediately.
      movement = `following ${followUsername} [movement suspended]`;
      return;
    }

    const targetPlayer = bot.players[followUsername];
    const target = targetPlayer && targetPlayer.entity;
    const now = Date.now();
    const targetPosition = target && target.position;
    const targetPositionValid = targetPosition &&
      [targetPosition.x, targetPosition.y, targetPosition.z].every(Number.isFinite);

    if (!targetPositionValid) {
      const targetVisibility = followTargetLifecycle.observe(false, now);
      if (targetVisibility === 'searching') {
        // There is no recorded trail to recover when the target has never
        // entered render distance. The follow-start attempt is subject to the
        // same per-target and server cooldowns, then retried here when due.
        trySendFollowTpaRequest('target_never_acquired', now);
        releaseFollowMovementControls();
        movement = `following ${followUsername} [searching / initial TPA fallback]`;
        return;
      }

      if (targetVisibility === 'lost_started') {
        followProximityController.reset();
        followCorrectionTracker.reset();
        if (movementLogger && movementLogger.active) {
          movementLogger.record('follow_target_lost', {
            target: followUsername,
            reason: 'target_entity_unavailable_after_acquisition',
            lostSince: followTargetLifecycle.lostSince,
            tpaDelayMs: DEFAULT_TARGET_LOST_TPA_DELAY_MS
          });
        }
        if (sessionLogger) {
          sessionLogger.write({
            kind: 'follow',
            name: 'target_lost',
            state: bot._client && bot._client.state || 'unknown',
            detail: {
              target: followUsername,
              reason: 'target_entity_unavailable_after_acquisition',
              lostSince: followTargetLifecycle.lostSince,
              tpaDelayMs: DEFAULT_TARGET_LOST_TPA_DELAY_MS
            }
          });
        }
        followTrailWaypoints = followTrailTracker.getRecoveryWaypoints(bot.entity.position);
        followTrailWaypointIndex = 0;
        followTrailLastGoal = null;
        followTrailLastGoalAt = 0;
        followTrailGoalActive = false;
        stopGroundFollowPath();
        stopFollowFlight();
        releaseFollowMovementControls();
        log('WARN', `Previously acquired target ${followUsername} is no longer visible; replaying ${followTrailWaypoints.length} recorded trail waypoint(s) for up to 60 seconds.`);
      }

      updateFollowTrailRecovery(now);
      const lastTpaAt = getFollowTpaTargetValue(followTpaLastSentAtByTarget, followUsername);
      const blockedUntil = getFollowTpaTargetValue(followTpaServerCooldownUntilByTarget, followUsername);
      if (!isValidPlayerName(followUsername)) {
        log('WARN', `Cannot send TPA for invalid Minecraft player name: ${followUsername}.`);
      } else if (shouldRequestTargetTpa({
        lostSince: followTargetLifecycle.lostSince,
        now,
        lastSentAt: lastTpaAt,
        blockedUntil
      })) {
        trySendFollowTpaRequest('target_missing_after_recovery_delay', now);
      }

      return;
    }

    const targetVisibility = followTargetLifecycle.observe(true, now);
    followTrailTracker.record(target.position, now);
    if (targetVisibility === 'acquired') {
      if (movementLogger && Number.isInteger(target.id)) {
        movementLogger.setTargetEntityId(target.id);
      }
      const detail = {
        target: followUsername,
        entityId: Number.isInteger(target.id) ? target.id : null,
        position: {
          x: target.position.x,
          y: target.position.y,
          z: target.position.z
        }
      };
      if (movementLogger && movementLogger.active) {
        movementLogger.record('follow_target_acquired', detail);
      }
      if (sessionLogger) {
        sessionLogger.write({
          kind: 'follow',
          name: 'target_acquired',
          state: bot._client && bot._client.state || 'unknown',
          detail
        });
      }
      log('INFO', `Target ${followUsername} acquired; follow tracking and trail recording have started.`);
    } else if (targetVisibility === 'returned') {
      if (movementLogger && Number.isInteger(target.id)) {
        movementLogger.setTargetEntityId(target.id);
      }
      followTrailLastGoal = null;
      followTrailLastGoalAt = 0;
      followTrailGoalActive = false;
      followTrailWaypoints = [];
      followTrailWaypointIndex = 0;
      followTrailProgress.reset();
      if (movementLogger && movementLogger.active) {
        movementLogger.record('follow_target_visible', { target: followUsername });
      }
      if (sessionLogger) {
        sessionLogger.write({
          kind: 'follow',
          name: 'target_returned',
          state: bot._client && bot._client.state || 'unknown',
          detail: { target: followUsername }
        });
      }
      log('INFO', `Target ${followUsername} is visible again; resuming follow.`);
    }
    const targetSprinting = isEntitySprinting(target);
    const targetAirborne = isCreativeFlightTarget(bot, targetPlayer, target);
    if (targetAirborne) {
      if (!followAirborneSince) followAirborneSince = now;
    } else {
      followAirborneSince = 0;
    }

    // Java does not broadcast another player's flight ability. Treat this as a
    // heuristic only: the target must be Creative, unsupported, and airborne
    // continuously beyond the short-jump window. Mineflayer's remote entity
    // onGround field is not authoritative and is deliberately not used here.
    // The bot only toggles flight after server-granted mayFly; subsequent
    // abilities packets and position corrections remain authoritative.
    const targetFlying = targetAirborne && hasSustainedCreativeFlight(followAirborneSince, now);
    const flightRequestRejected = Boolean(
      followFlightController && followFlightController.isBlocked(true)
    );
    const flightMirroringEnabled = agentConfig.mirrorCreativeFlight === true;
    const useCreativeFlight = shouldMirrorCreativeFlight(targetFlying, flightMirroringEnabled) && !flightRequestRejected;
    const flightAllowed = isCreativeFlightAllowed(bot);
    const ownY = bot.entity && bot.entity.position && bot.entity.position.y;
    const targetY = target.position && target.position.y;
    const verticalDelta = Number.isFinite(ownY) && Number.isFinite(targetY)
      ? Math.abs(targetY - ownY) : null;
    const flightRequestPending = getFlightRequestPending();
    const flightAckRemainingMs = flightRequestPending !== null &&
      followFlightController && followFlightController.retryAt > now
      ? followFlightController.retryAt - now : 0;
    const botIsCreative = Boolean(bot.game &&
      (bot.game.gameMode === 1 || String(bot.game.gameMode).trim().toLowerCase() === 'creative'));
    const abilitiesKnown = bot._filbotAbilitiesKnown === true;
    const flightReason = !botIsCreative
      ? 'bot_not_creative'
      : !flightMirroringEnabled
        ? 'flight_mirroring_disabled_by_config'
        : !abilitiesKnown
        ? 'server_abilities_unknown'
        : bot.abilities?.mayFly !== true
          ? 'server_mayFly_not_granted'
          : flightRequestRejected
            ? 'server_rejected_flight_toggle'
            : targetFlying ? 'target_sustained_airborne_heuristic' : 'target_not_sustained_airborne';
    const flightDecision = {
      action: useCreativeFlight && flightAllowed ? 'creative_flight' : 'ground_follow',
      reason: flightReason,
      botGameMode: bot.game ? bot.game.gameMode ?? null : null,
      abilitiesKnown,
      mayFly: bot.abilities && typeof bot.abilities.mayFly === 'boolean' ? bot.abilities.mayFly : null,
      flying: getEffectiveFlyingState(bot),
      serverReportedFlying: bot.abilities && typeof bot.abilities.flying === 'boolean'
        ? bot.abilities.flying : null,
      targetGameMode: targetPlayer.gamemode ?? null,
      targetAirborne,
      targetOnGround: null,
      targetOnGroundField: typeof target.onGround === 'boolean' ? target.onGround : null,
      targetGroundStateReliable: false,
      targetFlying,
      verticalDelta,
      flightRequestPending,
      flightAckRemainingMs,
      flightDetection: 'sustained_unsupported_creative_target_heuristic',
      flightMirroringEnabled,
      flightAllowed,
      flightRequestRejected,
      useCreativeFlight
    };
    const flightSignature = JSON.stringify([
      flightDecision.action, flightDecision.reason, flightDecision.botGameMode,
      flightDecision.abilitiesKnown, flightDecision.mayFly, flightDecision.flying,
      flightDecision.serverReportedFlying, flightDecision.targetGameMode,
      flightDecision.targetAirborne, flightDecision.targetOnGround,
      flightDecision.targetOnGroundField, flightDecision.targetFlying,
      flightDecision.flightRequestPending, flightDecision.flightMirroringEnabled,
      flightDecision.flightRequestRejected, flightDecision.useCreativeFlight
    ]);
    if (flightSignature !== followFlightDecisionSignature) {
      followFlightDecisionSignature = flightSignature;
      if (movementLogger && movementLogger.active) {
        movementLogger.record('follow_flight_decision', flightDecision);
      }
    }

    if (flightRequestRejected && targetFlying && !followFlightWarningShown) {
      log('WARN', 'The server reported Creative flight is not enabled; respecting that state and continuing with ground following until permissions change.');
      followFlightWarningShown = true;
    }

    if (useCreativeFlight && flightAllowed) {
      followProgressSample = null;
      if (!followFlightMode) {
        stopGroundFollowPath();
        followProximityController.reset();
        followCorrectionTracker.reset();
        followFlightMode = true;
      }
      updateCreativeFlightFollow(target, targetSprinting, now);
      return;
    }

    if (flightMirroringEnabled && targetFlying && !isCreativeFlightAllowed(bot) && !followFlightWarningShown) {
      log('WARN', `Cannot mirror ${followUsername}'s flight: Creative mode and server-granted mayFly are required. Continuing with ground pathfinding.`);
      followFlightWarningShown = true;
    }

    if (followFlightMode || getEffectiveFlyingState(bot) || hasFlightRequestPending()) {
      if (!requestFollowFlight(false, now)) {
        releaseFollowMovementControls();
        movement = `following ${followUsername} [landing / flight-off pending]`;
        return;
      }
      followFlightMode = false;
      followProximityController.reset();
      followCorrectionTracker.reset();
      followLastGoalPosition = null;
      followLastGoalAt = 0;
      followLastPathStatus = null;
      log('INFO', 'Creative flight is off; ground pathfinding is resuming.');
    }

    const ownPosition = bot.entity && bot.entity.position;
    const targetDistance = ownPosition
      ? Math.hypot(
          target.position.x - ownPosition.x,
          target.position.y - ownPosition.y,
          target.position.z - ownPosition.z
        )
      : Infinity;

    const proximity = followProximityController.update({
      distance: targetDistance,
      now,
      botPosition: ownPosition,
      targetPosition: target.position
    });
    if (proximity.changed) {
      followProgressSample = null;
      if (proximity.paused) {
        // Clearing the dynamic goal also clears Pathfinder-owned controls. The
        // correction and stall recovery handlers are gated on this same state,
        // so neither can recreate a route until proximity resumes.
        stopGroundFollowPath();
        releaseFollowMovementControls();
        movement = `following ${followUsername} [holding distance]`;
        if (movementLogger && movementLogger.active) {
          movementLogger.record('follow_proximity', {
            paused: true,
            distance: targetDistance,
            stopDistance: FOLLOW_HOLD_DISTANCE,
            resumeDistance: FOLLOW_RESUME_DISTANCE,
            confirmedForMs: proximity.pendingMs,
            targetReceding: proximity.targetReceding,
            reason: proximity.reason
          });
        }
        log('DEBUG', `Follow paused at ${targetDistance.toFixed(2)} blocks after a stable proximity interval.`);
      } else {
        if (movementLogger && movementLogger.active) {
          movementLogger.record('follow_proximity', {
            paused: false,
            distance: targetDistance,
            stopDistance: FOLLOW_HOLD_DISTANCE,
            resumeDistance: FOLLOW_RESUME_DISTANCE,
            confirmedForMs: proximity.pendingMs,
            targetReceding: proximity.targetReceding,
            reason: proximity.reason
          });
        }
        log('DEBUG', proximity.reason === 'target_receding'
          ? `Follow resumed because ${followUsername} is moving away inside the proximity band.`
          : `Follow resumed; target is ${targetDistance.toFixed(2)} blocks away.`);
      }
    }

    if (followProximityController.paused) {
      followProgressSample = null;
      // No active path or movement owner remains while proximity is held.
      movement = `following ${followUsername} [holding distance]`;
      return;
    }

    const allowSprint = shouldAllowFollowSprint(
      targetDistance,
      followLastSprintState === true
    );
    updateGroundFollowPath(target, allowSprint, now, targetSprinting);
    recoverStalledGroundFollow(target, targetDistance, now, targetSprinting);
  }, 50);
  renderStatus();
}

async function addCreativeItem(itemName, countText, slotText) {
  if (emergencyLocks.actions) return log('WARN', 'World/inventory actions are emergency-locked.');
  if (!ready || !bot) return log('WARN', 'Bot is not connected yet.');
  if (!bot.game || !(String(bot.game.gameMode || '').toLowerCase() === 'creative' || bot.game.gameMode === 1)) {
    return log('WARN', 'The .item command works only when the bot is in Creative mode.');
  }
  if (!bot.creative || typeof bot.creative.setInventorySlot !== 'function') {
    return log('ERROR', 'Creative inventory API is unavailable in this Mineflayer version.');
  }
  const normalized = String(itemName || '').toLowerCase().replace(/\s+/g, '_');
  const itemDef = bot.registry && bot.registry.itemsByName && bot.registry.itemsByName[normalized];
  if (!itemDef) return log('ERROR', `Unknown item: ${itemName}. Use the Minecraft item name, e.g. diamond_block.`);
  const count = countText ? Number.parseInt(countText, 10) : 1;
  const slot = slotText ? Number.parseInt(slotText, 10) : 36;
  if (!Number.isInteger(count) || count < 1 || count > 64) return log('ERROR', 'Item count must be between 1 and 64.');
  if (!Number.isInteger(slot) || slot < 9 || slot > 44) return log('ERROR', 'Inventory slot must be between 9 and 44 (36–44 are hotbar slots).');
  try {
    const Item = require('prismarine-item')(bot.version);
    await bot.creative.setInventorySlot(slot, new Item(itemDef.id, count, 0));
    log('INFO', `Creative item set: ${normalized} x${count} in inventory slot ${slot}.`);
  } catch (error) {
    log('ERROR', `Could not set creative inventory slot: ${error.message}`);
  }
}

function redactSensitiveChat(message) {
  const value = String(message || '');
  const commandName = value.trim().replace(/^\/+/, '').split(/\s+/, 1)[0].toLowerCase();
  if ([loginCommand.toLowerCase(), registerCommand.toLowerCase()].includes(commandName)) return '/' + commandName + ' [PASSWORD REDACTED]';
  return value;
}

function sendChat(message, onConfirmed = null, onFailure = null, onSubmitted = null, queueOptions = null) {
  if (emergencyLocks.chat) { log('WARN', 'Chat is emergency-locked; outgoing chat/commands are blocked.'); return false; }
  if (!ready || !bot || shuttingDown) { log('WARN', 'Cannot send chat: bot is not connected.'); return false; }
  if (typeof message !== 'string' || !message) return false;
  const metadata = queueOptions && typeof queueOptions === 'object' && !Array.isArray(queueOptions) ? queueOptions : {};
  const queued = Boolean(chatSendQueue && chatSendQueue.enqueue(message, { ...metadata, onConfirmed, onFailure, onSubmitted }));
  if (!queued) {
    diagnostic('chat', 'warn', 'CHAT_OUTBOX_REJECTED', {
      category: message.startsWith('/') ? 'operator' : 'public', messageLength: message.length
    }, { sessionId: connectionSessionId });
    log('WARN', 'Chat was not queued: the outgoing chat queue is full or unavailable.');
    return false;
  }
  const status = chatSendQueue.status();
  diagnostic('chat', 'info', 'CHAT_OUTBOX_QUEUED', {
    category: message.startsWith('/') ? 'operator' : 'public', messageLength: message.length, queueDepth: status.queued
  }, { sessionId: connectionSessionId });
  log('OUT', `Chat queued for Mineflayer bot.chat(): ${redactSensitiveChat(message)} (pending: ${status.queued})`);
  return true;
}

function sendServerCommand(command, { sender } = {}) {
  if (emergencyLocks.commands) return false;
  if (typeof command !== 'string' || !command) return false;
  if (!/^\/{1,2}tpaccept(?:\s|$)/iu.test(command)) {
    return sendChat(command) ? { status: 'queued', delivery: 'unconfirmed' } : false;
  }

  return new Promise(resolve => {
    let settled = false;
    const pending = {
      sender: typeof sender === 'string' ? sender : null,
      submittedAt: 0,
      timer: null,
      finish(outcome) {
        if (settled) return;
        settled = true;
        if (pending.timer) clearTimeout(pending.timer);
        if (pendingOwnerTpaAccept === pending) pendingOwnerTpaAccept = null;
        resolve(outcome);
      }
    };
    const queued = sendChat(command, null,
      () => pending.finish(false),
      () => {
        if (pendingOwnerTpaAccept && pendingOwnerTpaAccept !== pending) {
          pendingOwnerTpaAccept.finish({ status: 'queued', delivery: 'unconfirmed' });
        }
        pending.submittedAt = Date.now();
        pendingOwnerTpaAccept = pending;
        // The server normally answers immediately. Do not hold the chat turn
        // open indefinitely when the server sends no recognizable response.
        pending.timer = setTimeout(() => pending.finish({
          status: 'queued', delivery: 'unconfirmed'
        }), 1800);
        if (pending.timer && typeof pending.timer.unref === 'function') pending.timer.unref();
      });
    if (!queued) pending.finish(false);
  });
}

function consumeTpaAcceptFeedback(rawMessage) {
  const pending = pendingOwnerTpaAccept;
  if (!pending || !pending.submittedAt || Date.now() - pending.submittedAt > 2200) return false;
  const feedback = parseTpaAcceptFeedback(cleanText(rawMessage));
  if (!feedback) return false;
  pending.finish({ status: 'server_rejected', reason: feedback.status });
  diagnostic('chat', 'warn', 'TPA_ACCEPT_REJECTED_BY_SERVER', {
    reason: feedback.status, senderBound: Boolean(pending.sender)
  });
  log('CHAT', 'Server rejected /tpaccept: no pending teleport request.');
  return true;
}

function sendCommand(command) {
  const normalized = command.startsWith('/') ? command : `/${command}`;
  const queued = sendChat(normalized);
  log('INFO', queued ? 'Command queued through Mineflayer; server receipt and execution are not confirmed.' : 'Command was not queued.');
}

async function runFile(filename) {
  const fullPath = path.resolve(process.cwd(), 'files', filename);
  let lines;
  try {
    lines = fs.readFileSync(fullPath, 'utf8')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
  } catch (error) {
    log('ERROR', `Cannot read ${fullPath}: ${error.message}`);
    return;
  }
  log('INFO', `Sending ${lines.length} lines from ${filename}`);
  for (const line of lines) {
    if (!ready || !bot || shuttingDown) break;
    sendChat(line);
    await new Promise(resolve => setTimeout(resolve, 1100));
  }
  log('INFO', `Finished file: ${filename}`);
}

async function listPluginsHints() {
  if (!ready || !bot) return log('WARN', 'Bot is not connected.');
  const probes = ['/version ', '/about ', '/plugins '];
  log('INFO', 'Checking tab completion suggestions (results depend on server settings).');
  for (const probe of probes) {
    try {
      const result = await bot.tabComplete(probe);
      const matches = Array.isArray(result) ? result.map(x => x.match || String(x)) : [];
      if (matches.length) log('DATA', `${probe.trim()}: ${matches.join(', ')}`);
    } catch (error) {
      log('WARN', `Tab completion unavailable for ${probe.trim()}: ${error.message}`);
    }
  }
}

function showPlayers() {
  if (!bot || !bot.players) return log('WARN', 'Player list is not available.');
  const rows = Object.values(bot.players).map(player =>
    `${player.username} | ${entityPositionLabel(player.entity)} | UUID: ${player.uuid || 'unknown'} | ping: ${player.ping ?? 'unknown'}`
  );
  log('DATA', rows.length ? rows.join(' || ') : 'No players currently listed.');
}

function showEntities() {
  if (!bot || !bot.entities) return log('WARN', 'Entity map is not available.');
  const result = getNearbyEntityRows(bot, {
    radius: Number(process.env.FILBOT_STATUS_ENTITY_RADIUS) || undefined,
    limit: Number(process.env.FILBOT_STATUS_ENTITY_LIMIT) || undefined
  });
  log('DATA', result.rows.length
    ? `${result.rows.map(entry => entry.text.trim()).join(' || ')}${result.total > result.rows.length ? ` || showing ${result.rows.length} of ${result.total}` : ''}`
    : 'No visible entities within ' + result.radius + ' blocks of the bot.');
}

const COMMAND_CATALOG = [
  { command: 'clean / .clean', description: 'Clear chat, events, and command history', insert: 'clean' },
  { command: 'clear / .clear', description: 'Alias for clean', insert: 'clear' },
  { command: 'chat <message>', description: 'Send a public chat message', insert: 'chat ' },
  { command: 'cmd /cmd <command>', description: 'Send a server command (slash added automatically)', insert: 'cmd ' },
  { command: 'show-code', description: 'Show the one-time Owner authentication code', insert: 'show-code' },
  { command: 'regenerate-code', description: 'Invalidate the current Owner code and generate a new one', insert: 'regenerate-code' },
  { command: '.move <direction>', description: 'Toggle forward/back/left/right/jump/sprint/sneak', insert: '.move ' },
  { command: 'stop', description: 'Stop all movement', insert: 'stop' },
  { command: 'force-lock status', description: 'Inspect emergency locks', insert: 'force-lock status' },
  { command: 'force-lock unlock <section|all>', description: 'Release an emergency lock', insert: 'force-lock unlock ' },
  { command: '.players', description: 'Print players and positions', insert: '.players' },
  { command: '.entities', description: 'Print nearby mobs, players and entities', insert: '.entities' },
  { command: '.follow <player>', description: 'Follow a player using pathfinding', insert: '.follow ' },
  { command: '.unfollow / stop', description: 'Stop following and release movement', insert: '.unfollow' },
  { command: '.disconnect', description: 'Disconnect from Minecraft but keep FILbot and the web panel running', insert: '.disconnect' },
  { command: 'reconnect / .reconnect', description: 'Reconnect and restore saved follow target', insert: 'reconnect' },
  { command: 'restart / .restart', description: 'Force a fresh connection whether the bot is connected or disconnected', insert: 'restart' },
  { command: 'agent status', description: 'Inspect agent profile, goal and state', insert: 'agent status' },
  { command: 'agent profile list', description: 'List available profiles', insert: 'agent profile list' },
  { command: 'agent profile set <ID>', description: 'Switch the active profile', insert: 'agent profile set ' },
  { command: 'agent goal auto|none|follow:<PLAYER>', description: 'Set the agent goal', insert: 'agent goal ' },
  { command: 'agent goals', description: 'List available goals', insert: 'agent goals' },
  { command: 'agent plan', description: 'Inspect the current action plan', insert: 'agent plan' },
  { command: 'agent explain', description: 'Explain the current agent state', insert: 'agent explain' },
  { command: 'agent memory [clear]', description: 'Inspect or clear agent session memory', insert: 'agent memory' },
  { command: 'agent world', description: 'Inspect the world model', insert: 'agent world' },
  { command: 'agent learning', description: 'Inspect learned experience', insert: 'agent learning' },
  { command: 'agent pause|resume|stop|approve', description: 'Control agent execution', insert: 'agent pause' },
  { command: 'agent mode MODE', description: 'Change agent operating mode', insert: 'agent mode ' },
  { command: 'ai status', description: 'Inspect AI provider configuration', insert: 'ai status' },
  { command: 'ai providers', description: 'Inspect configured providers', insert: 'ai providers' },
  { command: 'ai requests', description: 'Inspect request queue and active jobs', insert: 'ai requests' },
  { command: 'ai usage', description: 'Inspect token usage and accounting', insert: 'ai usage' },
  { command: 'ai history', description: 'Inspect recent AI request history', insert: 'ai history' },
  { command: 'ai limits', description: 'Inspect model and rate limits', insert: 'ai limits' },
  { command: 'ai pause|resume|cancel ID', description: 'Control AI request admission', insert: 'ai pause' },
  { command: 'ai chat status|off|canned|ai|clear', description: 'Control player conversations', insert: 'ai chat status' },
  { command: 'ai memory status|list', description: 'Inspect persistent player memory', insert: 'ai memory status' },
  { command: 'ai memory forget PLAYER CONFIRM', description: 'Forget one player memory', insert: 'ai memory forget ' },
  { command: 'ai memory clear|export CONFIRM', description: 'Clear or export player memory', insert: 'ai memory clear ' },
  { command: 'ai social status', description: 'Inspect proactive social settings', insert: 'ai social status' },
  { command: 'player analyzer full focus on|off|status', description: 'Analyze public chat and build player profiles without conversational replies', insert: 'player analyzer full focus status' },
  { command: 'ai social mode MODE', description: 'Change proactive social mode', insert: 'ai social mode ' },
  { command: 'ai identity status', description: 'Inspect identity assurance counters', insert: 'ai identity status' },
  { command: '.item <name> [count] [slot]', description: 'Put an item into inventory in Creative mode', insert: '.item ' },
  { command: '.plugins', description: 'Query tab-completion hints', insert: '.plugins' },
  { command: '.behavior [trace [n]]', description: 'Inspect protocol phases and Mineflayer physics', insert: '.behavior' },
  { command: '.file <filename>', description: 'Send lines from files/ at intervals', insert: '.file ' },
  { command: 'offline logs on|off|status', description: 'Enable or disable private per-player offline chat logs', insert: 'offline logs status' },
  { command: 'logging status', description: 'Inspect structured logging health', insert: 'logging status' },
  { command: 'logging level <subsystem> <level>', description: 'Change TRACE/DEBUG/INFO/WARN/ERROR/FATAL level', insert: 'logging level ' },
  { command: 'help / .help', description: 'Show the complete command help in Events', insert: 'help' },
  { command: '.exit / exit / quit', description: 'Disconnect the bot and close the process', insert: '.exit' }
];

const COMMAND_HELP_NOTES = [
  '--owner-only         Ignore player chat/actions unless the sender authenticated as Owner',
  'Incoming TPA         Clear incoming requests that ask the bot to use /tpaccept are handled automatically',
  'Auto-auth            --auto-auth [1..10], default: 2 password arguments',
  'Reconnect            Random centisecond delays: 0.50–2.50s, 2.50–3.50s, 7–10s third, then +1s windows.',
  'GameUp cooldown      Respects the server countdown; fallback is 10 minutes 1 second',
  'restart / .restart   Forces a fresh connection, even from a disconnected state',
  'Tab                  Complete local commands or server commands after cmd (terminal only)',
  'Plain text           Also sends a public chat message'
];

function showHelp() {
  ['Commands:', ...COMMAND_CATALOG.map(item => '  ' + item.command.padEnd(27) + item.description), ...COMMAND_HELP_NOTES]
    .forEach(line => log('HELP', line));
}

function initializePathfinding() {
  if (sonarCompatibility && sonarCompatibility.isActive()) {
    if (bot && bot.pathfinder) bot.pathfinder.stop();
    return false;
  }
  if (!bot || !bot.pathfinder || typeof PathfinderMovements !== 'function') {
    log('ERROR', 'mineflayer-pathfinder did not initialize correctly.');
    followMovements = null;
    return false;
  }

  try {
    followMovements = new PathfinderMovements(bot);
    if (!followLookSmoothingCleanup) {
      const lookSmoothing = installFollowLookSmoothing(bot, {
        isEnabled: () => Boolean(followUsername),
        onLook: details => {
          if (movementLogger && movementLogger.active) movementLogger.recordLook(details);
        }
      });
      followLookSmoothingCleanup = lookSmoothing.cleanup;
      // Let mineflayer-pathfinder own forward/sprint state. An additional
      // heading gate races its physicsTick and repeatedly emits START/STOP
      // sprint actions during turns, which is not valid vanilla movement.
      log('INFO', 'Ground follow is owned by dynamic A* GoalFollow; proximity holds are motion-aware, and significant corrections or repeated small-correction bursts request throttled route rebuilds.');
    }
    configureSafeFollowMovements(followMovements, false);
    bot.pathfinder.setMovements(followMovements);
    bot.pathfinder.thinkTimeout = 5000;
    // Keep synchronous A* work below the 50 ms physics cadence so it is less
    // likely to stall packet handling and the Mineflayer movement loop.
    bot.pathfinder.tickTimeout = PATHFINDER_TICK_TIMEOUT_MS;
    followLastGoalPosition = null;
    followLastGoalAt = 0;
    followLastSprintState = null;
    followLastPathStatus = null;
    log('INFO', 'A* pathfinding ready: block breaking/building and parkour disabled; ordinary step/jump routes enabled.');
    return true;
  } catch (error) {
    followMovements = null;
    log('ERROR', 'Could not initialize pathfinding: ' + error.message);
    return false;
  }
}

function showBehaviorReport(traceLimit = 12) {
  if (!behaviorMonitor) return log('WARN', 'Behavior diagnostics are not attached yet.');
  for (const line of behaviorMonitor.formatReport({ traceLimit }).split('\n')) {
    log('BEHAVIOR', line);
  }
}

function cleanDashboard() {
  if (panelRenderTimer) clearTimeout(panelRenderTimer);
  panelRenderTimer = null;
  pendingPanelUpdates.clear();

  const clearedChat = chatLines.length;
  const clearedLogs = logLines.length;
  chatLines.length = 0;
  logLines.length = 0;
  commandLineEditor.clearHistory();
  completionState = null;
  completionRequest += 1;

  chatPanel.setContent('');
  logPanel.setContent('');
  commandLineEditor.clear();

  // Clear the backing screen buffer too, then draw every border and live panel
  // from current geometry. Do not disconnect the bot or erase session files.
  screen.clearRegion(0, screen.width, 0, screen.height, true);
  layoutPanels();

  return { chat: clearedChat, logs: clearedLogs };
}

function setPlayerAnalyzerFullFocus(enabled) {
  const focusStatus = playerAnalyzerFocus.setEnabled(enabled);
  if (focusStatus.enabled) {
    playerConversation.cancelPending();
    if (ambientMotion) ambientMotion.setEnabled(false);
    playerAnalyzerFollowTarget = followUsername || followIntent.getTarget() || playerAnalyzerFollowTarget;
    if (followUsername || movement || (gtuiBridge && gtuiBridge.controlTimers && gtuiBridge.controlTimers.size > 0) ||
        (bot && bot.pathfinder && typeof bot.pathfinder.isMoving === 'function' && bot.pathfinder.isMoving())) {
      stopMovement('player_analyzer_full_focus', { preserveFollowIntent: Boolean(playerAnalyzerFollowTarget) });
    }
  } else {
    if (ambientMotion) ambientMotion.setEnabled(ambientMotionRequested);
    const target = playerAnalyzerFollowTarget;
    playerAnalyzerFollowTarget = null;
    if (target) {
      followIntent.remember(target);
      if (ready && bot && !shuttingDown && bot.players && bot.players[target] && bot.players[target].entity && !followUsername) {
        try { followPlayer(target); }
        catch (_) { log('WARN', 'Could not restore the saved follow target after Player Analyzer Full Focus.'); }
      }
    }
  }
  log('AI', focusStatus.enabled
    ? 'Player Analyzer Full Focus enabled: public chat is being observed and profiled; conversational replies, TPA actions, proactive social messages and autonomous agent work are suppressed.'
    : 'Player Analyzer Full Focus disabled: normal chat and agent behavior restored where it was active before focus mode.');
  return focusStatus;
}

async function executeCommand(raw) {
  const text = raw.trim();
  if (!text) return;
  diagnostic('dashboard', 'info', 'COMMAND_RECEIVED', { category: 'operator' });
  if (text === 'logging status') return log('INFO', structuredLog ? JSON.stringify(structuredLog.status()) : 'Structured logging is disabled.');
  const loggingLevel = /^logging level ([a-z]+) (TRACE|DEBUG|INFO|WARN|ERROR|FATAL)$/u.exec(text);
  if (loggingLevel) {
    try { if (!structuredLog) return log('WARN', 'Structured logging is disabled.'); structuredLog.setLevel(loggingLevel[1], loggingLevel[2]); return log('INFO', 'Logging level changed.'); }
    catch (_) { return log('WARN', 'Invalid logging subsystem or level.'); }
  }
  const cleanCommand = text.toLowerCase();
  const focusCommand = parsePlayerAnalyzerFocusCommand(text);
  if (focusCommand) {
    if (focusCommand.action === 'status') {
      return log('AI', JSON.stringify({
        ...playerAnalyzerFocus.status(),
        extractor: semanticProfileExtractor.status(),
        profileStorage: playerProfileStore.status(),
        chatReplies: playerAnalyzerFocus.isEnabled() ? 'suppressed' : 'normal',
        autonomousAgent: playerAnalyzerFocus.isEnabled() ? 'paused' : 'normal'
      }));
    }
    return setPlayerAnalyzerFullFocus(focusCommand.action === 'on');
  }
  if (cleanCommand === 'clean' || cleanCommand === '.clean' ||
      cleanCommand === 'clear' || cleanCommand === '.clear') {
    cleanDashboard();
    return;
  }
  log('INPUT', text);

  const firstSpace = text.indexOf(' ');
  const command = firstSpace === -1 ? text : text.slice(0, firstSpace);
  const rest = firstSpace === -1 ? '' : text.slice(firstSpace + 1).trim();

  if (cleanCommand === 'show-code') return log('AUTH', ownerAuth.display());
  if (cleanCommand === 'regenerate-code' || cleanCommand === 'regnrate-code') {
    const state = ownerAuth.regenerate();
    diagnostic('security', 'warn', 'OWNER_AUTH_CODE_REGENERATED', { status: state.status, previousCodeInvalidated: true });
    log('AUTH', 'Previous owner code invalidated. ' + ownerAuth.display());
    return;
  }
  if (command === '.help' || command === 'help') return showHelp();
  if (command === '.exit' || command === 'exit' || command === 'quit') return shutdown();
  if (cleanCommand === '.disconnect' || cleanCommand === 'disconnect') {
    operatorDisconnected = true;
    manualRestartOverrideSchedule = false;
    reconnectScheduledAt = null;
    lastReconnectMode = 'operator_disconnect';
    lastReconnectDelayMs = null;
    if (reconnectController) reconnectController.cancel();
    if (ambientMotion) ambientMotion.close();
    ambientMotion = null;
    stopMovement('operator_disconnect');
    const current = bot;
    if (!current || !current._client || current._client.ended === true) {
      log('INFO', 'Already disconnected from Minecraft. FILbot and the web panel remain running; use .reconnect or .restart to connect again.');
      return;
    }
    try {
      if (typeof current.quit === 'function') current.quit('Operator requested disconnect');
      else if (typeof current._client.end === 'function') current._client.end('Operator requested disconnect');
      else return log('WARN', 'The current bot connection cannot be closed safely.');
      log('INFO', 'Disconnect requested. FILbot and the web panel remain running; use .reconnect to connect again.');
    } catch (error) {
      log('WARN', 'Could not disconnect cleanly: ' + (error && error.message || 'unknown error'));
      try { current._client.end('Operator requested disconnect'); } catch (_) {}
    }
    return;
  }
  if (cleanCommand === 'reconnect' || cleanCommand === '.reconnect' ||
      cleanCommand === 'restart' || cleanCommand === '.restart') {
    const forceRestart = cleanCommand === 'restart' || cleanCommand === '.restart';
    operatorDisconnected = false;
    manualRestartOverrideSchedule = forceRestart;
    kickReconnectEligible = false;
    kickReconnectDelayOverrideMs = null;
    kickReconnectPolicy = null;
    reconnectScheduledAt = null;
    autoReconnectBlocked = false;
    kickReconnectAttempts = 0;
    // Cancel pending timers/end handlers first so restart works even when the
    // old bot object is already disconnected or a retry is already queued.
    if (reconnectController) reconnectController.cancel();
    if (!reconnectController || !reconnectController.request({ delayMs: 1000 })) {
      reconnectScheduledAt = null;
      manualRestartOverrideSchedule = false;
      log('WARN', 'Reconnect/restart could not be scheduled. Check the process state.');
    } else {
      reconnectScheduledAt = Date.now() + 1000;
      lastReconnectMode = 'manual_restart';
      lastReconnectDelayMs = 1000;
      log('RECONNECT', forceRestart
        ? 'Forced restart accepted. A fresh Minecraft connection will be started in 1 second, regardless of current connection state.'
        : 'Reconnect accepted. A fresh Minecraft connection will be started in 1 second.');
    }
    return;
  }

  const commandLower = command.toLowerCase();
  if (commandLower === 'player' || commandLower === '.player' ||
      commandLower === 'player-analyzer' || commandLower === '.player-analyzer') {
    const parts = (commandLower === 'player' || commandLower === '.player'
      ? rest.toLowerCase().split(/\s+/u).filter(Boolean)
      : ['analyzer', ...rest.toLowerCase().split(/\s+/u).filter(Boolean)]);
    if (parts.shift() !== 'analyzer') return log('WARN', 'Usage: player analyzer full focus on|off|status');
    const target = parts.shift() || 'full';
    if (target === 'full') {
      if (parts.shift() !== 'focus') return log('WARN', 'Usage: player analyzer full focus on|off|status');
    } else if (target !== 'full-focus') {
      return log('WARN', 'Usage: player analyzer full focus on|off|status');
    }
    const mode = parts.shift() || 'status';
    if (parts.length || !['on', 'off', 'status'].includes(mode)) {
      return log('WARN', 'Usage: player analyzer full focus on|off|status');
    }
    if (mode === 'status') {
      return log('AI', JSON.stringify({
        ...playerAnalyzerFocus.status(),
        extractor: semanticProfileExtractor.status(),
        profileStorage: playerProfileStore.status(),
        chatReplies: playerAnalyzerFocus.isEnabled() ? 'suppressed' : 'normal',
        autonomousAgent: playerAnalyzerFocus.isEnabled() ? 'paused' : 'normal'
      }));
    }
    const focusStatus = playerAnalyzerFocus.setEnabled(mode === 'on');
    if (focusStatus.enabled) {
      playerConversation.cancelPending();
      if (ambientMotion) ambientMotion.setEnabled(false);
      playerAnalyzerFollowTarget = followUsername || followIntent.getTarget() || playerAnalyzerFollowTarget;
      if (followUsername || movement || (gtuiBridge && gtuiBridge.controlTimers && gtuiBridge.controlTimers.size > 0) ||
          (bot && bot.pathfinder && typeof bot.pathfinder.isMoving === 'function' && bot.pathfinder.isMoving())) {
        stopMovement('player_analyzer_full_focus', { preserveFollowIntent: Boolean(playerAnalyzerFollowTarget) });
      }
    } else {
      if (ambientMotion) ambientMotion.setEnabled(ambientMotionRequested);
      const target = playerAnalyzerFollowTarget;
      playerAnalyzerFollowTarget = null;
      if (target) {
        followIntent.remember(target);
        if (ready && bot && !shuttingDown && bot.players && bot.players[target] && bot.players[target].entity && !followUsername) {
          try { followPlayer(target); }
          catch (_) { log('WARN', 'Could not restore the saved follow target after Player Analyzer Full Focus.'); }
        }
      }
    }
    return log('AI', focusStatus.enabled
      ? 'Player Analyzer Full Focus enabled: public chat is being observed and profiled; conversational replies, TPA actions, proactive social messages and autonomous agent work are suppressed.'
      : 'Player Analyzer Full Focus disabled: normal chat and agent behavior restored where it was active before focus mode.');
  }

  if (command === 'offline' && /^logs(?:\s|$)/iu.test(rest)) {
    const [target = 'status', extra] = rest.slice(4).trim().split(/\s+/u);
    if (extra || !['on', 'off', 'status'].includes(target)) {
      return log('WARN', 'Usage: offline logs on|off|status');
    }
    if (target === 'status') {
      return log('DATA', JSON.stringify(offlineChatControl.status()));
    }
    return offlineChatControl.setEnabled(target === 'on')
      ? undefined
      : log('WARN', 'Could not change offline chat logging state.');
  }

  if (command === 'chat') {
    if (emergencyLocks.chat) return log('WARN', 'Chat is emergency-locked.');
    if (!rest) return log('WARN', 'Usage: chat <message>');
    return sendChat(rest);
  }

  if (command === 'cmd' || command === '/cmd') {
    if (emergencyLocks.commands) return log('WARN', 'Server commands are emergency-locked.');
    if (!rest) return log('WARN', 'Usage: cmd <server command>');
    return sendCommand(rest);
  }

  if (command === 'agent' || command === '.agent') {
    if (!agent) return log('WARN', 'Agent is not initialized.');
    const [subcommand = 'status', value, extra] = rest.split(/\s+/);
    try {
      if (subcommand === 'profile') {
        if (!value || value === 'show') return log('AGENT', `profile=${activeProfile.id}; name=${activeProfile.displayName}; description=${activeProfile.description}`);
        if (value === 'list') return log('AGENT', 'profiles=' + profiles.list().join(', '));
        if (value === 'set' && extra) { activeProfile = profiles.get(extra); return log('AGENT', 'Profile set to ' + activeProfile.id); }
        return log('WARN', 'Usage: agent profile [list|show|set ID]');
      }
      if (subcommand === 'status' || subcommand === 'plan' || subcommand === 'explain' || (subcommand === 'goal' && (!value || value === 'show'))) {
        const state = agent.snapshot();
        return log('AGENT', `profile=${activeProfile.id}; worldChanges=${agentConfig.allowWorldChanges}; mode=${state.mode}; goal=${state.goal || (state.target ? 'follow:' + state.target : 'none')}; current=${state.currentGoal || 'none'}; state=${state.status}; paused=${state.paused}; pending=${state.pending}; approval=${state.pendingApproval}; reason=${state.reason || 'none'}; plan=${state.plan ? JSON.stringify(state.plan) : 'none'}; last=${state.lastResult ? state.lastResult.action + '/' + state.lastResult.status : 'none'}`);
      }
      if (subcommand === 'goals') return log('AGENT', agent.getGoals ? JSON.stringify(agent.getGoals()) : 'Auto goal is not active.');
      if (subcommand === 'world') return log('AGENT', JSON.stringify(worldModel.snapshot()));
      if (subcommand === 'learning') return log('AGENT', JSON.stringify(agent.learning ? agent.learning() : {
        status: experienceMemory.status(), lessons: experienceMemory.lessons()
      }));
      if (subcommand === 'memory') {
        if (!agent.memory) return log('AGENT', 'Auto goal is not active.');
        if (value === 'clear') { agent.clearMemory(); return log('AGENT', 'Auto session memory cleared.'); }
        return log('AGENT', JSON.stringify(agent.memory()));
      }
      if (subcommand === 'skills') return log('AGENT', agent.listSkills ? JSON.stringify(agent.listSkills()) : 'Follow agent supports the existing follow controller.');
      if (subcommand === 'pause' || subcommand === 'stop') { playerAnalyzerFocus.preserveAgentPause(); aiPauseState.pauseManually(agent); return log('AGENT', 'Agent paused and its owned follow released.'); }
      if (subcommand === 'resume') {
        if (playerAnalyzerFocus.isEnabled()) return log('WARN', 'The agent remains paused while Player Analyzer Full Focus is enabled. Turn the mode off first.');
        if (agent.snapshot().mode !== 'default' && !aiGenerationAvailable()) return log('WARN', 'AI is not accepting requests (paused or usage accounting unavailable); run ai resume after checking the ledger.');
        aiPauseState.resumeManually(agent); return log('AGENT', 'Agent resumed.');
      }
      if (subcommand === 'approve') return log('AGENT', agent.approve() ? 'Proposal approved.' : 'No executable proposal to approve.');
      if (subcommand === 'mode' && value) {
        if (playerAnalyzerFocus.isEnabled()) return log('WARN', 'Agent mode changes are disabled during Player Analyzer Full Focus.');
        if (value !== 'default' && !aiGenerationAvailable()) return log('WARN', 'AI is not accepting requests (paused or usage accounting unavailable); run ai resume after checking the ledger.');
        aiPauseState.clear();
        agent.setMode(value); return log('AGENT', 'Mode set to ' + value);
      }
      if (subcommand === 'goal' && value) {
        if (value !== 'auto' && value !== 'collect_logs' && value !== 'obtain_wooden_pickaxe' && value !== 'none' && !/^follow:[A-Za-z0-9_]{1,16}$/.test(value) && !/^craft:(stick|crafting_table):(?:[1-9]|[1-5][0-9]|6[0-4])$/.test(value)) return log('WARN', 'Usage: agent goal auto|collect_logs|obtain_wooden_pickaxe|follow:PLAYER|craft:stick:N|craft:crafting_table:N|none');
        switchAgentGoal(value);
        return log('AGENT', 'Goal set to ' + value);
      }
      return log('WARN', 'Usage: agent status|profile|goal|goals|plan|explain|memory|pause|resume|stop|approve|mode');
    } catch (error) { return log('WARN', error.message); }
  }
  if (command === 'ai' || command === '.ai') {
    if (emergencyLocks.ai && !/^\s*(status|requests|usage|history|limits)\b/u.test(rest)) return log('WARN', 'AI controls are emergency-locked. Use force-lock unlock ai.');
    const [sub = 'status', value] = rest.split(/\s+/);
    if (sub === 'identity') {
      if (value && value !== 'status') return log('WARN', 'Usage: ai identity status');
      return log('AI', JSON.stringify(identityResolver.snapshot()));
    }
    if (sub === 'social') {
      const parts = rest.split(/\s+/).slice(1);
      if (!parts.length || parts[0] === 'status') {
        const memoryStatus = socialMemory.status();
        const socialStatus = await socialContext.status();
        return log('AI', JSON.stringify({ mode: agentConfig.socialMode, memoryEnabled: socialStatus.ready, memoryState: memoryStatus.state,
          database: memoryStatus.databaseState, mirror: memoryStatus.mirrorState, durability: memoryStatus.durability,
          records: socialStatus.records, directory: socialMemoryDirectory, identity: 'server player name; unverified roster match is accepted for ordinary chat memory',
          initiative: socialInitiative.snapshot(), privateProfiles: playerProfileStore.status(),
          semanticExtraction: semanticProfileExtractor.status(), playerAnalyzerFullFocus: playerAnalyzerFocus.status(),
          greetingPolicy: 'close-only; at least 10 replied bot turns, 4 distinct interaction days and 3 followups' }));
      }
      if (parts[0] === 'mode' && parts.length === 2 && ['off', 'quiet', 'balanced', 'active'].includes(parts[1])) {
        if (socialInitiative) socialInitiative.cancel();
        playerConversation.clear();
        agentConfig.socialMode = parts[1]; return log('AI', 'Social mode configured as ' + parts[1] + '; persistent memory remains enabled independently.');
      }
      return log('WARN', 'Usage: ai social status|mode off|quiet|balanced|active');
    }
    if (sub === 'profile') {
      const args = rest.split(/\s+/).slice(1);
      const action = args[0] || 'status';
      if (action === 'status' && args.length <= 1) return log('AI', JSON.stringify(playerProfileStore.status()));
      if (action === 'forget' && args.length === 3 && args[2] === 'CONFIRM') {
        try {
          const removed = await playerProfileStore.forget(args[1]);
          await socialMemory.forgetPlayer(args[1]);
          playerConversation.clear();
          return log('AI', removed ? 'Encrypted player profile and SQLite player memories removed.' : 'No encrypted player profile existed; SQLite player memories were removed.');
        } catch (error) { return log('WARN', 'Player-profile erasure failed (' + (error.code || 'PROFILE_ERROR') + ').'); }
      }
      return log('WARN', 'Usage: ai profile status|forget PLAYER CONFIRM');
    }
    if (sub === 'memory') {
      const args = rest.split(/\s+/).slice(1);
      diagnostic('memory', 'info', 'OPERATOR_REQUEST_STARTED', { category: 'operator' });
      const memoryStarted = performance.now();
      try { return await runMemoryCommand({ memory: socialMemory, profileStore: playerProfileStore, args, log, clearSession: () => {
        if (socialInitiative) socialInitiative.cancel();
        playerConversation.clear(); if (socialContext) socialContext.clear();
      } }); } finally {
        try {
          const memoryStatus = structuredLog && socialMemory && socialMemory.status();
          diagnostic('memory', 'info', 'OPERATOR_REQUEST_FINISHED', { durationMs: performance.now() - memoryStarted, state: memoryStatus && memoryStatus.state, revision: memoryStatus && memoryStatus.databaseRevision, pending: memoryStatus && memoryStatus.pending });
        } catch (_) {}
      }
    }
    if (sub === 'requests') return log('AI', JSON.stringify(aiRequestManager.status()));
    if (sub === 'limits') return log('AI', JSON.stringify({ modelLimits: agentConfig.modelLimits, budgetMode: agentConfig.aiBudgetMode, budgets: agentConfig.aiBudgets, rateLimits: agentConfig.aiRateLimits }));
    if (sub === 'usage') {
      const accounting = aiTokenManager.status();
      const ledger = aiTokenManager.ledgerStatus();
      if (ledger.state !== 'ready') {
        return log('WARN', 'AI usage accounting is not ready: ' + JSON.stringify({
          accounting: { state: accounting.state, fault: accounting.fault, persistent: accounting.persistent },
          ledger: { state: ledger.state, lastError: ledger.lastError, lock: ledger.lock, pending: ledger.pending }
        }));
      }
      try {
        const recent = await aiTokenManager.recent(20);
        return log('AI', JSON.stringify({ accounting, ledger, recent }));
      } catch (error) {
        return log('WARN', 'AI usage history unavailable (' + (error.code || 'AI_LEDGER_ERROR') + '); accounting=' + accounting.state + '; ledger=' + aiTokenManager.ledgerStatus().state + '.');
      }
    }
    if (sub === 'history') {
      try { return log('AI', JSON.stringify(await aiTokenManager.recent(50))); }
      catch (error) { return log('WARN', 'AI usage history unavailable (' + (error.code || 'AI_LEDGER_ERROR') + ').'); }
    }
    if (sub === 'pause') {
      aiRequestManager.pause();
      playerConversation.cancelPending();
      const pausedAgent = aiPauseState.pauseForAi(agent);
      return log('AI', pausedAgent
        ? 'AI requests and the AI-mode agent are paused; active provider work may still settle.'
        : 'New AI requests paused; active provider work may still settle.');
    }
    if (sub === 'resume') {
      if (!aiManagementAvailable()) return log('WARN', 'AI management is not ready; requests remain paused.');
      aiRequestManager.resume();
      const resumeAgent = resumeAgentUnlessFocused({ focus: playerAnalyzerFocus, pauseState: aiPauseState, agent });
      return log('AI', resumeAgent ? 'AI request admission resumed and the AI-mode agent restarted.' : 'AI request admission resumed.');
    }
    if (sub === 'cancel' && value) return log('AI', aiRequestManager.cancel(value) ? 'Cancellation requested for ' + value : 'No cancellable request found.');
    if (sub === 'chat') {
      const chatMode = value || 'status';
      if (chatMode === 'status') {
        const histories = await socialMemory.list({ category: 'conversation_history' });
        const persistentPlayers = histories.filter(record => record.content !== '[]').length;
        return log('AI', `chatMode=${agentConfig.chatMode}; persistentPlayers=${persistentPlayers}; activeSessions=${playerConversation.snapshot().rememberedPlayers}`);
      }
      if (chatMode === 'clear') {
        playerConversation.clear();
        if (socialContext) socialContext.clear();
        const cleared = socialContext && typeof socialContext.clearAllConversationHistory === 'function'
          ? await socialContext.clearAllConversationHistory() : 0;
        return log('AI', `Conversation history cleared (${cleared} persistent player histories).`);
      }
      if (!['off', 'canned', 'ai'].includes(chatMode)) return log('WARN', 'Usage: ai chat [status|off|canned|ai|clear]');
      if (chatMode === 'ai' && (!agentConfig.model || !agentConfig.baseUrl || !activeProviderEndpoints.length)) return log('WARN', 'AI chat requires a configured model and available AI provider.');
      if (chatMode === 'ai' && !aiRequestManager.hasModel(agentConfig.model)) return log('WARN', 'Configure an explicit context/maxInput/maxOutput entry for this model in modelLimits before enabling AI chat.');
      if (chatMode === 'ai' && !aiGenerationAvailable()) return log('WARN', 'AI is not accepting requests (paused or usage accounting unavailable); run ai resume after checking the ledger.');
      playerConversation.clear(); if (socialContext) socialContext.clear();
      agentConfig.chatMode = chatMode;
      return log('AI', 'Player chat mode set to ' + chatMode);
    }
    if (sub === 'status' || sub === 'providers' || (sub === 'provider' && !value)) {
      const accounting = aiTokenManager.status();
      const ledger = aiTokenManager.ledgerStatus();
      return log('AI', `provider=${agentConfig.provider}; endpointConfigured=${Boolean(agentConfig.baseUrl)}; secondary=${agentConfig.secondaryProvider || 'disabled'}; model=${agentConfig.model || 'none'}; mode=${agent ? agent.snapshot().mode : 'none'}; chatMode=${agentConfig.chatMode}; managerReady=${aiManagementAvailable()}; requestsPaused=${aiRequestManager.status().paused}; accounting=${accounting.state}; accountingFault=${accounting.fault || 'none'}; ledger=${ledger.state}; ledgerError=${ledger.lastError || 'none'}; ledgerLock=${ledger.lock}`);
    }
    if (sub === 'provider' && value === 'ollama') {
      agentConfig.provider = 'ollama';
      agentConfig.baseUrl = 'http://127.0.0.1:11434';
      agentConfig.apiKeyEnv = '';
      reloadAgentProvider();
      return log('AI', 'Provider set to local Ollama; no model is downloaded automatically.');
    }
    if (sub === 'reload') { reloadAgentProvider(); return log('AI', 'Provider settings reloaded; in-flight advice cancelled.'); }
    if (sub === 'models') {
      if (agentConfig.provider !== 'ollama' || !agentRegistry.has(primaryProviderId())) return log('WARN', 'Installed-model discovery is available for the primary Ollama endpoint only.');
      try {
        const models = await agentRegistry.get(primaryProviderId()).listModels();
        return log('AI', models.length ? `Installed models: ${models.slice(0, 30).join(', ')}` : 'Ollama is available, but no models are installed.');
      } catch (_) { return log('WARN', 'Ollama model discovery failed. Check the local endpoint with ai status.'); }
    }
    if (sub === 'test') {
      if (!aiManagementAvailable()) return log('WARN', 'Durable AI usage accounting is unavailable; inference test is disabled.');
      if (aiRequestManager.status().paused) return log('WARN', 'AI requests are paused; run ai resume before the inference test.');
      if (!activeProviderEndpoints.length || !agentConfig.model) return log('WARN', 'Configure at least one available AI endpoint and exact model before running ai test.');
      const modelLimit = agentConfig.modelLimits[agentConfig.model];
      if (!modelLimit || !aiRequestManager.hasModel(agentConfig.model)) return log('WARN', 'Configure explicit context/maxInput/maxOutput limits for the exact model before running ai test.');
      try {
        const result = await runProviderSmokeTest({ requestManager: aiRequestManager, provider: primaryProviderId(),
          model: agentConfig.model, maxOutputTokens: Math.min(128, modelLimit.maxOutput) });
        return log('AI', `Inference succeeded via ${result.provider}/${result.model}; usage input=${result.inputTokens ?? 'unknown'}, output=${result.outputTokens ?? 'unknown'} tokens.`);
      } catch (error) {
        return log('WARN', 'AI inference test failed (' + (error.code || 'AI_ERROR') + '). Check provider availability, model context limits and usage ledger status.');
      }
    }
    return log('WARN', 'Usage: ai status|models|test|provider [ollama]|reload|requests|usage|history|limits|pause|resume|cancel ID|chat [status|off|canned|ai|clear]');
  }

  if (command === 'force-lock' || command === '.force-lock') {
    const parts = rest.toLowerCase().split(/\s+/).filter(Boolean);
    const section = parts[0] || 'status';
    const sections = ['chat', 'movement', 'ai', 'commands', 'actions', 'all'];
    if (section === 'status') return log('LOCK', 'Emergency locks: ' + JSON.stringify(emergencyLocks));
    if (section === 'unlock') {
      const target = parts[1];
      if (!sections.includes(target)) return log('WARN', 'Usage: force-lock unlock <chat|movement|ai|commands|actions|all>');
      for (const key of target === 'all' ? sections.slice(0, 5) : [target]) emergencyLocks[key] = false;
      if ((target === 'ai' || target === 'all') && !aiWasPausedBeforeEmergencyLock && !emergencyLocks.movement && !emergencyLocks.actions) {
        if (aiManagementAvailable()) aiRequestManager.resume();
        resumeAgentUnlessFocused({ focus: playerAnalyzerFocus, pauseState: aiPauseState, agent });
      }
      if (target === 'ai' || target === 'all') aiWasPausedBeforeEmergencyLock = false;
      if (target === 'movement' || target === 'all') ambientMotionRequested = true;
      log('LOCK', 'Emergency lock released: ' + target + '.');
      return;
    }
    if (!sections.includes(section)) return log('WARN', 'Usage: force-lock [status|chat|movement|ai|commands|actions|all|unlock SECTION]');
    if ((section === 'ai' || section === 'all') && !emergencyLocks.ai) aiWasPausedBeforeEmergencyLock = Boolean(aiRequestManager.status().paused);
    for (const key of section === 'all' ? sections.slice(0, 5) : [section]) emergencyLocks[key] = true;
    if (emergencyLocks.movement) { aiPauseState.pauseManually(agent); stopMovement('emergency_force_lock'); stopGtuiBridge('Emergency movement lock'); ambientMotionRequested = false; if (ambientMotion) { ambientMotion.close(); ambientMotion = null; } }
    if (emergencyLocks.actions) aiPauseState.pauseManually(agent);
    if (emergencyLocks.ai) { aiRequestManager.pause(); playerConversation.cancelPending(); aiPauseState.pauseForAi(agent); }
    log('LOCK', 'EMERGENCY LOCK ENABLED: ' + section + '. State: ' + JSON.stringify(emergencyLocks));
    return;
  }

  if (command === 'stop') {
    aiPauseState.pauseManually(agent);
    stopMovement();
    log('INFO', 'All movement controls released.');
    return;
  }

  if (command === '.move') {
    if (!rest) return log('WARN', 'Usage: .move <forward|back|left|right|jump|sprint|sneak>');
    aiPauseState.pauseManually(agent);
    return setMovement(rest.split(/\s+/)[0]);
  }

  if (command === '.players') return showPlayers();
  if (command === '.entities') return showEntities();
  if (command === '.follow') { aiPauseState.pauseManually(agent); return followPlayer(rest.split(/\s+/)[0]); }
  if (command === '.unfollow') { aiPauseState.pauseManually(agent); stopMovement(); log('INFO', 'Follow stopped.'); return; }
  if (command === '.item') {
    if (agent && agent.inventoryBusy && agent.inventoryBusy()) return log('WARN', 'Inventory is busy with a crafting operation.');
    const parts = rest.split(/\s+/).filter(Boolean);
    if (!parts.length) return log('WARN', 'Usage: .item <item_name> [count] [slot]');
    return addCreativeItem(parts[0], parts[1], parts[2]);
  }
  if (command === '.plugins') return listPluginsHints();
  if (command === '.behavior') {
    const parts = rest.split(/\s+/).filter(Boolean);
    if (parts.length && parts[0] !== 'trace') return log('WARN', 'Usage: .behavior [trace [1..30]]');
    const traceLimit = parts.length > 1 ? Number.parseInt(parts[1], 10) : 12;
    if (parts.length > 1 && (!Number.isInteger(traceLimit) || traceLimit < 1 || traceLimit > 30)) {
      return log('WARN', 'Trace length must be between 1 and 30.');
    }
    return showBehaviorReport(traceLimit);
  }

  if (command === '.file') {
    if (!rest) return log('WARN', 'Usage: .file <filename>');
    return runFile(rest);
  }

  // Convenient fallback: unprefixed text is sent as chat.
  sendChat(text);
}


function startFleetChildReporting() {
  if (!isFleetChild) return;
  const reportStatus = () => {
    const position = bot && bot.entity && bot.entity.position;
    const uptimeSeconds = Math.max(0, Math.floor((Date.now() - processStartedAt) / 1000));
    const uptime = [Math.floor(uptimeSeconds / 3600), Math.floor((uptimeSeconds % 3600) / 60), uptimeSeconds % 60]
      .map(value => String(value).padStart(2, '0')).join(':');
    const connected = Boolean(ready && bot && bot._client && bot._client.state === 'play');
    const retryInMs = reconnectScheduledAt === null ? null : Math.max(0, reconnectScheduledAt - Date.now());
    const state = shuttingDown ? 'stopping' : connected ? 'connected'
      : (autoReconnectBlocked || operatorDisconnected || scheduleOffline) ? 'offline'
        : reconnectScheduledAt !== null ? 'waiting' : 'starting';
    sendFleetIpc({
      type: 'fleet:status',
      status: {
        connected,
        state,
        username, server: host + ':' + port,
        players: bot && bot.players ? Object.values(bot.players).filter(player => player && player.username && player.username.toLowerCase() !== username.toLowerCase()).length : 0,
        health: bot && Number.isFinite(bot.health) ? bot.health : null,
        food: bot && Number.isFinite(bot.food) ? bot.food : null,
        dimension: bot && bot.game ? bot.game.dimension : null,
        position: position && [position.x, position.y, position.z].every(Number.isFinite)
          ? [position.x, position.y, position.z].map(value => value.toFixed(2)).join(', ') : null,
        ping: bot && bot.player && Number.isFinite(bot.player.ping) ? bot.player.ping : null,
        protocolState: bot && bot._client ? String(bot._client.state || 'unknown') : 'offline',
        lastDisconnectReason: lastConnectionEventReason,
        reconnectWorkers: reconnectWorkerPair.status(),
        reconnect: {
          mode: lastReconnectMode,
          lastDelayMs: lastReconnectDelayMs,
          nextAttemptAt: reconnectScheduledAt === null ? null : new Date(reconnectScheduledAt).toISOString(),
          remainingMs: retryInMs,
          lastReason: lastConnectionEventReason
        },
        uptime
      }
    });
  };
  process.on('message', message => {
    if (!message || message.type !== 'fleet:request') return;
    const requestId = message.requestId;
    const respond = (ok, result, error, callback) => sendFleetIpc({
      type: 'fleet:response', requestId, ok,
      ...(ok ? { result: result === undefined ? null : result } : { error: String(error && error.message || error || 'Request failed').slice(0, 240) })
    }, callback);
    if (message.action === 'stop') {
      const queued = respond(true, { stopping: true }, null, () => {
        setImmediate(() => { shutdown().catch(() => {}).finally(() => process.exit(0)); });
      });
      if (!queued) setImmediate(() => { shutdown().catch(() => {}).finally(() => process.exit(0)); });
      return;
    }
    Promise.resolve().then(async () => {
      if (message.action === 'command') {
        if (!ready) throw new Error('Bot is not connected');
        const command = message.payload && typeof message.payload.command === 'string'
          ? message.payload.command : '';
        if (!command || command.length > 1024 || /[\u0000-\u001f\u007f]/u.test(command)) {
          throw new Error('Invalid command');
        }
        await executeCommand(command);
        return { accepted: true };
      }
      const payload = message.payload && typeof message.payload === 'object' ? message.payload : {};
      if (message.action === 'tools:list') {
        return ALL_TOOLS.map(tool => ({
          function: tool.function,
          readOnly: READ_ONLY_TOOL_NAMES.includes(tool.function.name),
          enabled: toolControls.isEnabled(tool.function.name),
          access: toolControls.getAccess(tool.function.name)
        }));
      }
      if (message.action === 'tools:toggle') {
        if (typeof payload.name !== 'string' || typeof payload.enabled !== 'boolean') throw new Error('Invalid tool toggle request');
        if (!ALL_TOOLS.some(tool => tool.function && tool.function.name === payload.name)) throw new Error('Unknown tool');
        return toolControls.setEnabled(payload.name, payload.enabled);
      }
      if (message.action === 'tools:access') {
        if (typeof payload.name !== 'string' || !['owner_only', 'public'].includes(payload.access)) throw new Error('Invalid tool access request');
        if (!ALL_TOOLS.some(tool => tool.function && tool.function.name === payload.name)) throw new Error('Unknown tool');
        return toolControls.setAccess(payload.name, payload.access);
      }
      if (message.action === 'tools:toggle-all') {
        if (typeof payload.enabled !== 'boolean') throw new Error('Invalid tool toggle-all request');
        return toolControls.setAll(payload.enabled);
      }
      if (message.action === 'tools:execute') {
        if (!ready || !bot) throw new Error('Bot is not connected');
        const name = typeof payload.name === 'string' ? payload.name : '';
        const args = payload.arguments === undefined ? {} : payload.arguments;
        if (!/^[a-z][a-z0-9_]{1,63}$/u.test(name) || !args || typeof args !== 'object' || Array.isArray(args)) {
          throw new Error('A valid tool name and object arguments are required');
        }
        if (!ALL_TOOLS.some(tool => tool.function && tool.function.name === name)) throw new Error('Unknown tool');
        if (!toolControls.isEnabled(name)) return { status: 'tool_disabled' };
        const owner = ownerAuth.snapshot().owner;
        const ownerOnline = Boolean(owner && isAuthenticatedOwnerOnline(owner.username));
        if (!toolControls.isAllowed(name, { isOwner: ownerOnline })) return { status: 'not_authorized' };
        const readOnly = READ_ONLY_TOOL_NAMES.includes(name);
        let sender = username;
        let bound = false;
        if (!readOnly || toolControls.getAccess(name) === 'owner_only') {
          if (!ownerOnline) return { status: 'owner_auth_required' };
          sender = owner.username;
          bound = true;
        }
        return traced(() => chatGameTools.execute({
          name, arguments: args, sender, bound, message: 'Authenticated web dashboard tool invocation'
        }), { sessionId: connectionSessionId });
      }
      if (message.action === 'developer-tools:list') return getDeveloperToolCatalog();
      if (message.action === 'developer-tools:context') {
        const candidates = new Set();
        try {
          for (const player of Object.values(bot && bot.players || {})) {
            if (player && typeof player.username === 'string') candidates.add(player.username);
          }
        } catch (_) {}
        try {
          if (await socialMemoryReady) {
            const records = await socialMemory.list({ includeExpired: true });
            for (const record of records) if (record && typeof record.player === 'string') candidates.add(record.player);
          }
        } catch (_) {}
        let profilePlayers = [];
        try {
          profilePlayers = await listStoredProfilePlayers({
            root: process.cwd(), host, port, candidates: [...candidates], env: process.env
          });
        } catch (error) {
          diagnostic('web', 'warn', 'DEVELOPER_PROFILE_INDEX_FAILED', { code: error.code || 'PROFILE_INDEX_ERROR' });
        }
        const profileStatus = playerProfileStore.status();
        return {
          server: { host, port },
          profilePlayers,
          profileStorage: { enabled: profileStatus.enabled, keyConfiguration: profileStatus.keyConfiguration }
        };
      }
      if (message.action === 'developer-tools:execute') {
        if (shuttingDown) throw new Error('FILbot is shutting down');
        const name = typeof payload.name === 'string' ? payload.name : '';
        const args = payload.arguments === undefined ? {} : payload.arguments;
        if (!/^[a-z][a-z0-9-]{1,63}$/u.test(name) || !args || typeof args !== 'object' || Array.isArray(args)) {
          throw new Error('A valid developer tool name and object arguments are required');
        }
        const available = getDeveloperToolCatalog();
        if (!Array.isArray(available) || !available.some(item => item && item.id === name && item.enabled === true)) {
          throw new Error('Unknown or disabled developer tool');
        }
        return runDeveloperTool({
          name, arguments: args, root: process.cwd(), host, port, env: process.env,
          recoverPlayerProfile: input => offlineProfileRecovery.recover(input)
        });
      }
      if (message.action === 'ai-context:get') return chatContextSettings.get();
      if (message.action === 'ai-context:set') {
        if (typeof payload.key !== 'string' || typeof payload.enabled !== 'boolean') throw new Error('Invalid AI context setting');
        return chatContextSettings.set(payload.key, payload.enabled);
      }
      if (message.action === 'packet:status') return customPacketSender.status();
      if (message.action === 'packet:catalog') {
        const stage = message.payload && message.payload.stage || 'auto';
        return packetCatalogForStage(stage);
      }
      if (message.action === 'packet:send') return customPacketSender.sendOnce(message.payload || {});
      if (message.action === 'packet:start') return customPacketSender.start(message.payload || {});
      if (message.action === 'packet:stop') return customPacketSender.stop();
      throw new Error('Unsupported bot request');
    }).then(result => respond(true, result), error => respond(false, null, error));
  });
  reportStatus();
  fleetStatusTimer = setInterval(reportStatus, 1500);
  if (typeof fleetStatusTimer.unref === 'function') fleetStatusTimer.unref();
}
startFleetChildReporting();

function startGtuiBridge() {
  if (!ready || !bot || !bot.entity || shuttingDown || gtuiBridge) return;
  const bridge = new BotBridge(bot, {
    isReady: () => ready && !shuttingDown,
    canMove: isMovementReady,
    onLog: message => log('GTUI', message),
    onViewerConnected: () => {
      aiPauseState.pauseManually(agent);
      stopMovement();
      log('INFO', 'GTUI attached. WASD controls the live bot; X/Esc releases movement.');
    },
    onViewerDisconnected: () => {
      stopMovement();
      renderStatus();
    }
  });
  gtuiBridge = bridge;
  bridge.start()
    .then(() => log('INFO', 'Live world bridge ready. Open a second terminal and run ./GTUI.sh.'))
    .catch(error => {
      if (gtuiBridge === bridge) gtuiBridge = null;
      log('ERROR', 'Could not start GTUI live bridge: ' + error.message);
    });
}

function stopGtuiBridge(reason) {
  if (!gtuiBridge) return;
  const bridge = gtuiBridge;
  gtuiBridge = null;
  bridge.stop(reason || 'FILbot connection ended');
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (operatingSchedule) operatingSchedule.close();
  if (fleetStatusTimer) clearInterval(fleetStatusTimer);
  fleetStatusTimer = null;
  customPacketSender.close();
  if (webDashboard) await webDashboard.close().catch(() => {});
  if (botFleet) await botFleet.close().catch(() => {});
  botFleet = null;
  webDashboard = null;
  if (ambientMotion) ambientMotion.close();
  ambientMotion = null;
  if (offlineChatLogger) await offlineChatLogger.close().catch(() => {});
  if (chatGameTools) chatGameTools.close();
  if (agent) agent.shutdown();
  await experienceMemory.close().catch(error => {
    diagnostic('ai', 'warn', 'AGENT_EXPERIENCE_MEMORY_CLOSE_FAILED', { code: error && error.code || 'EXPERIENCE_MEMORY_ERROR' });
  });
  playerConversation.clear(); if (socialContext) socialContext.clear(); if (socialInitiative) socialInitiative.cancel(); identityResolver.clear(); privacyGuard.clear(); chatIdentityBinding.clear();
  if (semanticProfileExtractor) await semanticProfileExtractor.close();
  closeMovementLogger('dashboard_shutdown');
  if (reconnectController) reconnectController.cancel();
  ready = false;
  if (statusTimer) clearInterval(statusTimer);
  if (screen && screen.program) screen.program.removeListener('keypress', handleGlobalCtrlC);
  process.stdin.removeListener('data', handleRawStdinForCtrlC);
  if (panelRenderTimer) clearTimeout(panelRenderTimer);
  panelRenderTimer = null;
  pendingPanelUpdates.clear();
  if (networkDiagnosticsTimer) clearInterval(networkDiagnosticsTimer);
  networkDiagnosticsTimer = null;
  if (networkDiagnosticsClient && networkPacketListener) {
    networkDiagnosticsClient.removeListener('packet', networkPacketListener);
  }
  networkDiagnosticsClient = null;
  networkPacketListener = null;
  try { eventLoopDelay.disable(); } catch (_) {}
  if (forceAuthTimer) clearTimeout(forceAuthTimer);
  forceAuthTimer = null;
  clearPostLoginCommands();
  if (followTimer) clearInterval(followTimer);
  followTimer = null;
  if (movementTickEndCleanup) movementTickEndCleanup();
  movementTickEndCleanup = null;
  if (followLookSmoothingCleanup) followLookSmoothingCleanup();
  followLookSmoothingCleanup = null;
  followUsername = null;
  followIntent.clear();
  followAirborneSince = 0;
  const canSendMovementPackets = Boolean(bot && bot._client && bot._client.state === 'play');
  if (canSendMovementPackets) {
    stopGroundFollowPath();
    stopFollowFlight();
  }
  stopGtuiBridge('FILbot dashboard is shutting down');

  // Release every control before closing the socket, but never emit Play-only
  // entity_action / abilities packets during a configuration transition.
  if (canSendMovementPackets) {
    for (const control of ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']) {
      try { bot.setControlState(control, false); } catch (_) {}
    }
  }
  movement = null;
  if (behaviorMonitor) behaviorMonitor.destroy();
  if (sessionLogger) sessionLogger.close('dashboard_shutdown');

  try { if (bot && bot.quit) bot.quit('Dashboard closed'); } catch (_) {}

  // The store belongs to the process, not the Minecraft connection. Stop
  // accepting requests and keep its lock until accepted work has settled.
  let exitCode = 0;
  let aiRequestsDrained = false;
  // Startup may still be acquiring/initializing the ledger lock. Wait only
  // for the configured shutdown deadline; never race close() against init.
  let aiInitializationSettled = false;
  let aiInitializationTimer;
  try {
    await Promise.race([
      aiManagementInitialization.then(() => { aiInitializationSettled = true; }),
      new Promise((_, reject) => {
        aiInitializationTimer = setTimeout(() => {
          const error = new Error('AI accounting initialization did not settle before shutdown deadline');
          error.code = 'AI_SHUTDOWN_TIMEOUT';
          reject(error);
        }, agentConfig.memoryShutdownTimeoutMs);
      })
    ]);
  } catch (error) {
    exitCode = 1;
    try { process.stderr.write('AI accounting initialization did not settle during shutdown (' + (error.code || 'AI_ERROR') + '); usage-ledger lock will be left for manual inspection.\\n'); } catch (_) {}
  } finally { clearTimeout(aiInitializationTimer); }
  try {
    if (!aiInitializationSettled) throw Object.assign(new Error('AI accounting initialization is indeterminate'), { code: 'AI_SHUTDOWN_TIMEOUT' });
    await aiRequestManager.close({ timeoutMs: agentConfig.memoryShutdownTimeoutMs });
    const accountingStatus = aiTokenManager.status();
    if (accountingStatus.state !== 'ready' || accountingStatus.pendingReservations !== 0) {
      const error = new Error('AI usage settlements remain pending or accounting is degraded');
      error.code = 'AI_USAGE_UNSETTLED';
      throw error;
    }
    aiRequestsDrained = true;
  } catch (error) {
    exitCode = 1;
    try { process.stderr.write('AI request shutdown incomplete (' + (error.code || 'AI_ERROR') + '); usage reservations may remain pending. The usage-ledger lock will be left for manual inspection.\n'); } catch (_) {}
  }
  if (aiRequestsDrained) {
    try { await aiTokenManager.closeLedger({ timeoutMs: agentConfig.memoryShutdownTimeoutMs }); }
    catch (error) {
      exitCode = 1;
      try { process.stderr.write('AI usage-ledger shutdown incomplete (' + (error.code || 'AI_LEDGER_ERROR') + '); inspect its database and lock before restart.\n'); } catch (_) {}
    }
  }
  try { await playerProfileReady; await playerProfileStore.close(); }
  catch (error) {
    exitCode = 1;
    try { console.error('Encrypted player-profile shutdown incomplete (' + (error.code || 'PROFILE_ERROR') + ').'); } catch (_) {}
  }
  if (socialMemory) {
    try { await socialMemory.close({ timeoutMs: agentConfig.memoryShutdownTimeoutMs }); }
    catch (error) {
      exitCode = 1;
      const status = socialMemory.status();
      try { console.error('Memory shutdown incomplete (' + (error.code || 'MEMORY_ERROR') + '): durability=' + status.durability + ', databaseRevision=' + status.databaseRevision + ', mirror=' + status.mirrorState + ', pending=' + status.pending + '. Inspect the store before restarting.'); } catch (_) {}
    }
  }
  performanceMonitor.stop();
  if (structuredLog) {
    diagnostic('system', 'info', 'APPLICATION_SHUTDOWN', { success: exitCode === 0 });
    try { await structuredLog.close({ timeoutMs: 5000 }); }
    catch (_) { exitCode = 1; try { process.stderr.write('Structured logging shutdown incomplete.\n'); } catch (_) {} }
  }
  if (terminalUiEnabled) { try { screen.destroy(); } catch (_) {} }
  process.exitCode = exitCode;
  // Give terminal/log streams the same grace period as before. Never force
  // exit before storage has closed or its deadline has reported failure.
  setTimeout(() => process.exit(exitCode), 700);
}

input.on('submit', value => {
  const submitted = String(value || '').trim();
  if (submitted) commandLineEditor.record(submitted);
  commandLineEditor.clear();
  input.focus();
  completionState = null;
  if (submitted) traced(() => executeCommand(submitted).catch(error => { diagnostic('errors', 'error', 'DASHBOARD_COMMAND_FAILED', { error }); log('ERROR', error.stack || error.message); }), { sessionId: connectionSessionId });
  screen.render();
});

function handleGlobalCtrlC(ch, key) {
  if (isCtrlCKey(ch, key)) shutdown();
}
function handleRawStdinForCtrlC(chunk) {
  const hasCtrlC = Buffer.isBuffer(chunk)
    ? chunk.includes(0x03)
    : String(chunk || '').includes('\u0003');
  if (hasCtrlC) shutdown();
}
if (terminalUiEnabled) {
  screen.key(['C-c'], () => shutdown());
  screen.program.on('keypress', handleGlobalCtrlC);
  input.on('keypress', (ch, key) => {
    if (isCtrlCKey(ch, key)) shutdown();
  });
  process.stdin.on('data', handleRawStdinForCtrlC);
  // Escape stops movement in the interactive terminal.
  screen.key(['escape'], () => {
    aiPauseState.pauseManually(agent);
    stopMovement();
    log('INFO', 'Escape: movement stopped.');
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
function attachNetworkDiagnostics() {
  const client = bot && bot._client;
  if (!client || networkPacketListener) return;

  networkDiagnosticsClient = client;
  networkPacketListener = (_packet, metadata) => {
    const now = Date.now();
    lastInboundPacketAt = now;
    if (metadata && metadata.name === 'keep_alive') lastKeepAlivePacketAt = now;
  };
  client.on('packet', networkPacketListener);

  eventLoopDelay.enable();
  if (!networkDiagnosticsTimer) {
    networkDiagnosticsTimer = setInterval(() => {
      const now = Date.now();
      const p99 = eventLoopDelay.percentile(99) / 1e6;
      const maximum = eventLoopDelay.max / 1e6;
      if ((p99 > 500 || maximum > 1200) && now - lastEventLoopWarningAt > 30000) {
        lastEventLoopWarningAt = now;
        log('WARN', `Local event-loop pressure: p99 ${p99.toFixed(0)}ms, max ${maximum.toFixed(0)}ms. The dashboard render has been throttled to reduce this load.`);
      }
      eventLoopDelay.reset();
    }, 10000);
    if (networkDiagnosticsTimer.unref) networkDiagnosticsTimer.unref();
  }
}

function closeChatSendQueue(reason = 'connection_cleanup') {
  if (!chatSendQueue) return 0;
  const queue = chatSendQueue;
  chatSendQueue = null;
  const dropped = queue.close(reason);
  if (dropped > 0) {
    diagnostic('chat', 'warn', 'CHAT_OUTBOX_DISCARDED', { queueDepth: dropped }, { sessionId: connectionSessionId });
    log('WARN', `Discarded ${dropped} queued chat message(s) during ${reason}.`);
  }
  return dropped;
}

function closeMovementLogger(reason = 'connection_cleanup') {
  if (!movementLogger) return;
  try { movementLogger.stop(reason); movementLogger.destroy(); } catch (error) {
    log('WARN', 'Could not close the movement log cleanly: ' + error.message);
  }
  movementLogger = null;
}

function networkTimeoutDiagnostics() {
  const now = Date.now();
  const age = value => value ? `${((now - value) / 1000).toFixed(1)}s ago` : 'not observed yet';
  const p99 = eventLoopDelay.percentile(99) / 1e6;
  const maximum = eventLoopDelay.max / 1e6;
  return `Keepalive diagnosis: last inbound packet ${age(lastInboundPacketAt)}; last keep_alive ${age(lastKeepAlivePacketAt)}; event-loop p99 ${p99.toFixed(0)}ms / max ${maximum.toFixed(0)}ms. High delay points to local CPU/render blocking; low delay with stale packets points to the server or network path.`;
}


function releaseReconnectWorker(reason = 'connection ended') {
  const endedWorkerId = connectionWorkerId;
  if (!endedWorkerId) return false;
  const released = reconnectWorkerPair.markDisconnected(endedWorkerId, reason);
  connectionWorkerId = null;
  if (!released) return false;
  const workerState = reconnectWorkerPair.status();
  log('RECONNECT', `Worker ${endedWorkerId.slice(-1)} released the session; ${workerState.enabled ? 'Worker ' + workerState.nextWorker.slice(-1) + ' is next.' : 'single-worker mode remains active.'}`);
  diagnostic('connection', 'info', 'RECONNECT_WORKER_ROTATED', {
    previousWorker: endedWorkerId, nextWorker: workerState.nextWorker
  }, { sessionId: connectionSessionId });
  return true;
}

function cleanupConnectionForReconnect(reason = 'manual_reconnect') {
  // A forced reconnect can reach cleanup after the controller's close timeout
  // without a Mineflayer "end" event. Release the worker here as a fallback.
  releaseReconnectWorker(reason);
  closeChatSendQueue(reason);
  if (chatTransportMonitor) chatTransportMonitor.close();
  chatTransportMonitor = null;
  playerConversation.clear(); if (socialContext) socialContext.clear(); if (socialInitiative) socialInitiative.cancel(); identityResolver.clear(); privacyGuard.clear(); chatIdentityBinding.clear();
  if (serverObserver) serverObserver.clear();
  if (agent) agent.suspend();
  ready = false;
  if (followUsername) followIntent.remember(followUsername);
  closeMovementLogger(reason);

  if (statusTimer) clearInterval(statusTimer);
  statusTimer = null;
  if (networkDiagnosticsTimer) clearInterval(networkDiagnosticsTimer);
  networkDiagnosticsTimer = null;
  if (networkDiagnosticsClient && networkPacketListener) {
    try { networkDiagnosticsClient.removeListener('packet', networkPacketListener); } catch (_) {}
  }
  networkDiagnosticsClient = null;
  networkPacketListener = null;
  try { eventLoopDelay.disable(); } catch (_) {}

  if (forceAuthTimer) clearTimeout(forceAuthTimer);
  forceAuthTimer = null;
  if (followTimer) clearInterval(followTimer);
  followTimer = null;
  if (movementTickEndCleanup) movementTickEndCleanup();
  movementTickEndCleanup = null;
  if (followLookSmoothingCleanup) followLookSmoothingCleanup();
  followLookSmoothingCleanup = null;

  stopGtuiBridge('Minecraft connection is being restarted');
  cleanupMovementIntegrations();
  if (behaviorMonitor) {
    try { behaviorMonitor.destroy(); } catch (_) {}
  }
  behaviorMonitor = null;
  if (sessionLogger) {
    try { sessionLogger.close(reason); } catch (error) {
      log('WARN', 'Could not close the previous session log cleanly: ' + error.message);
    }
  }
  sessionLogger = null;

  followUsername = null;
  followMovements = null;
  followLastGoalPosition = null;
  followLastGoalAt = 0;
  followLastSprintState = null;
  followLastPathStatus = null;
  followLastStallRepathAt = 0;
  followProgressSample = null;
  followProximityController.reset();
  followCorrectionTracker.reset();
  followLastNoPathLogAt = 0;
  followFlightMode = false;
  followTargetLifecycle.reset();
  followTrailTracker.reset();
  followTrailProgress.reset();
  followTrailLastGoal = null;
  followTrailLastGoalAt = 0;
  followTrailGoalActive = false;
  followFlightSprintAllowed = false;
  followFlightHeadingGated = null;
  followFlightWarningShown = false;
  followAirborneSince = 0;
  followLookAtAt = 0;
  movement = null;

  lastInboundPacketAt = 0;
  lastKeepAlivePacketAt = 0;
  lastEventLoopWarningAt = 0;
  forceAuthTriggered = false;
  authSession = authEngine.createSession();
  bot = null;
}

function trackMineflayerLoginIdentity(client) {
  loginIdentitySubmitted = false;
  if (!client || typeof client.write !== 'function') return false;
  const originalWrite = client.write;
  try {
    client.write = function filbotTrackedProtocolWrite(name, ...args) {
      const result = originalWrite.call(this, name, ...args);
      if (name === 'login_start') loginIdentitySubmitted = true;
      return result;
    };
    return client.write !== originalWrite;
  } catch (_) {
    // Fail closed: Packet Lab will refuse login-state probes if identity
    // submission cannot be observed. Play-state testing remains available.
    return false;
  }
}

function connect() {
  loginIdentitySubmitted = false;
  if (shuttingDown) return;
  if (scheduleOffline && !manualRestartOverrideSchedule) {
    log('SCHEDULE', `Connection start deferred by daily schedule (${agentConfig.scheduleOnlineTime}–${agentConfig.scheduleOfflineTime}; timezone: ${agentConfig.scheduleTimeZone}). Use .restart to force one connection attempt, or set FILBOT_SCHEDULE_ENABLED=false to connect at all times.`);
    return;
  }
  if (operatorDisconnected) {
    log('CONNECTION', 'Connection start skipped because the operator requested a manual disconnect.');
    return;
  }
  if (bot && bot._client && bot._client.ended === false) return;
  if (reconnectWorkerPair.status().enabled) {
    const workerWaitMs = reconnectWorkerPair.getAvailableDelayMs();
    if (workerWaitMs > 0) {
      reconnectScheduledAt = Date.now() + workerWaitMs;
      lastReconnectMode = 'paired_worker_cooldown';
      lastReconnectDelayMs = workerWaitMs;
      log('RECONNECT', 'Both Proxy Pool workers are cooling down. The next available worker will be tried in ' + workerWaitMs + ' ms.');
      if (reconnectController && reconnectController.request({ delayMs: workerWaitMs })) return;
      reconnectScheduledAt = null;
      log('WARN', 'Could not schedule the next Proxy Pool worker after its cooldown.');
      return;
    }
  }
  worldModel.clearSession();
  connectionSessionId = structuredLog ? structuredLog.newId() : null;
  diagnostic('connection', 'info', 'CONNECTION_ATTEMPT', {}, { sessionId: connectionSessionId });
  sessionLogger = new SessionLogger({
    logger: structuredLog, sessionId: connectionSessionId,
    target: host + ':' + port,
    username,
    version
  });
  if (sessionLogger.filePath) log('INFO', 'Detailed diagnostics are being written to ' + path.relative(process.cwd(), sessionLogger.filePath));
  else log('WARN', 'Structured diagnostics are unavailable; logging status reports rejected records.');
  loadAuthStore();
  const workerPairEnabled = reconnectWorkerPair.status().enabled;
  const proxyConfigured = workerPairEnabled || Boolean(String(process.env.FILBOT_PROXY_URL || '').trim());
  log('INFO', proxyConfigured
    ? (workerPairEnabled
      ? `Two reconnect workers are configured with independent proxies; only the selected worker owns the Minecraft session.`
      : `Connecting to ${host}:${port} through the configured proxy.`)
    : `Connecting directly to ${host}:${port}`);
  log('INFO', `Automatic authentication: ${autoAuth ? `enabled (${Math.min(10, Math.max(1, autoAuthAttempts))} registration password argument(s))` : 'disabled'}`);
  if (String(host).toLowerCase() === 'mc.gameup.ir' && !autoAuth) {
    log('WARN', 'GameUP requires /register for a new account or /login for an existing account. Automatic authentication is disabled; the server may expire the unauthenticated session and then impose a login cooldown. Start with --auto-auth and ensure the saved account password is available.');
  }
  log('INFO', 'Creative follow flight sends the vanilla toggle only with server-granted mayFly; server ability updates and position corrections remain authoritative. Target-flight inference is heuristic, not vanilla equivalence.');
  log('INFO', workerPairEnabled
    ? 'Reconnect workers alternate on each ordinary disconnect. The normal worker retry window stays at 0.50–2.50s (<5s); explicit server cooldowns are always honored.'
    : 'Follow intent is retained across manual reconnects. Unexpected disconnects use randomized centisecond windows: 0.50–2.50s first, 2.50–3.50s second, 7–10s third, then both bounds advance by 1s per retry. Server-provided cooldowns remain authoritative.');
  if (forceAuthMode) log('WARN', `Forced authentication mode: ${forceAuthMode.toUpperCase()} after 5 seconds from spawn.`);
  log('INFO', 'If the network edge blocks this source IP, a client-side UI change cannot alter it.');
  let workerAttempt = null;
  try {
    workerAttempt = reconnectWorkerPair.beginAttempt();
    connectionWorkerId = workerAttempt.workerId;
    if (workerAttempt.paired) {
      log('RECONNECT', `Worker ${workerAttempt.workerNumber} now owns the next Minecraft connection attempt.`);
      diagnostic('connection', 'info', 'RECONNECT_WORKER_SELECTED', {
        workerId: workerAttempt.workerId, attempt: workerAttempt.attempt
      }, { sessionId: connectionSessionId });
    }
    kickAnalyzer.clear();
    try { eventLoopDelay.reset(); } catch (_) {}
    bot = mineflayer.createBot(buildMineflayerOptions({
      host,
      port,
      username,
      version,
      proxyUrl: workerAttempt.proxyUrl || ''
    }));
    trackMineflayerLoginIdentity(bot && bot._client);
    sonarCompatibility = attachSonarCompatibility(bot, {
      version,
      onEvent(event) {
        diagnostic('antibot', event.type === 'human_captcha_required' ? 'warn' : 'info',
          'SONAR_' + String(event.type || 'event').toUpperCase(), event, { sessionId: connectionSessionId });
        if (sessionLogger) {
          sessionLogger.write({ kind: 'antibot', name: event.type || 'event', state: bot && bot._client && bot._client.state || 'unknown', detail: event });
        }
        if (event.type === 'verification_started') {
          log('INFO', 'Public Sonar limbo verification detected; normal bot movement and chat automation are suspended.');
        } else if (event.type === 'human_captcha_required') {
          log('WARN', 'Sonar map CAPTCHA detected. FILbot will not solve or bypass human verification.');
        } else if (event.type === 'protocol_checks_passed') {
          log('INFO', 'Public Sonar protocol checks completed; waiting for its success disconnect before one reconnect.');
        }
      },
      onVerificationState(state) {
        if (!state.active) return;
        ready = false;
        if (followTimer) clearInterval(followTimer);
        followTimer = null;
        if (forceAuthTimer) clearTimeout(forceAuthTimer);
        forceAuthTimer = null;
        if (bot && bot.pathfinder && typeof bot.pathfinder.stop === 'function') bot.pathfinder.stop();
        if (bot && typeof bot.clearControlStates === 'function') {
          try { bot.clearControlStates(); } catch (_) {}
        }
        log('INFO', 'Sonar verification state: ' + state.phase + '. Follow/AI controls are paused.');
      }
    });
    // Mineflayer 4.39.0 does not expose bot.abilities. Read the protocol
    // ability packet directly so Creative flight follows server-granted state.
    const abilityTracking = installServerAbilities(bot);
    serverAbilitiesCleanup = abilityTracking.cleanup || null;
    followFlightController = createFlightRequestController(bot, {
      onUpdate: update => {
        if (movementLogger && movementLogger.active) {
          movementLogger.record('flight_request_state', update);
        }
        if (sessionLogger) {
          sessionLogger.write({
            kind: 'movement',
            name: 'flight_request_state',
            state: bot && bot._client && bot._client.state || 'unknown',
            detail: update
          });
        }
      }
    });
    movementLifecycle = createMovementLifecycle(bot, suspendMovementForLifecycle, resumeMovementAfterLifecycle);
    bot.loadPlugin(pathfinderPlugin);
    bot.on('physicsTick', rememberFollowPhysicsPosition);
    bot.on('forcedMove', handleFollowServerCorrection);
    bot.on('path_update', result => {
      if (!followUsername || !result) return;
      followLastPathStatus = result.status || 'unknown';
      diagnostic('pathfinding', 'info', 'PATH_UPDATED', { status: result.status, pathLength: Array.isArray(result.path) ? result.path.length : 0, visitedNodes: result.visitedNodes, generatedNodes: result.generatedNodes }, { traceId: movementTraceId, sessionId: connectionSessionId });
      if (movementLogger && movementLogger.active) {
        movementLogger.record('path_update', {
          followTarget: followUsername,
          status: result.status || 'unknown',
          pathLength: Array.isArray(result.path) ? result.path.length : null,
          visitedNodes: Number.isFinite(result.visitedNodes) ? result.visitedNodes : null,
          generatedNodes: Number.isFinite(result.generatedNodes) ? result.generatedNodes : null,
          time: Number.isFinite(result.time) ? result.time : null
        });
      }
      if (sessionLogger) {
        const goal = bot.pathfinder && bot.pathfinder.goal;
        sessionLogger.write({
          kind: 'pathfinder',
          name: 'path_update',
          state: bot._client && bot._client.state || 'unknown',
          detail: {
            followTarget: followUsername,
            status: result.status || 'unknown',
            pathLength: Array.isArray(result.path) ? result.path.length : null,
            visitedNodes: Number.isFinite(result.visitedNodes) ? result.visitedNodes : null,
            generatedNodes: Number.isFinite(result.generatedNodes) ? result.generatedNodes : null,
            time: Number.isFinite(result.time) ? result.time : null,
            goal: goal && Number.isFinite(goal.x) && Number.isFinite(goal.y) && Number.isFinite(goal.z)
              ? { x: goal.x, y: goal.y, z: goal.z, rangeSq: Number.isFinite(goal.rangeSq) ? goal.rangeSq : null }
              : null
          }
        });
      }
      if (result.status === 'noPath' && Date.now() - followLastNoPathLogAt >= 8000) {
        followLastNoPathLogAt = Date.now();
        log('WARN', `No safe route to ${followUsername} was found in the loaded world. The route will be retried as the target moves.`);
      }
    });
    bot.on('goal_reached', () => {
      diagnostic('movement', 'info', 'GOAL_REACHED', {}, { traceId: movementTraceId, sessionId: connectionSessionId });
      if (followUsername) followLastPathStatus = 'reached';
      if (movementLogger && movementLogger.active && followUsername) {
        movementLogger.record('goal_reached', { followTarget: followUsername });
      }
      if (sessionLogger && followUsername) {
        sessionLogger.write({
          kind: 'pathfinder',
          name: 'goal_reached',
          state: bot._client && bot._client.state || 'unknown',
          detail: { followTarget: followUsername }
        });
      }
    });
  } catch (error) {
    if (workerAttempt) {
      reconnectWorkerPair.markAttemptFailed(workerAttempt.workerId, error);
      connectionWorkerId = null;
      try {
        if (bot && bot._client && bot._client.ended !== true) bot._client.end('connection setup failed');
      } catch (_) {}
      bot = null;
    }
    log('FATAL', error.stack || error.message);
    if (!shuttingDown && !scheduleOffline && !operatorDisconnected && !autoReconnectBlocked && reconnectController) {
      const attempt = ++kickReconnectAttempts;
      const workerPairEnabled = reconnectWorkerPair.status().enabled;
      const retryWindowAttempt = workerPairEnabled ? 1 : attempt;
      const retryDelay = getRandomizedLinearReconnectDelayMs(retryWindowAttempt);
      lastConnectionEventReason = String(error && error.message || error || 'connection setup failed').slice(0, 400);
      lastReconnectMode = workerPairEnabled ? 'paired_worker_fast_retry' : 'randomized_linear_backoff';
      lastReconnectDelayMs = retryDelay;
      reconnectScheduledAt = Date.now() + retryDelay;
      diagnostic('connection', 'warn', 'CONNECTION_SETUP_RETRY_SCHEDULED', {
        attempt, retryMode: lastReconnectMode, delayMs: retryDelay,
        minimumDelayMs: retryWindowAttempt === 1 ? 500 : Math.min(2147483640, retryWindowAttempt * 1000 + 500),
        maximumDelayMs: retryWindowAttempt === 1 ? 2500 : Math.min(2147483640, retryWindowAttempt * 1000 + 1500)
      }, { sessionId: connectionSessionId });
      log('RECONNECT', 'Connection setup failed before Mineflayer could emit a disconnect event. Retry #' +
        attempt + ' will start in ' + retryDelay + ' ms (' +
        (workerPairEnabled ? 'alternating worker fast-retry window' : 'randomized centisecond cooldown window') + ').');
      if (!reconnectController.request({ delayMs: retryDelay })) {
        reconnectScheduledAt = null;
        log('WARN', 'Automatic retry after connection setup failure could not be scheduled.');
      }
    }
    return;
  }

  const connectionBot = bot;
  chatProtocolWriteCount = 0;
  chatSendQueue = createChatSendQueue({
    intervalMs: agentConfig.chatSendIntervalMs, playerCooldownMs: agentConfig.chatCooldownMs, maxQueued: 128,
    send(message, metadata) {
      if (connectionBot !== bot || !ready || shuttingDown) {
        throw Object.assign(new Error('Minecraft connection is no longer available'), { code: 'CHAT_SESSION_UNAVAILABLE' });
      }
      const cancelEcho = chatTransportMonitor ? chatTransportMonitor.expectEcho(message, metadata && metadata.onConfirmed) : () => {};
      const writesBefore = chatProtocolWriteCount;
      try {
        // Keep normal Mineflayer chat handling, including its protocol-specific
        // signing/session logic. Never synthesize a packet here.
        connectionBot.chat(message);
        if (chatProtocolWriteCount === writesBefore) {
          throw Object.assign(new Error('Mineflayer bot.chat() returned without writing a chat packet.'), {
            code: 'CHAT_PROTOCOL_WRITE_MISSING'
          });
        }
        kickAnalyzer.record(message.startsWith('/') ? 'outgoing_command' : 'outgoing_chat');
      } catch (error) { cancelEcho(); throw error; }
      diagnostic('chat', 'info', 'CHAT_SEND_SUBMITTED', {
        category: message.startsWith('/') ? 'operator' : 'public', messageLength: message.length,
        protocolPacketWritten: true
      }, { sessionId: connectionSessionId });
      log('OUT', `Submitted through Mineflayer bot.chat() and wrote a chat protocol packet: ${redactSensitiveChat(message)}`);
    },
    onEvent(event, details) {
      if (event === 'rejected' || event === 'dropped') kickAnalyzer.record('outbox_failure');
      if (event === 'queued') diagnostic('chat', 'debug', 'CHAT_OUTBOX_ITEM_ADDED', {
        queueDepth: details.queueDepth, messageLength: details.messageLength
      }, { sessionId: connectionSessionId });
      else if (event === 'rejected') diagnostic('chat', 'warn', 'CHAT_OUTBOX_ITEM_REJECTED', {
        queueDepth: details.queueDepth, messageLength: details.messageLength
      }, { sessionId: connectionSessionId });
      else if (event === 'dropped') diagnostic('chat', 'warn', 'CHAT_OUTBOX_ITEM_DROPPED', {
        queueDepth: details.queueDepth, messageLength: details.messageLength, reason: details.reason
      }, { sessionId: connectionSessionId });
    },
    onFailure(item, error) {
      kickAnalyzer.record('outbox_failure');
      const metadata = item && item.metadata || {};
      diagnostic('chat', 'error', 'CHAT_SEND_FAILED', { error, messageLength: item && item.message.length || 0 }, { sessionId: connectionSessionId });
      const code = error && typeof error.code === 'string' && /^[A-Z0-9_]{2,64}$/u.test(error.code)
        ? error.code : 'CHAT_SEND_FAILED';
      log('ERROR', 'Mineflayer bot.chat() failed (' + code + ').');
      if (typeof metadata.onFailure === 'function') {
        try { metadata.onFailure(error); } catch (_) {}
      }
    },
    onDrop(item, reason) {
      const metadata = item && item.metadata || {};
      if (typeof metadata.onFailure === 'function') {
        const error = Object.assign(new Error('Queued chat message discarded during ' + reason), { code: 'CHAT_QUEUE_DROPPED' });
        try { metadata.onFailure(error); } catch (_) {}
      }
      if (typeof metadata.onDrop === 'function') {
        try { metadata.onDrop(reason); } catch (_) {}
      }
    }
  });
  log('INFO', `Outgoing chat queue enabled: one Mineflayer bot.chat() call every ${agentConfig.chatSendIntervalMs} ms; per-player reply cooldown ${agentConfig.chatCooldownMs} ms.`);
  attachNetworkDiagnostics();
  behaviorMonitor = vanillaClient.attach(bot, {
    maxEvents: 256,
    sampleIntervalMs: 250,
    onPacket(packet) {
      chatProtocolWriteCount++;
      diagnostic('chat', 'info', 'CHAT_PROTOCOL_WRITE_SUBMITTED', {
        packet: packet.name, state: packet.state, messageLength: packet.messageLength
      }, { sessionId: connectionSessionId });
      log('OUT', `Mineflayer wrote outgoing chat packet: ${packet.name}.`);
    },
    onEvent(event) {
      if (event && (event.kind === 'movement' || event.kind === 'physics')) kickAnalyzer.record('movement_activity');
      if (!sessionLogger) return;
      const includeFollowState =
        event.kind === 'physics' ||
        (event.kind === 'movement' && event.name === 'forced_move');
      const follow = includeFollowState ? getFollowDiagnosticsSnapshot() : null;
      sessionLogger.write({
        kind: 'runtime',
        ...event,
        ...(follow ? { follow } : {})
      });
    },
    onPhysicsReady(snapshot) {
      log('INFO', 'Mineflayer internal plugins initialized: physics engine ' +
        (snapshot.physics.engineAvailable ? 'available' : 'not exposed') + ', enabled=' +
        (snapshot.physics.enabled === null ? 'unknown' : snapshot.physics.enabled) + '.');
      renderStatus();
    }
  });
  const runtimeSnapshot = behaviorMonitor.getSnapshot();
  movementLogger = logConfig.movementEnabled ? new MovementLogger({ bot, logger: structuredLog, getContext: getFollowDiagnosticsSnapshot,
    sampleMs: logConfig.movementSampleMs, packetLevel: logConfig.movementPacketLevel,
    getBinding: () => ({ sessionId: connectionSessionId, traceId: movementTraceId }) }) : null;
  log('INFO', 'Vanilla behavior monitor attached; Mineflayer protocol plugins are ' +
    runtimeSnapshot.physics.initialization + '.');

  // Install after the runtime monitor so injected tick_end writes are visible
  // in the outbound packet trace as well as being sent to the server.
  const tickEndCompatibility = installMovementTickEnd(bot, (supported, error) => {
    if (supported) {
      log('INFO', 'Enabled client tick-end packets: the negotiated protocol supports sendsClientTickEndPacket.');
    } else if (error) {
      log('WARN', 'Disabled tick-end compatibility after a packet-write failure: ' + error.message);
    } else {
      log('INFO', 'Client tick-end packet is not part of this negotiated protocol; no tick_end packet will be sent.');
    }
  });
  movementTickEndCleanup = tickEndCompatibility.cleanup || null;

  bot.on('login', () => {
    if (connectionWorkerId) reconnectWorkerPair.markConnected(connectionWorkerId);
    // A successful login resets the sequence of failed connection attempts.
    kickReconnectAttempts = 0;
    kickReconnectDelayOverrideMs = null;
    kickReconnectPolicy = null;
    kickReconnectEligible = false;
    reconnectScheduledAt = null;
    autoReconnectBlocked = false;
    manualRestartOverrideSchedule = false;
    if (chatTransportMonitor) chatTransportMonitor.close();
    chatTransportMonitor = createChatTransportMonitor(connectionBot, {
      botName: connectionBot.username,
      onEvent: (level, event, context) => diagnostic('chat', level, event, context, { sessionId: connectionSessionId }),
      onIncoming: packet => {
        if (connectionBot !== bot || shuttingDown || !packet || typeof packet.message !== 'string') return;
        const identity = identityResolver.resolveUuid(packet.senderUuid, connectionBot.players);
        if (!identity || identity.username.toLowerCase() === String(connectionBot.username || '').toLowerCase()) return;
        // The normalized Mineflayer message event below is the canonical
        // ingestion path. Do not count this protocol echo as a second message.
      },
      log
    });
    diagnostic('connection', 'info', 'CONNECTION_ACCEPTED', {}, { sessionId: connectionSessionId });
    attachNetworkDiagnostics();
    ready = true;
    log('CONNECTED', `Minecraft login accepted by ${host}:${port}`);
    renderStatus();
  });

  bot.on('spawn', () => {
    // A successful Minecraft login ends the current retry streak.
    kickReconnectAttempts = 0;
    kickReconnectDelayOverrideMs = null;
    kickReconnectPolicy = null;
    kickReconnectEligible = false;
    reconnectScheduledAt = null;
    autoReconnectBlocked = false;
    manualRestartOverrideSchedule = false;
    if (ambientMotion) ambientMotion.close();
    ambientMotion = null;
    worldModel.recordEvent('respawn');
    diagnostic('connection', 'info', 'PLAYER_SPAWNED', {}, { sessionId: connectionSessionId });
    const sonarVerifying = Boolean(sonarCompatibility && sonarCompatibility.isActive());
    ready = !sonarVerifying;
    if (!sonarVerifying) initializePathfinding();
    if (!sonarVerifying) {
      ambientMotion = createAmbientMotion(bot, {
        ...ambientMotionOptions,
        enabled: ambientMotionRequested && !playerAnalyzerFocus.isEnabled(),
        isBusy: () => Boolean(!ready || shuttingDown || followUsername || movement ||
          (gtuiBridge && gtuiBridge.controlTimers && gtuiBridge.controlTimers.size > 0) ||
          (bot && bot.pathfinder && typeof bot.pathfinder.isMoving === 'function' && bot.pathfinder.isMoving())),
        isInterrupted: () => Boolean(!ready || shuttingDown || followUsername || movement ||
          (gtuiBridge && gtuiBridge.controlTimers && gtuiBridge.controlTimers.size > 0) ||
          (bot && bot.pathfinder && typeof bot.pathfinder.isMoving === 'function' && bot.pathfinder.isMoving())),
        shouldYieldControls: () => Boolean(followUsername || movement ||
          (gtuiBridge && gtuiBridge.controlTimers && gtuiBridge.controlTimers.size > 0) ||
          (bot && bot.pathfinder && typeof bot.pathfinder.isMoving === 'function' && bot.pathfinder.isMoving())),
        onState: event => diagnostic('movement', 'info', 'AMBIENT_MOTION_STATE', event, { sessionId: connectionSessionId })
      });
      log('INFO', 'Optional vanilla ambient roaming ready (' + (ambientMotionRequested ? 'enabled' : 'disabled') + '): visible head turns plus short vanilla walking bursts, limited to a ' + ambientMotionOptions.maxRadiusBlocks + '-block radius around the enable point; random intervals ' + (ambientMotionOptions.minIntervalMs / 1000) + '–' + (ambientMotionOptions.maxIntervalMs / 1000) + ' seconds.');
    }
    authEngine.applyLifecycleEvent(getAuthRecord(), authSession, { type: 'spawn', dimension: bot && bot.game ? bot.game.dimension : null }, authProfile);
    observePlayerPopulation(true);
    persistAuthState();
    if (!sonarVerifying) {
      scheduleForcedAuth();
      // Without automatic authentication enabled, spawn is the first available
      // indication that the session has entered the world and can accept commands.
      if (!autoAuth) schedulePostLoginCommands();
    }
    log('INFO', 'Spawn observed. Spawn alone does not establish account registration or authentication.');
    const restoreFollowTarget = sonarVerifying || playerAnalyzerFocus.isEnabled() ? null : followIntent.getTarget();
    if (restoreFollowTarget) {
      setImmediate(() => {
        if (!ready || !bot || shuttingDown || followUsername ||
            followIntent.getTarget() !== restoreFollowTarget) return;
        log('INFO', `Restoring saved follow target ${restoreFollowTarget} after reconnect.`);
        followPlayer(restoreFollowTarget);
      });
    }
    if (!sonarVerifying) {
      startGtuiBridge();
      if (sonarReconnectResetTimer) clearTimeout(sonarReconnectResetTimer);
      const currentSonarSession = sonarCompatibility;
      sonarReconnectResetTimer = setTimeout(() => {
        sonarReconnectResetTimer = null;
        if (sonarCompatibility === currentSonarSession &&
            (!sonarCompatibility || !sonarCompatibility.isActive())) {
          sonarReconnectAttempted = false;
        }
      }, 15000);
      if (sonarReconnectResetTimer && typeof sonarReconnectResetTimer.unref === 'function') sonarReconnectResetTimer.unref();
    }
    renderStatus();
  });

  bot.on('respawn', () => {
    if (connectionBot === bot && bot.game) serverObserver.world(bot.game);
    observeAuthLifecycle('respawn');
    log('INFO', 'Respawn observed; treated as weak world-context evidence only.');
    renderStatus();
  });

  bot.on('chat', (sender, message, translation) => traced(() => {
    if (connectionBot !== bot) return;
    const chatReady = Boolean(ready && !shuttingDown && !authSession.antibotPaused);
    if (agentConfig.chatMode !== 'canned') return;
    if (!shouldAcceptOwnerOnlyChat({
      ownerOnly: agentConfig.ownerOnly,
      isPlayerMessage: true,
      sender,
      isAuthenticatedOwnerOnline
    })) {
      diagnostic('security', 'info', 'OWNER_ONLY_CHAT_IGNORED', { source: 'canned_chat' });
      return;
    }
    diagnostic('chat', 'info', 'MESSAGE_RECEIVED', { category: 'public', messageLength: typeof message === 'string' ? message.length : 0 });
    const privacy = privacyGuard.handle({ sender, botName: connectionBot.username, message, translation, ready: chatReady });
    if (privacy.handled) { if (privacy.reply) sendChat(`${sender}: ${privacy.reply}`, null, null, null, { cooldownKey: sender }); return; }
    if (playerAnalyzerFocus.isEnabled()) {
      diagnostic('chat', 'info', 'PLAYER_ANALYZER_FOCUS_SKIPPED_REPLY', { mode: 'profile_only' });
      return;
    }
    const reply = profileResponder.respond({ sender, botName: connectionBot.username, message, ready: chatReady });
    if (reply) sendChat(`${sender}: ${reply}`, null, null, null, { cooldownKey: sender });
  }, { sessionId: connectionSessionId }));

  bot.on('message', (message, position, sender, verified) => {
    if (connectionBot !== bot) return;
    const messageText = message && typeof message.toString === 'function' ? message.toString() : String(message);
    // Resolve player identity even for chat that is not addressed to the bot.
    // The owner code is processed first so the first valid authentication message
    // can establish the only sender accepted by owner-only mode.
    const preResolvedIncoming = position === 'system'
      ? chatIdentityBinding.consumeIncoming({ message, position, senderUuid: sender, verified })
      : null;
    const incomingIdentity = chatIdentityBinding.resolveIncomingSender({ message, position, senderUuid: sender, verified }) ||
      (preResolvedIncoming && preResolvedIncoming.event
        ? { username: preResolvedIncoming.event.sender, uuid: preResolvedIncoming.event.senderUuid }
        : null);
    if (incomingIdentity && incomingIdentity.username) {
      const { observePlayerChatPrefix } = require('../ai/game-tools');
      observePlayerChatPrefix(bot, incomingIdentity.username, message);
    }
    if (position === 'chat' && incomingIdentity) {
      const ownerResult = ownerAuth.authenticateMessage({
        sender: incomingIdentity.username, uuid: incomingIdentity.uuid, formattedText: messageText,
        botUsername: connectionBot.username
      });
      if (ownerResult.status !== 'not_auth_message') {
        if (ownerResult.status === 'authenticated') {
          diagnostic('security', 'info', 'OWNER_AUTHENTICATED', { username: incomingIdentity.username, codeStatus: 'Inactive' });
          log('AUTH', 'Owner authenticated: ' + incomingIdentity.username + '. Code status: Inactive.');
          sendChat(incomingIdentity.username + ': Owner authentication successful.');
        } else {
          diagnostic('security', 'warn', 'OWNER_AUTH_ATTEMPT_REJECTED', { username: incomingIdentity.username, reason: ownerResult.status });
          log('WARN', 'Owner authentication rejected (' + ownerResult.status + ').');
        }
        return;
      }
    }
    if (preResolvedIncoming && preResolvedIncoming.event) {
      const incoming = preResolvedIncoming.event;
      const ownerResult = ownerAuth.authenticateMessage({
        sender: incoming.sender, uuid: incoming.senderUuid,
        formattedText: '@' + connectionBot.username + ' ' + incoming.body,
        botUsername: connectionBot.username
      });
      if (ownerResult.status !== 'not_auth_message') {
        if (ownerResult.status === 'authenticated') {
          diagnostic('security', 'info', 'OWNER_AUTHENTICATED', { username: incoming.sender, codeStatus: 'Inactive',
            identityResolution: incoming.identityResolution });
          log('AUTH', 'Owner authenticated: ' + incoming.sender + '. Code status: Inactive.');
          sendChat(incoming.sender + ': Owner authentication successful.');
        } else {
          diagnostic('security', 'warn', 'OWNER_AUTH_ATTEMPT_REJECTED', { username: incoming.sender,
            reason: ownerResult.status, identityResolution: incoming.identityResolution });
          log('WARN', 'Owner authentication rejected (' + ownerResult.status + ').');
        }
        return;
      }
    }
    const isResolvedPublicPlayerMessage = (position === 'chat' || position === 'system') &&
      incomingIdentity && incomingIdentity.username &&
      incomingIdentity.username.toLowerCase() !== String(connectionBot.username || '').toLowerCase();
    if (isResolvedPublicPlayerMessage) {
      const playerName = incomingIdentity.username;
      const profileMessage = extractPublicPlayerMessage({
        message, fallbackText: messageText, player: playerName
      });
      if (profileMessage && profileMessage.length <= 256) {
        if (chatGameTools && typeof chatGameTools.notePublicMessage === 'function') {
          chatGameTools.notePublicMessage(playerName, profileMessage);
        }
        void playerProfileReady.then(async enabled => {
          if (!enabled) return false;
          const accepted = await socialContext.observePublicMessage({
            sender: playerName, message: profileMessage,
            mentionedPlayers: [...profileMessage.matchAll(/@([A-Za-z0-9_]{1,16})/gu)].map(match => match[1])
          });
          if (!accepted) {
            diagnostic('social', 'warn', 'PUBLIC_CHAT_PROFILE_OBSERVATION_FAILED', {
              reason: 'observation_rejected', position
            });
          }
          return accepted;
        }).catch(() => diagnostic('social', 'warn', 'PUBLIC_CHAT_PROFILE_OBSERVATION_FAILED', {
          reason: 'observation_error', position
        }));
        if (playerAnalyzerFocus.isEnabled() && typeof socialContext.control === 'function') {
          try {
            void Promise.resolve(socialContext.control({ sender: playerName, message: profileMessage }))
              .catch(() => diagnostic('social', 'warn', 'PLAYER_ANALYZER_OPT_OUT_FAILED'));
          } catch (_) {
            diagnostic('social', 'warn', 'PLAYER_ANALYZER_OPT_OUT_FAILED');
          }
        }
      } else {
        diagnostic('social', 'warn', 'PUBLIC_CHAT_PROFILE_MESSAGE_REJECTED', { reason: 'empty_or_too_long' });
      }
    }
    const offlineLoggingAtMessageStart = offlineChatControl.status().active;
    if (isResolvedPublicPlayerMessage && offlineLoggingAtMessageStart && offlineChatLogger) {
      void offlineChatLogger.record({ player: incomingIdentity.username, message: messageText,
        position, verified: Boolean(verified) }).then(result => {
        if (result.status === 'storage_failed') diagnostic('usage', 'warn', 'OFFLINE_CHAT_LOG_WRITE_FAILED', {});
      }).catch(() => diagnostic('usage', 'warn', 'OFFLINE_CHAT_LOG_WRITE_FAILED', {}));
    }
    const isPlayerMessage = position === 'chat' || Boolean(incomingIdentity);
    // Keep all public chat visible in the dashboard, but reject unauthorized
    // player-originated messages before they reach any chat-triggered handler.
    chat(message);
    if (!shouldAcceptOwnerOnlyChat({
      ownerOnly: agentConfig.ownerOnly,
      isPlayerMessage,
      sender: incomingIdentity && incomingIdentity.username,
      isAuthenticatedOwnerOnline
    })) {
      diagnostic('security', 'info', 'OWNER_ONLY_CHAT_IGNORED', {
        source: 'player_message',
        senderResolved: Boolean(incomingIdentity && incomingIdentity.username)
      });
      return;
    }
    // Correlate a short, explicit server rejection window with an Owner's
    // just-submitted /tpaccept. Player-authored chat is never treated as server feedback.
    if (!incomingIdentity && position === 'system') {
      consumeTpaAcceptFeedback(messageText);
    }
    // Never let player-authored chat impersonate server authentication or cooldown feedback.
    // Login success is a server-side state transition and only server/system messages may confirm it.
    if (!isPlayerMessage) {
      handleAuthMessage(messageText);
      handleFollowTpaCooldownMessage(messageText);
    }
    // Full-focus mode observes messages but does not execute player-initiated game actions.
    if (!playerAnalyzerFocus.isEnabled()) handleIncomingTpaRequest(messageText);

    if (agentConfig.chatMode !== 'ai' || emergencyLocks.ai) return;
    traced(() => {
      const { event, reason } = preResolvedIncoming || chatIdentityBinding.consumeIncoming({ message, position, senderUuid: sender, verified });
      if (event) kickAnalyzer.record('incoming_addressed_message');
      if (!event) {
        const addressed = typeof messageText === 'string' && /^[A-Za-z0-9_]{1,16}$/u.test(connectionBot.username || '') &&
          new RegExp('(?:^|[^A-Za-z0-9_])@?' + connectionBot.username + '(?=$|[^A-Za-z0-9_])', 'iu').test(messageText);
        if (addressed && !['mention_missing', 'unsupported_position', 'unsupported_chat_type'].includes(reason)) {
          diagnostic('security', 'warn', 'IDENTITY_BINDING_REJECTED', { reason: 'unbound' });
          const explanations = { sender_not_found: 'sender not found in the current online player registry',
            uuid_missing: 'player record has no UUID', invalid_uuid: 'player record has an invalid UUID',
            invalid_packet_uuid: 'player-chat packet has no valid UUID', ambiguous_sender: 'sender identity is ambiguous or stale',
            sender_header_unavailable: 'sender header could not be identified', body_unavailable: 'message body could not be extracted',
            duplicate_event: 'duplicate message event', invalid_signature: 'player-chat signature was rejected',
            invalid_message: 'message structure is invalid', formatted_text_too_long: 'formatted message exceeds the 2048-character limit',
            component_node_limit: 'formatted message contains too many components', component_depth_limit: 'formatted message nesting is too deep',
            invalid_component: 'formatted message contains a malformed component', unsupported_component: 'formatted message uses an unsupported component or translation',
            roster_unavailable: 'online player registry is unavailable', bot_not_ready: 'bot identity is unavailable',
            self_message: 'message is from this bot',
            player_chat_unbound_or_unaddressed: 'player-chat identity or addressed message could not be resolved' };
          log('WARN', 'AI chat ignored: ' + (explanations[reason] || 'identity could not be resolved') + '.');
        }
        return;
      }
      const chatReady = () => Boolean(connectionBot === bot && ready && !shuttingDown && !authSession.antibotPaused);
      const context = () => {
        const rawMode = connectionBot.game ? connectionBot.game.gameMode : null;
        const names = ['survival', 'creative', 'adventure', 'spectator'];
        const gameMode = typeof rawMode === 'number' ? (names[rawMode] || 'unknown') : (names.includes(rawMode) ? rawMode : 'unknown');
        const serverContext = serverObserver.snapshot();
        return { gameMode, onlinePlayers: connectionBot.players ? Object.keys(connectionBot.players).length : 0,
          dimension: serverContext.dimension, recentServerEvents: serverContext.recentEvents };
      };
      if (socialContext && typeof socialContext.noteActivity === 'function') socialContext.noteActivity(event.sender);
      if (socialInitiative) socialInitiative.noteActivity(event.sender);
      void routeAiChat({ event, binding: chatIdentityBinding, conversation: playerConversation, privacyGuard,
        botName: connectionBot.username, identityPolicy: agentConfig.socialIdentityPolicy,
        profileOnly: () => playerAnalyzerFocus.isEnabled(), isReady: chatReady,
        isEnabled: () => agentConfig.chatMode === 'ai', getContext: context, send: sendChat, log, diagnostic })
        .then(result => {
          if (!offlineLoggingAtMessageStart && result && result.status === 'daily_quota_exhausted' &&
              incomingIdentity && incomingIdentity.username && offlineChatLogger && offlineChatControl.status().active) {
            void offlineChatLogger.record({ player: incomingIdentity.username, message: messageText,
              position, verified: Boolean(verified) }).catch(() => diagnostic('usage', 'warn', 'OFFLINE_CHAT_LOG_WRITE_FAILED', {}));
          }
        })
        .catch(() => log('WARN', 'AI chat routing failed; no reply was sent.'));
    }, { sessionId: connectionSessionId });
  });

  // Feed structured world changes into the bounded session World Model.
  bot.on('game', () => {
    if (connectionBot !== bot || !bot.game) return;
    serverObserver.world(bot.game);
    worldModel.recordEvent('dimension_change', { dimension: bot.game.dimension || 'unknown' });
    worldModel.recordEvent('game_mode_change', { category: String(bot.game.gameMode || 'unknown') });
  });
  bot.on('blockUpdate', (_oldBlock, newBlock) => {
    if (connectionBot !== bot || !newBlock || !newBlock.position) return;
    worldModel.recordEvent('block_change', {
      category: newBlock.name,
      dimension: bot.game && bot.game.dimension,
      x: newBlock.position.x, y: newBlock.position.y, z: newBlock.position.z
    });
  });
  bot.on('entitySpawn', entity => {
    if (connectionBot !== bot || !entity) return;
    worldModel.recordEvent('entity_spawn', { category: entity.name || entity.displayName || entity.type });
  });
  bot.on('entityGone', entity => {
    if (connectionBot !== bot || !entity) return;
    worldModel.recordEvent('entity_gone', { category: entity.name || entity.displayName || entity.type });
  });
  bot.on('health', health => {
    if (connectionBot === bot) worldModel.recordEvent('health_change', { value: Number.isFinite(health) ? Math.round(health) : null });
  });
  bot.on('food', food => {
    if (connectionBot === bot) worldModel.recordEvent('food_change', { value: Number.isFinite(food) ? Math.round(food) : null });
  });
  bot.on('death', () => { if (connectionBot === bot) worldModel.recordEvent('death'); });
  // Player join/leave traffic belongs to the server/player feed, not bot logs.
  // Refresh the status panel without polluting the bot event log.
  function observePlayerIdentity(player) {
    if (connectionBot !== bot) return;
    const name = player && player.username;
    const previous = [identityResolver.getByPlayer(player), identityResolver.get(name)].filter(Boolean);
    const identity = identityResolver.observeJoin(player);
    for (const before of previous) {
      if (!identity || before.sessionKey !== identity.sessionKey) {
        playerConversation.clearPlayer(before.sessionKey); privacyGuard.clearPlayer(before.sessionKey); socialContext.clearPlayer(before.username);
      }
    }
  }
  bot.on('playerJoined', player => {
    if (connectionBot !== bot) return;
    observePlayerIdentity(player);
    serverObserver.player('join', player && player.username);
    worldModel.recordEvent('player_join', { name: player && player.username });
    if (player && player.username) {
      void playerProfileReady.then(async enabled => {
        if (enabled) await socialContext.recordJoin(player.username);
        if (socialInitiative) await socialInitiative.onJoin(player.username);
      }).catch(() => log('WARN', 'Could not evaluate returning-player greeting.'));
    }
    observePlayerPopulation(false); renderStatus();
  });
  bot.on('playerUpdated', observePlayerIdentity);
  bot.on('playerLeft', player => {
    if (connectionBot !== bot) return;
    const previous = identityResolver.getByPlayer(player);
    if (previous && identityResolver.observeLeave(player)) {
      playerConversation.clearPlayer(previous.sessionKey); privacyGuard.clearPlayer(previous.sessionKey); socialContext.clearPlayer(previous.username);
    }
    serverObserver.player('leave', player && player.username);
    worldModel.recordEvent('player_leave', { name: player && player.username });
    observePlayerPopulation(false); renderStatus();
  });

  bot.on('kicked', reason => {
    if (connectionBot !== bot) return;
    diagnostic('connection', 'warn', 'CONNECTION_KICKED', {}, { sessionId: connectionSessionId });
    playerConversation.clear(); if (socialContext) socialContext.clear(); if (socialInitiative) socialInitiative.cancel(); identityResolver.clear(); privacyGuard.clear(); chatIdentityBinding.clear();
    if (serverObserver) serverObserver.clear();
    ready = false;
    clearPostLoginCommands();
    stopGtuiBridge('Bot was kicked from the server');
    let rawDetail;
    try {
      rawDetail = typeof reason === 'string' ? reason : JSON.stringify(reason);
    } catch (_) {
      rawDetail = String(reason);
    }
    const reasonText = flattenChatComponentText(reason);
    const detail = reasonText || rawDetail || String(reason || 'server kick');
    lastConnectionEventReason = String(detail).slice(0, 400);
    kickReconnectPolicy = getKickReconnectPolicy(detail);
    kickReconnectDelayOverrideMs = kickReconnectPolicy.delayMs;
    kickReconnectEligible = kickReconnectPolicy.autoReconnect;
    autoReconnectBlocked = !kickReconnectPolicy.autoReconnect;
    const pairedRateLimitFailover = kickReconnectPolicy.kind === 'server_rate_limit' &&
      reconnectWorkerPair.status().enabled && Boolean(connectionWorkerId);
    if (pairedRateLimitFailover) {
      const limitedWorkerId = connectionWorkerId;
      const workerWasRateLimited = reconnectWorkerPair.markRateLimited(limitedWorkerId, kickReconnectPolicy.delayMs, detail);
      if (workerWasRateLimited) connectionWorkerId = null;
      const nextWorkerState = reconnectWorkerPair.status();
      const nextDelayMs = reconnectWorkerPair.getAvailableDelayMs();
      diagnostic('connection', 'warn', 'RECONNECT_WORKER_RATE_LIMITED', {
        workerId: limitedWorkerId, blockedUntil: nextWorkerState.workers.find(worker => worker.id === limitedWorkerId)?.blockedUntil,
        nextWorker: nextWorkerState.nextWorker, nextDelayMs
      }, { sessionId: connectionSessionId });
      log('WARN', 'Proxy Pool Worker ' + limitedWorkerId.slice(-1) + ' received a temporary login rate limit and is cooling down for ' +
        Math.ceil(kickReconnectPolicy.delayMs / 1000) + ' seconds. ' +
        (nextDelayMs === 0 && nextWorkerState.nextWorker
          ? 'Failing over to Worker ' + nextWorkerState.nextWorker.slice(-1) + ' on its independent proxy.'
          : 'No alternate worker is available; waiting ' + nextDelayMs + ' ms for the earliest worker cooldown to expire.') +
        ' A server-wide/account-wide limit can still reject the alternate proxy.');
    } else if (kickReconnectPolicy.kind === 'server_rate_limit') {
      const totalSeconds = Math.ceil(kickReconnectPolicy.delayMs / 1000);
      const minutes = Math.floor(totalSeconds / 60);
      const seconds = totalSeconds % 60;
      log('WARN', kickReconnectPolicy.summary + ' Retry in ' + minutes + ' minute(s) and ' +
        seconds + ' second(s).');
    } else if (kickReconnectPolicy.kind === 'gameup_rapid_rejoin_limit') {
      log('WARN', kickReconnectPolicy.summary + ' Retry in ' +
        Math.ceil(kickReconnectPolicy.delayMs / 1000) + ' seconds.');
    } else if (kickReconnectPolicy.kind === 'gameup_authentication_timeout') {
      const authHint = autoAuth
        ? 'Automatic reconnect will proceed after the six-second safety delay. Check the authentication diagnostics because the server did not confirm successful /login or /register.'
        : 'Automatic reconnect will proceed after six seconds, but auto-auth is disabled. The next session will time out again unless /login or /register is completed; configure Auto-auth and the correct Login/Register mode in the Bot editor.';
      log('WARN', kickReconnectPolicy.summary + ' ' + authHint);
    } else if (kickReconnectPolicy.autoReconnect) {
      log('INFO', 'Kick classified as ' + kickReconnectPolicy.kind + '. ' + kickReconnectPolicy.summary);
    } else {
      log('WARN', kickReconnectPolicy.summary + ' Automatic reconnect is paused; resolve the cause and use .restart manually.');
    }
    const publicSonarSuccess = Boolean(sonarCompatibility && sonarCompatibility.wasVerificationPassed()) &&
      /successfully passed the verification|now able to play on the server when you reconnect/i.test(detail);
    if (publicSonarSuccess && !sonarReconnectAttempted && !shuttingDown) {
      sonarReconnectAttempted = true;
      sonarReconnectPending = true;
      log('INFO', 'Sonar confirmed verification success. FILbot will reconnect once, as required by the public 1.20.4 flow.');
    }
    let chatQueueDepth = null;
    try { chatQueueDepth = chatSendQueue ? chatSendQueue.status().queued : 0; } catch (_) {}
    const eventLoopP99Ms = Number.isFinite(eventLoopDelay.percentile(99)) ? eventLoopDelay.percentile(99) / 1e6 : null;
    const pingMs = bot && bot.player && Number.isFinite(bot.player.ping) ? bot.player.ping : null;
    const kickAnalysis = kickAnalyzer.analyze(reasonText, { eventLoopP99Ms, chatQueueDepth, pingMs });
    diagnostic('connection', 'warn', 'KICK_BEHAVIOR_ANALYSIS', kickAnalysis, { sessionId: connectionSessionId });
    if (!kickAnalysis.serverReasonProvided) log('WARN', kickAnalysis.summary);
    observeAuthLifecycle('kick', detail);
    if (movementLogger && movementLogger.active) {
      movementLogger.record('connection_kicked', {
        reason: detail,
        rawReason: rawDetail
      });
    }
    if (sessionLogger) {
      sessionLogger.write({
        kind: 'connection',
        name: 'kicked',
        state: bot._client && bot._client.state || 'unknown',
        detail: {
          reason: detail,
          reasonText: reasonText || null,
          rawReason: rawDetail
        }
      });
    }
    stopMovement('kicked', { preserveFollowIntent: true });
    log('KICKED', detail);
    renderStatus();
  });

  bot.on('error', error => {
    if (connectionBot !== bot) return;
    kickAnalyzer.record('network_error');
    diagnostic('connection', 'error', 'CONNECTION_ERROR', { error }, { sessionId: connectionSessionId });
    playerConversation.clear(); if (socialContext) socialContext.clear(); if (socialInitiative) socialInitiative.cancel(); identityResolver.clear(); privacyGuard.clear(); chatIdentityBinding.clear();
    if (error && /client timed out after \d+ milliseconds/i.test(String(error.message || error))) {
      log('WARN', networkTimeoutDiagnostics());
    }
    ready = false;
    clearPostLoginCommands();
    stopGtuiBridge('Bot network/client error');
    observeAuthLifecycle('error', error && error.message ? error.message : 'network/client error');
    const errorDetail = `${error.code || error.name || 'Error'}: ${error.message || error}`;
    lastConnectionEventReason = String(errorDetail).slice(0, 400);
    if (movementLogger && movementLogger.active) {
      movementLogger.record('connection_error', { reason: errorDetail });
    }
    stopMovement('connection_error', { preserveFollowIntent: true });
    log('NETWORK/CLIENT ERROR', errorDetail);
    renderStatus();
  });

  bot.on('end', reason => {
    if (connectionBot !== bot) return;
    releaseReconnectWorker(reason || 'connection ended');
    if (!kickReconnectPolicy && !kickReconnectEligible && reason) {
      lastConnectionEventReason = String(reason).slice(0, 400);
    }
    if (ambientMotion) ambientMotion.close();
    ambientMotion = null;
    closeChatSendQueue('connection_end');
    if (chatTransportMonitor) chatTransportMonitor.close();
    chatTransportMonitor = null;
    diagnostic('connection', 'warn', 'CONNECTION_ENDED', {}, { sessionId: connectionSessionId });
    playerConversation.clear(); if (socialContext) socialContext.clear(); if (socialInitiative) socialInitiative.cancel(); identityResolver.clear(); privacyGuard.clear(); chatIdentityBinding.clear();
    if (serverObserver) serverObserver.clear();
    if (movementLogger && movementLogger.active) {
      movementLogger.record('connection_end', { reason: reason || 'connection_ended' });
    }
    closeMovementLogger(reason || 'connection_ended');
    if (movementTickEndCleanup) movementTickEndCleanup();
    movementTickEndCleanup = null;
    if (followLookSmoothingCleanup) followLookSmoothingCleanup();
    followLookSmoothingCleanup = null;
    ready = false;
    clearPostLoginCommands();
    stopGtuiBridge(reason || 'Minecraft connection ended');
    observeAuthLifecycle('disconnect', reason || 'connection ended');
    stopMovement(reason || 'connection_ended', { preserveFollowIntent: true });
    cleanupMovementIntegrations();
    if (sonarCompatibility) sonarCompatibility.destroy();
    sonarCompatibility = null;
    log('DISCONNECTED', reason || 'Connection ended');
    renderStatus();
    const reconnectAlreadyScheduled = Boolean(reconnectController && reconnectController.pending);
    if (!autoReconnectBlocked && !shuttingDown && !scheduleOffline && !operatorDisconnected &&
        !reconnectAlreadyScheduled) {
      const reconnectCause = kickReconnectEligible ? 'server_kick' : 'connection_end';
      const policy = kickReconnectPolicy;
      kickReconnectEligible = false;
      kickReconnectPolicy = null;
      const attempt = ++kickReconnectAttempts;
      const serverDelay = kickReconnectDelayOverrideMs;
      kickReconnectDelayOverrideMs = null;
      const workerPairEnabled = reconnectWorkerPair.status().enabled;
      const retryWindowAttempt = workerPairEnabled ? 1 : attempt;
      const pairedRateLimitFailover = workerPairEnabled && policy && policy.kind === 'server_rate_limit';
      const availableWorkerDelayMs = pairedRateLimitFailover ? reconnectWorkerPair.getAvailableDelayMs() : null;
      const retryDelay = serverDelay === null || (pairedRateLimitFailover && availableWorkerDelayMs === 0)
        ? getRandomizedLinearReconnectDelayMs(retryWindowAttempt)
        : pairedRateLimitFailover ? availableWorkerDelayMs : serverDelay;
      const retryMode = serverDelay === null
        ? (workerPairEnabled ? 'paired_worker_fast_retry' : 'randomized_linear_backoff')
        : pairedRateLimitFailover
          ? (availableWorkerDelayMs === 0 ? 'paired_worker_rate_limit_failover' : 'paired_worker_cooldown')
          : (policy && policy.retryMode || 'server_retry_after');
      lastReconnectMode = retryMode;
      lastReconnectDelayMs = retryDelay;
      reconnectScheduledAt = Date.now() + retryDelay;
      diagnostic('connection', 'warn', 'KICK_RECONNECT_SCHEDULED', {
        attempt, retryMode, reconnectCause, policy: policy && policy.kind || null, delayMs: retryDelay
      }, { sessionId: connectionSessionId });
      log('RECONNECT', (reconnectCause === 'server_kick' ? 'Server kick' : 'Connection end') +
        ': automatic retry #' + attempt + ' in ' + retryDelay + ' ms (' +
        (retryMode === 'server_retry_after' ? 'server-provided retry-after' :
          retryMode === 'fixed_backoff' ? 'server-state backoff' :
            retryMode === 'paired_worker_fast_retry' ? 'alternating worker fast-retry window' :
              retryMode === 'paired_worker_rate_limit_failover' ? 'alternate Proxy Pool worker failover' :
                retryMode === 'paired_worker_cooldown' ? 'earliest per-worker rate-limit cooldown' : 'randomized centisecond cooldown') + ').');
      if (reconnectController) {
        if (!reconnectController.request({ delayMs: retryDelay })) {
          reconnectScheduledAt = null;
          log('WARN', 'Automatic reconnect was not queued because another reconnect operation is already pending.');
        }
      } else {
        reconnectScheduledAt = null;
        log('WARN', 'Automatic reconnect controller is unavailable; no retry was scheduled.');
      }
    }
    if (sonarReconnectPending && !autoReconnectBlocked && !shuttingDown && !scheduleOffline && !operatorDisconnected) {
      sonarReconnectPending = false;
      setTimeout(() => {
        if (reconnectController && !reconnectController.pending && !autoReconnectBlocked &&
          !shuttingDown && !scheduleOffline && !operatorDisconnected) {
          reconnectController.request();
        }
      }, 50);
    }
  });

  statusTimer = setInterval(renderStatus, 1000);
  renderStatus();
}

const offlineChatLogger = createOfflineChatLogger({
  directory: path.join(process.cwd(), 'data', 'offline-logs'),
  server: host + ':' + port,
  enabled: false
});
const offlineChatControl = createOfflineChatControl({
  logger: offlineChatLogger,
  automaticQuotaLoggingEnabled: agentConfig.offlineChatLoggingEnabled,
  onChange: ({ enabled, source }) => {
    diagnostic('usage', 'info', 'OFFLINE_CHAT_LOGGING_CHANGED', { enabled, source });
    log('DATA', 'Offline chat logs ' + (enabled ? 'enabled' : 'disabled') +
      ' for ' + host + ':' + port + '. Files are stored under data/offline-logs/.');
  }
});
reconnectController = createReconnectController({
  getBot: () => bot,
  cleanup: cleanupConnectionForReconnect,
  connect: () => {
    reconnectScheduledAt = null;
    if (!shuttingDown) connect();
  },
  onDiagnostic: (event, context) => diagnostic('connection', event.endsWith('_FAILED') || event.endsWith('_TIMEOUT') ? 'warn' : 'info', event, context, { sessionId: connectionSessionId }),
  log: (message, level = 'INFO') => log(level === 'WARN' ? 'WARN' : 'RECONNECT', message),
  isActive: () => !shuttingDown && (!scheduleOffline || manualRestartOverrideSchedule) && !operatorDisconnected,
  delayMs: 1000,
  disconnectTimeoutMs: 3000
});

operatingSchedule = createOperatingSchedule({
  enabled: agentConfig.scheduleEnabled,
  onlineTime: agentConfig.scheduleOnlineTime,
  offlineTime: agentConfig.scheduleOfflineTime,
  timeZone: agentConfig.scheduleTimeZone,
  onChange: ({ online, changed }) => {
    scheduleOffline = !online;
    if (!changed) {
      if (!agentConfig.scheduleEnabled) {
        log('SCHEDULE', 'Daily connection schedule is disabled; connections are allowed at all times.');
      } else if (online) {
        log('SCHEDULE', 'Scheduled online window is open (' + agentConfig.scheduleOnlineTime + '–' + agentConfig.scheduleOfflineTime + '; timezone: ' + agentConfig.scheduleTimeZone + ').');
      } else {
        log('SCHEDULE', 'Scheduled offline window is active (' + agentConfig.scheduleOnlineTime + '–' + agentConfig.scheduleOfflineTime + '; timezone: ' + agentConfig.scheduleTimeZone + '). Initial connection will wait until the online window opens. Set FILBOT_SCHEDULE_ENABLED=false to disable this restriction.');
      }
      return;
    }
    if (!online) {
      log('SCHEDULE', manualRestartOverrideSchedule
        ? 'Scheduled offline window started; the explicit .restart override remains active until Minecraft login succeeds.'
        : 'Scheduled offline window started; disconnecting from Minecraft until ' + agentConfig.scheduleOnlineTime + '.');
      if (!manualRestartOverrideSchedule && reconnectController) reconnectController.cancel();
      const current = bot;
      if (!manualRestartOverrideSchedule && current && typeof current.quit === 'function' && current._client && current._client.ended !== true) {
        try { current.quit('FILbot scheduled offline window'); } catch (_) {}
      }
    } else {
      log('SCHEDULE', 'Scheduled online window started; reconnecting to Minecraft.');
      if (!shuttingDown && (!bot || !bot._client || bot._client.ended === true)) connect();
    }
  }
});

let agentRegistry = new ProviderRegistry({ diagnostics: structuredLog && structuredLog.provider });
let activeProviderEndpoints = [];
let aiRequestManagerCore = null;
let aiRequestManager = null;
function primaryProviderId() {
  return agentConfig.secondaryProvider ? agentConfig.provider + '-primary' : agentConfig.provider;
}
function secondaryProviderId() {
  return agentConfig.secondaryProvider ? agentConfig.secondaryProvider + '-secondary' : null;
}
function reloadAgentProvider() {
  if (agent) agent.suspend();
  if (aiRequestManager) aiRequestManager.cancelAll();
  const registry = new ProviderRegistry({ diagnostics: structuredLog && structuredLog.provider });
  const endpoints = [];
  const registerEndpoint = (id, providerType, model, baseUrl, apiKeyEnv) => {
    if (!baseUrl || (apiKeyEnv && !process.env[apiKeyEnv])) return;
    const options = { baseUrl, timeoutMs: agentConfig.timeoutMs,
      apiKey: apiKeyEnv ? process.env[apiKeyEnv] : '', reasoningEffort: agentConfig.reasoningEffort };
    registry.register(id, providerType === 'ollama'
      ? createOllamaProvider(options) : createOpenAICompatibleProvider(options));
    const limits = agentConfig.modelLimits[model];
    endpoints.push({ id, providerType, model, maxOutputTokens: limits ? limits.maxOutput : null });
  };
  if (Array.isArray(agentConfig.endpoints) && agentConfig.endpoints.length) {
    for (const endpoint of agentConfig.endpoints) {
      registerEndpoint(endpoint.id, endpoint.provider, endpoint.model, endpoint.baseUrl, endpoint.apiKeyEnv);
    }
  } else {
    registerEndpoint(primaryProviderId(), agentConfig.provider, agentConfig.model, agentConfig.baseUrl, agentConfig.apiKeyEnv);
    if (agentConfig.secondaryProvider) {
      registerEndpoint(secondaryProviderId(), agentConfig.secondaryProvider, agentConfig.secondaryModel,
        agentConfig.secondaryBaseUrl, agentConfig.secondaryApiKeyEnv);
    }
  }
  activeProviderEndpoints = endpoints;
  // Retain the registry object used by the running agent.
  agentRegistry.providers = registry.providers;
}
reloadAgentProvider();
const aiUsageDirectory = agentConfig.aiUsageDir || path.resolve(process.cwd(), 'data', 'ai-usage');
const aiUsageLedger = createUsageLedger({ directory: aiUsageDirectory });
const aiTokenManager = createTokenManager({ budgetMode: agentConfig.aiBudgetMode, budgets: agentConfig.aiBudgets, ledger: aiUsageLedger });
aiRequestManagerCore = createRequestManager({
  invoke: (provider, request) => agentRegistry.generate(provider, request),
  tokenManager: aiTokenManager,
  diagnostics: structuredLog && structuredLog.ai,
  modelLimits: agentConfig.modelLimits,
  rateLimits: agentConfig.aiRateLimits,
  queueTimeoutMs: agentConfig.queueTimeoutMs,
  executionTimeoutMs: agentConfig.timeoutMs,
  overallTimeoutMs: agentConfig.queueTimeoutMs + agentConfig.timeoutMs,
  maxQueued: agentConfig.maxQueued,
  maxActive: agentConfig.maxActive,
  maxPerModel: agentConfig.maxPerModel,
  maxPerCategory: agentConfig.maxPerCategory,
  maxAttempts: 2,
  circuitBreakerThreshold: 3,
  circuitBreakerCooldownMs: 30000
});
aiRequestManager = createProviderBalancer({
  requestManager: aiRequestManagerCore,
  getEndpoints: () => activeProviderEndpoints,
  diagnostics: structuredLog && structuredLog.ai,
  onDailyQuotaExhausted: () => {
    if (offlineChatControl.onQuotaExhausted()) {
      log('AI', 'Daily API quota exhausted; per-player offline chat logging is now active.');
    }
    if (!playerAnalyzerFocus.isEnabled()) sendChat('FILbot: The daily AI API quota is exhausted. I will wait until the next daily reset.');
  },
  onDailyQuotaReset: () => {
    const loggingStopped = offlineChatControl.onQuotaReset();
    if (!playerAnalyzerFocus.isEnabled()) sendChat('FILbot: The daily AI quota has reset. I am available again.');
    if (loggingStopped) log('AI', 'Daily API quota reset; offline chat logging has stopped.');
    else if (offlineChatControl.status().active) log('AI', 'Daily API quota reset; offline chat logging remains enabled by operator override.');
  }
});
aiRequestManager.pause();
let aiManagementReady = false;
const aiPauseState = createAiPauseState();
const aiManagementInitialization = (async () => {
  try {
    const status = await aiTokenManager.initialize();
    const usageLedgerRecovery = aiTokenManager.ledgerStatus();
    if (usageLedgerRecovery.permissionsTightened) {
      diagnostic('ai', 'warn', 'AI_USAGE_LEDGER_PERMISSIONS_TIGHTENED', { state: 'ready' });
      log('WARN', 'Usage-ledger database permissions were tightened to owner-only access.');
    }
    if (usageLedgerRecovery.emptyFileQuarantined) {
      diagnostic('ai', 'warn', 'AI_USAGE_LEDGER_EMPTY_FILE_QUARANTINED', { state: 'ready' });
      log('WARN', 'An empty usage-ledger file from an interrupted first initialization was preserved in quarantine; a fresh SQLite ledger is ready.');
    }
    if (shuttingDown) return status;
    aiManagementReady = true;
    aiRequestManager.resume();
    diagnostic('ai', 'info', 'AI_MANAGEMENT_READY', { ledger: status.ledger, day: status.day });
    log('AI', 'AI request manager and durable token accounting initialized.');
  } catch (error) {
    aiRequestManager.pause();
    diagnostic('ai', 'error', 'AI_MANAGEMENT_INITIALIZATION_FAILED', { error });
    if (agent && agent.snapshot().mode !== 'default') { agent.pause(); log('WARN', 'Configured AI gameplay mode was paused because durable usage accounting did not initialize.'); }
    log('WARN', 'AI request management unavailable (' + (error.code || 'AI_ERROR') + '); AI generation remains paused.');
  }
})();
function aiManagementAvailable() {
  if (!aiManagementReady || shuttingDown) return false;
  try { return aiTokenManager.status().state === 'ready' && aiTokenManager.ledgerStatus().state === 'ready' && aiTokenManager.status().persistent === true; }
  catch (_) { return false; }
}
function aiGenerationAvailable() {
  try { return aiManagementAvailable() && !aiRequestManager.status().paused; } catch (_) { return false; }
}
const socialMemoryDirectory = agentConfig.socialMemoryDir || path.resolve(process.cwd(), 'data/social-memory');
const socialMemory = createAsyncMemoryStore({
  directory: socialMemoryDirectory,
  server: scopeForServer(host, port),
  logger: structuredLog
});
diagnostic('database', 'info', 'INITIALIZATION_STARTED');
const socialMemoryReady = socialMemory.initialize().then(() => {
  diagnostic('database', 'info', 'INITIALIZATION_COMPLETED', { revision: socialMemory.status().databaseRevision });
  log('AI', 'Persistent player memory is ready: SQLite + synchronized JSON mirror.');
  return true;
}).catch(error => {
  diagnostic('database', 'error', 'INITIALIZATION_FAILED', { error });
  log('WARN', 'Persistent player memory unavailable (' + (error.code || 'MEMORY_ERROR') + '); AI chat will continue without persistence.');
  return false;
});
const playerProfileDirectory = path.resolve(process.cwd(), 'data/player-profiles');
const playerProfileStore = createEncryptedPlayerProfileStore({
  directory: playerProfileDirectory,
  server: scopeForServer(host, port),
  env: process.env
});
const playerProfileReady = playerProfileStore.initialize().then(status => {
  if (status.enabled) log('AI', 'Encrypted per-player profiles are ready (AES-256-GCM).');
  else log('WARN', 'Encrypted per-player profiles are disabled: configure the three FILBOT_PROFILE_* key variables; no plaintext fallback is used.');
  return status.enabled;
}).catch(error => {
  diagnostic('social', 'error', 'PLAYER_PROFILE_STORAGE_INITIALIZATION_FAILED', { error });
  log('WARN', 'Encrypted player-profile storage unavailable (' + (error.code || 'PROFILE_ERROR') + ').');
  return false;
});
function getProfileAnalysisEndpoint() {
  if (agentConfig.profileAnalysisEndpointId) {
    return activeProviderEndpoints.find(endpoint => endpoint && endpoint.id === agentConfig.profileAnalysisEndpointId) || null;
  }
  return activeProviderEndpoints.find(endpoint => endpoint && endpoint.id === primaryProviderId()) ||
    activeProviderEndpoints[0] || null;
}
function getProfileAnalysisProvider() {
  const endpoint = getProfileAnalysisEndpoint();
  return endpoint ? endpoint.id : primaryProviderId();
}
function getProfileAnalysisModel() {
  const endpoint = getProfileAnalysisEndpoint();
  return endpoint ? endpoint.model : agentConfig.model;
}
function getProfileAnalysisMaxOutputTokens() {
  const model = getProfileAnalysisModel();
  return Math.min(512, agentConfig.modelLimits[model]?.maxOutput || 512);
}
const semanticProfileExtractor = createSemanticProfileExtractor({
  requestManager: aiRequestManager,
  getProvider: getProfileAnalysisProvider,
  getModel: getProfileAnalysisModel,
  getEndpointId: () => agentConfig.profileAnalysisEndpointId || null,
  profileStore: playerProfileStore,
  maxOutputTokens: getProfileAnalysisMaxOutputTokens(),
  // Profile analysis remains a separate, highest-priority background category.
  // It is never injected into interactive chat, and it continues observing
  // newly captured public messages when ordinary chat context switches are off.
  isAvailable: () => Boolean(aiGenerationAvailable() && getProfileAnalysisEndpoint() && getProfileAnalysisModel()),
  onError: error => diagnostic('social', 'warn', 'SEMANTIC_PROFILE_EXTRACTION_FAILED', { code: error && error.code || 'PROFILE_EXTRACTOR_ERROR' })
});
const offlineProfileRecovery = createOfflineProfileRecovery({
  requestManager: aiRequestManager,
  getProvider: getProfileAnalysisProvider,
  getModel: getProfileAnalysisModel,
  getEndpointId: () => agentConfig.profileAnalysisEndpointId || null,
  profileStore: playerProfileStore,
  profileReady: playerProfileReady,
  isAvailable: () => Boolean(aiGenerationAvailable() && getProfileAnalysisEndpoint() && getProfileAnalysisModel()),
  maxOutputTokens: getProfileAnalysisMaxOutputTokens()
});
const socialContext = createSocialContext({
  memory: socialMemory,
  profileStore: playerProfileStore,
  profileReady: playerProfileReady,
  semanticExtractor: semanticProfileExtractor,
  ready: socialMemoryReady,
  onError: (error, details = {}) => diagnostic('database', 'warn', 'SOCIAL_MEMORY_OPERATION_FAILED', {
    operation: details.operation || 'unknown',
    code: error && typeof error.code === 'string' && /^[A-Z0-9_]{2,64}$/u.test(error.code)
      ? error.code : error && /^[A-Za-z][A-Za-z0-9]{0,40}$/u.test(error.name || '') ? error.name : 'UNKNOWN'
  })
});
const identityResolver = createIdentityResolver({ server: scopeForServer(host, port), getPlayers: () => bot && bot.players });
const chatIdentityBinding = createChatIdentityBinding({ resolver: identityResolver, getPlayers: () => bot && bot.players,
  getBotName: () => bot && bot.username, isConversationActive: player => socialContext.isConversationActive(player) });
const privacyGuard = createPrivacyGuard();
// Server-world observations stay in bounded session memory; player facts and
// conversation history use the separate async, server-scoped memory database.
const serverObserver = createServerObserver();
function getCurrentOnlinePlayer(username) {
  if (typeof username !== 'string' || !bot || !bot.players) return null;
  return Object.values(bot.players).find(player => player && typeof player.username === 'string' &&
    player.username.toLowerCase() === username.toLowerCase()) || null;
}
function isAuthenticatedOwnerOnline(username) {
  const owner = ownerAuth.snapshot().owner;
  const player = getCurrentOnlinePlayer(username);
  if (!owner || !player || owner.username.toLowerCase() !== player.username.toLowerCase()) return false;
  const currentUuid = normalizeUuid(player.uuid || (player.entity && player.entity.uuid));
  return Boolean(currentUuid && normalizeUuid(owner.uuid) === currentUuid);
}
function getLiveConversationContext() {
  const rawMode = bot && bot.game ? bot.game.gameMode : null;
  const names = ['survival', 'creative', 'adventure', 'spectator'];
  const gameMode = typeof rawMode === 'number' ? (names[rawMode] || 'unknown') : (names.includes(rawMode) ? rawMode : 'unknown');
  const serverContext = serverObserver.snapshot();
  return { gameMode, onlinePlayers: bot && bot.players ? Object.keys(bot.players).length : 0,
    dimension: serverContext.dimension, recentServerEvents: serverContext.recentEvents };
}
const chatGameTools = createGameTools({
  rankPriorities: parseRankPriorityOverrides(process.env.FILBOT_RANK_PRIORITY),
  getBot: () => bot,
  isReady: () => Boolean(ready && !shuttingDown && bot && bot.entity && !authSession.antibotPaused),
  canControl: () => true,
  canRunCommands: ({ sender }) => isAuthenticatedOwnerOnline(sender),
  canUseTool: ({ name, sender }) => toolControls.isAllowed(name, {
    isOwner: isAuthenticatedOwnerOnline(sender)
  }),
  // Ordinary in-game capabilities are available to every identified player.
  // Owner authentication is reserved for run_server_command inside its executor.
  canSocialize: () => true,
  canBuild: () => !emergencyLocks.actions,
  navigateTo: navigateToCoordinate,
  sendPublicMessage: (message, callbacks = {}) => {
    const target = typeof message === 'string' ? /^@([A-Za-z0-9_]{1,16})\s/u.exec(message) : null;
    return sendChat(message, callbacks.onConfirmed, callbacks.onFailure, callbacks.onSubmitted,
      target ? { cooldownKey: target[1] } : null);
  },
  sendServerCommand: (command, metadata) => sendServerCommand(command, metadata),
  withBuildLock: async operation => {
    const currentAgent = agent;
    if (currentAgent && currentAgent.inventoryBusy()) return { status: 'inventory_busy' };
    if (currentAgent && currentAgent.snapshot().pending) return { status: 'agent_busy' };
    const wasPaused = Boolean(currentAgent && currentAgent.snapshot().paused);
    if (currentAgent && !wasPaused) currentAgent.pause();
    try {
      return await operation();
    } finally {
      if (currentAgent && !wasPaused && !shuttingDown && agent === currentAgent) currentAgent.resume();
    }
  },
  isSocialOptedOut: player => socialContext.isOptedOut(player),
  getSocialPreference: player => playerConversation.affect(player).relationship,
  noteAffect: (event, details = {}) => {
    try { playerConversation.updateAffect(event, { player: details.player }); } catch (_) {}
  },
  onSocialNoResponse: details => {
    // The continuation verifies that the initiating player is still online; public social tools are available to everyone.
    if (socialInitiative && typeof socialInitiative.continueAfterSilence === 'function') {
      void socialInitiative.continueAfterSilence(details);
    }
  },
  getFollowTarget: () => followUsername,
  followPlayer,
  stopMovement
});
const playerConversation = createPlayerConversation({
  registry: agentRegistry,
  requestManager: aiRequestManager,
  getProvider: () => agentConfig.provider,
  getModel: () => agentConfig.model,
  getProfile: () => activeProfile,
  timeoutMs: agentConfig.turnTimeoutMs,
  maxInputRequestsPerMinute: agentConfig.chatMaxRequestsPerMinute,
  maxConcurrentRequests: agentConfig.chatMaxConcurrentRequests,
  directToolSelection: agentConfig.directToolSelection,
  chatOutputTokens: agentConfig.chatMaxOutputTokens,
  socialContext,
  getChatContextSettings: () => chatContextSettings.get(),
  validateIdentity: identity => agentConfig.socialIdentityPolicy === 'session' && identityResolver.isCurrent(identity),
  getGameTools: ({ sender, bound, message }) =>
    toolControls.filterDefinitions(chatGameTools.definitions({ sender, bound, message }), {
      isOwner: isAuthenticatedOwnerOnline(sender)
    }),
  observeGame: () => chatGameTools.inspectWorld(),
  executeGameTool: input => {
    const name = input && input.name;
    const isOwner = Boolean(input && isAuthenticatedOwnerOnline(input.sender));
    return toolControls.isAllowed(name, { isOwner })
      ? chatGameTools.execute(input)
      : Promise.resolve({ status: toolControls.isEnabled(name) ? 'not_authorized' : 'tool_disabled' });
  },
  toolOutputTokens: agentConfig.chatToolMaxOutputTokens,
  rememberExperience: item => experienceMemory.record({
    kind: 'skill',
    skill: item.tool,
    outcome: item.verification && item.verification.state === 'verified' ? 'success'
      : item.verification && item.verification.state === 'failed_or_blocked' ? 'blocked' : 'unknown',
    code: item.verification && item.verification.state === 'failed_or_blocked'
      ? (/permission|authoriz/iu.test(item.result && item.result.status || '') ? 'permission_denied'
        : /target/u.test(item.result && item.result.status || '') ? 'target_unavailable'
          : /verify/u.test(item.result && item.result.status || '') ? 'verification_failed' : 'unknown')
      : undefined,
    context: {
      gameMode: item.context && (item.context.gameMode || item.context.self && item.context.self.gameMode) || 'unknown',
      dimension: item.context && (item.context.dimension || item.context.self && item.context.self.dimension) || 'unknown',
      healthBand: Number.isFinite(item.context && item.context.self && item.context.self.health)
        ? item.context.self.health >= 14 ? 'healthy' : item.context.self.health > 6 ? 'low' : 'critical'
        : 'unknown',
      foodBand: Number.isFinite(item.context && item.context.self && item.context.self.food)
        ? item.context.self.food >= 14 ? 'healthy' : item.context.self.food > 6 ? 'low' : 'critical'
        : 'unknown'
    }
  }),
  onError: (error, details = {}) => {
    if (details.stage === 'provider_request') kickAnalyzer.record('provider_failure');
    const code = error && typeof error.code === 'string' && /^[A-Z0-9_]{2,64}$/u.test(error.code)
      ? error.code
      : error && error.cause && typeof error.cause.code === 'string' && /^[A-Z0-9_]{2,64}$/u.test(error.cause.code)
        ? error.cause.code : null;
    const httpStatus = error && Number.isInteger(error.status) ? error.status : null;
    const label = code || (httpStatus ? 'HTTP_' + httpStatus : error && error.name === 'AbortError' ? 'ABORTED' : error && /^[A-Za-z][A-Za-z0-9]{0,40}$/u.test(error.name || '') ? error.name : 'UNKNOWN');
    const stage = details && typeof details.stage === 'string' && /^[a-z_]{1,48}$/u.test(details.stage) ? details.stage : 'unknown';
    const metadata = {
      provider: agentConfig.provider, model: agentConfig.model, stage, code: label,
      ...(httpStatus ? { httpStatus } : {}),
      ...(error && typeof error.providerErrorCode === 'string' ? { providerErrorCode: error.providerErrorCode } : {}),
      ...(error && typeof error.providerErrorType === 'string' ? { providerErrorType: error.providerErrorType } : {}),
      ...(error && typeof error.providerErrorParam === 'string' ? { providerErrorParam: error.providerErrorParam } : {}),
      ...(error && typeof error.providerRequestId === 'string' ? { providerRequestId: error.providerRequestId } : {})
    };
    diagnostic('ai', 'error', 'AI_CHAT_REQUEST_FAILED', metadata, { sessionId: connectionSessionId });
    log(stage === 'provider_request' ? 'ERROR' : 'WARN', `AI conversation request failed (${label}) at ${stage}; no reply was sent. Check ai/requests logs.`);
  }
});
const socialInitiative = createSocialInitiative({
  memory: socialMemory,
  social: socialContext,
  getMode: () => agentConfig.socialMode,
  isAvailable: player => Boolean(!playerAnalyzerFocus.isEnabled() && !emergencyLocks.ai && ready && !shuttingDown && getCurrentOnlinePlayer(player) &&
    agentConfig.chatMode === 'ai' && aiGenerationAvailable()),
  generate: player => playerConversation.initiate({
    sender: player, botName: bot && bot.username, ready: Boolean(ready && !shuttingDown),
    context: getLiveConversationContext()
  }),
  // Any online player may initiate ordinary social tools; Owner auth is only for raw server commands.
  isInitiatorAuthorized: username => Boolean(getCurrentOnlinePlayer(username)),
  generateOutreach: player => playerConversation.initiateContact({
    sender: player, botName: bot && bot.username, ready: Boolean(ready && !shuttingDown),
    context: getLiveConversationContext()
  }),
  getCandidates: () => Object.values(bot && bot.players || {})
    .map(player => player && player.username)
    .filter(name => /^[A-Za-z0-9_]{1,16}$/u.test(name || '') &&
      name.toLowerCase() !== String(bot && bot.username || '').toLowerCase()),
  send: (player, reply, onConfirmed) => {
    if (playerAnalyzerFocus.isEnabled() || !ready || shuttingDown || !bot || !bot.players || !bot.players[player] || agentConfig.chatMode !== 'ai') return false;
    const queued = sendChat(`@${player} ${reply}`, null, null, onConfirmed, { cooldownKey: player });
    if (queued) {
      diagnostic('social', 'info', 'PROACTIVE_SOCIAL_MESSAGE_QUEUED', {});
      log('CHAT', 'Proactive social message queued locally; server delivery is not confirmed.');
    }
    return queued;
  },
  onError: () => log('WARN', 'Proactive social greeting failed; inspect social-memory diagnostics.')
});
const playerAnalyzerFocus = createPlayerAnalyzerFocus({
  getAgent: () => agent,
  getInitiative: () => socialInitiative,
  canResumeAgent: () => !shuttingDown && !emergencyLocks.ai && !emergencyLocks.actions && !emergencyLocks.movement &&
    (agent && agent.snapshot().mode === 'default' || aiGenerationAvailable())
});
const lastAgentEvents = new Map();
const worldModel = createWorldModel();
const experienceMemory = createExperienceMemory({
  filePath: path.resolve(process.cwd(), 'data/agent-memory', scopeForServer(host, port), 'experiences.jsonl'),
  maxRecords: 2048,
  maxBytes: 2 * 1024 * 1024
});
const experienceMemoryReady = experienceMemory.initialize().then(status => {
  const restored = worldModel.seedRegions(experienceMemory.knownRegions());
  log('AGENT', `World model ready; restored ${restored} known regions and ${status.records} experience records.`);
  diagnostic('ai', 'info', 'AGENT_EXPERIENCE_MEMORY_READY', { records: status.records, knownRegions: restored });
  return true;
}).catch(error => {
  diagnostic('ai', 'warn', 'AGENT_EXPERIENCE_MEMORY_UNAVAILABLE', { code: error && error.code || 'EXPERIENCE_MEMORY_ERROR' });
  log('WARN', 'Persistent agent learning is unavailable; autonomous planning will continue with session-only memory.');
  return false;
});
const agentHost = {
    observe() {
      const target = followUsername && bot && bot.players && bot.players[followUsername];
      const targetPosition = target && target.entity && target.entity.position;
      const ownPosition = bot && bot.entity && bot.entity.position;
      const distance = targetPosition && ownPosition
        ? Math.hypot(targetPosition.x - ownPosition.x, targetPosition.y - ownPosition.y, targetPosition.z - ownPosition.z) : null;
      const names = new Set(['stick', 'crafting_table', 'cobblestone', 'wooden_pickaxe', 'wooden_axe', 'wooden_shovel', 'stone_pickaxe', 'stone_axe', 'stone_shovel', ...Object.keys(WOOD_INPUTS), ...WOODS.map(wood => wood + '_planks')]);
      const inventory = {};
      if (bot && bot.inventory && typeof bot.inventory.items === 'function') {
        for (const item of bot.inventory.items()) {
          if (names.has(item.name) && Number.isSafeInteger(item.count) && item.count > 0) inventory[item.name] = (inventory[item.name] || 0) + item.count;
        }
      }
      const onlinePlayers = bot && bot.players ? Object.values(bot.players)
        .filter(player => player && /^[A-Za-z0-9_]{1,16}$/u.test(player.username || '') && player.username !== bot.username)
        .map(player => {
          const position = player.entity && player.entity.position;
          const distance = position && ownPosition
            ? Math.hypot(position.x - ownPosition.x, position.y - ownPosition.y, position.z - ownPosition.z) : null;
          return {
            name: player.username,
            ...(Number.isFinite(distance) ? { distance } : {}),
            ...(position && [position.x, position.y, position.z].every(Number.isFinite)
              ? { position: { x: position.x, y: position.y, z: position.z } } : {})
          };
        })
        .sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity))
.slice(0, 512) : [];
      return {
        inventory,
        onlinePlayerCount: bot && bot.players ? Object.keys(bot.players).length : 0,
        players: onlinePlayers,
        health: bot && bot.health, food: bot && bot.food,
        threatNearby: Boolean(ownPosition && bot && bot.entities && Object.values(bot.entities).some(entity => entity && entity.position && entity.type === 'mob' && Math.hypot(entity.position.x - ownPosition.x, entity.position.y - ownPosition.y, entity.position.z - ownPosition.z) < 12)),
        ready: Boolean(ready && bot && followMovements && isMovementReady() && !shuttingDown && !authSession.antibotPaused),
        followTarget: followUsername,
        manualMovement: Boolean((movement && !followUsername) || (gtuiBridge && gtuiBridge.client)),
        follow: { followActive: Boolean(followUsername), targetVisible: Boolean(targetPosition), targetDistance: distance,
          mode: followFlightMode ? 'flight' : 'ground', pathStatus: followLastPathStatus, recentEvents: [] }
      };
    },
    canCraft(item) {
      if (!ready || !bot || !isMovementReady() || bot.currentWindow || !bot.inventory || bot.inventory.selectedItem ||
          !bot.registry || !bot.registry.itemsByName[item] || typeof bot.recipesFor !== 'function') return false;
      try { return bot.recipesFor(bot.registry.itemsByName[item].id, null, 1, null).some(recipe => !recipe.requiresTable); } catch (_) { return false; }
    },
    async craftOne(item, signal) {
      if (signal.aborted || !this.canCraft(item)) throw new Error('Crafting unavailable');
      const currentBot = bot;
      const recipe = currentBot.recipesFor(currentBot.registry.itemsByName[item].id, null, 1, null).find(value => !value.requiresTable);
      if (!recipe || signal.aborted || !isMovementReady() || currentBot !== bot) throw new Error('Crafting unavailable');
      await currentBot.craft(recipe, 1, null);
    },
    follow(target) { followPlayer(target); },
    stop() { stopMovement(); },
    repath(target) {
      const player = bot && bot.players && bot.players[target];
      const entity = player && player.entity;
      if (!isMovementReady() || followFlightMode || followProximityController.paused ||
          !bot || !bot.pathfinder || !entity || !entity.position || followUsername !== target) return false;
      try {
        setDynamicFollowGoal(bot.pathfinder, createFollowGoal(GoalFollow, entity, DEFAULT_FOLLOW_RANGE));
        followLastGoalAt = Date.now();
        followLastPathStatus = 'pending';
        return true;
      } catch (_) { return false; }
    }
  };
const resourceHost = createResourceHost({ getBot: () => bot, allowWorldChanges: () => agentConfig.allowWorldChanges === true, isSafe: () => Boolean(bot && bot.inventory && !bot.currentWindow && !bot.inventory.selectedItem && !safetyReason(agentHost.observe())) });
const basicAgentObserve = agentHost.observe;
agentHost.observe = () => {
  const state = basicAgentObserve();
  const world = ready && bot && typeof bot.blockAt === 'function' ? resourceHost.observation() : null;
  return { ...state, world, dangerNearby: Boolean(world && world.hazardNearby) };
};
agentHost.findLogs = resourceHost.findLogs;
agentHost.gatherLog = resourceHost.gatherLog;
agentHost.approachStation = resourceHost.approachStation;
const craftingHost = createCraftingHost({ getBot: () => bot, allowWorldChanges: () => agentConfig.allowWorldChanges === true, isSafe: () => Boolean(bot && bot.inventory && !bot.currentWindow && !bot.inventory.selectedItem && !safetyReason(agentHost.observe())) });
Object.assign(agentHost, craftingHost);
agentHost.progressionFeasible = state => {
  if (!state.world || !state.world.dimension) return false;
  if ((state.inventory.wooden_pickaxe || 0) > 0) return agentHost.canEquip('wooden_pickaxe');
  const materialsPossible = Object.entries(state.inventory).some(([name, count]) => count > 0 && (Object.hasOwn(WOOD_INPUTS, name) || name.endsWith('_planks'))) || (agentConfig.allowWorldChanges && agentHost.findLogs().length > 0);
  const stationPossible = Boolean(agentHost.findStation()) || (agentConfig.allowWorldChanges && (state.inventory.crafting_table > 0 || materialsPossible));
  return Boolean(stationPossible && materialsPossible);
};
function onAgentEvent(event) {
    recordAgentEvent(event, diagnostic, { sessionId: connectionSessionId });
    const signature = JSON.stringify(event);
    if (signature === lastAgentEvents.get(event.type)) return;
    lastAgentEvents.set(event.type, signature);
    if (event.type === 'fallback' && agentConfig.provider === 'ollama') {
      log('WARN', 'Ollama advice unavailable or invalid; using the offline policy. Run ai test to check availability and model installation.');
    }
    log('AGENT', signature);
    if (sessionLogger) sessionLogger.write({ kind: 'agent', name: event.type,
      state: bot && bot._client && bot._client.state || 'unknown', detail: event });
  }
function makeAgent(config) {
  const factory = ['auto', 'collect_logs', 'obtain_wooden_pickaxe'].includes(config.goal) ? createAutoAgent : config.craftGoal ? createCraftAgent : createFollowAgent;
  return factory({ config, registry: agentRegistry, requestManager: aiRequestManager,
    host: agentHost, worldModel, experienceMemory, onEvent: onAgentEvent });
}
function switchAgentGoal(value) {
  if (playerAnalyzerFocus.isEnabled()) throw new Error('Agent goal changes are disabled during Player Analyzer Full Focus.');
  if (agent.inventoryBusy && agent.inventoryBusy()) throw new Error('Inventory is busy; wait for the crafting operation to settle.');
  const current = agent.snapshot();
  if (current.mode !== 'default' && !aiGenerationAvailable()) throw new Error('AI is not accepting requests (paused or usage accounting unavailable); run ai resume after checking the ledger.');
  const match = /^craft:(stick|crafting_table):([0-9]+)$/.exec(value);
  const config = { ...agentConfig, mode: current.mode, goal: value === 'none' ? '' : value, target: value.startsWith('follow:') ? value.slice(7) : null, craftGoal: match ? { item: match[1], count: Number(match[2]) } : null };
  agent.shutdown();
  agent = makeAgent(config);
  if (current.paused) agent.pause();
  agent.start();
}
agent = makeAgent(agentConfig);
if (terminalUiEnabled) screen.on('resize', layoutPanels);
layoutPanels();
input.focus();
showHelp();
void Promise.all([aiManagementInitialization, experienceMemoryReady]).finally(() => {
  if (shuttingDown) return;
  connect();
  agent.start();
});
