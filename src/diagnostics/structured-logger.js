'use strict';

// Default-enabled diagnostics. File I/O and compression are asynchronous;
// callers can never pass raw chat, prompts, credentials or arbitrary objects to disk.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { createArchiver, syncDirectory } = require('./segment-archiver');
const { createOwner, readOwner, closeOwner } = require('./log-ownership');
const { recoverSealed, recoverActive } = require('./segment-recovery');
const { createStorageCoordinator } = require('./storage-coordinator');

const LEVELS = Object.freeze({ TRACE: 0, DEBUG: 1, INFO: 2, WARN: 3, ERROR: 4, FATAL: 5 });
const FILES = Object.freeze({
  system: 'application/system', errors: 'application/errors', performance: 'application/performance',
  connection: 'minecraft/connection', authentication: 'minecraft/authentication', chat: 'minecraft/chat', packets: 'minecraft/packets', players: 'minecraft/players', server: 'minecraft/server', sessions: 'application/sessions', gameplay: 'gameplay/actions', follow: 'gameplay/follow', inventory: 'gameplay/inventory',
  movement: 'gameplay/movement', pathfinding: 'gameplay/pathfinding',
  ai: 'ai/requests', aiResponses: 'ai/responses', provider: 'ai/provider', conversations: 'ai/conversations', usage: 'ai/usage', memory: 'storage/memory', database: 'storage/database',
  mirror: 'storage/json-mirror', recovery: 'storage/recovery',
  dashboard: 'administration/dashboard', configuration: 'administration/configuration', security: 'security'
});
// Positive allowlist: unknown values, including messages and HTTP objects, are
// not serialized. No regular expression can recognize every possible secret.
const NUMBERS = new Set(['durationMs', 'delayMs', 'messageLength', 'pathLength', 'visitedNodes', 'generatedNodes', 'revision', 'pending', 'queuedBytes', 'count', 'httpStatus', 'inputTokens', 'outputTokens', 'distance', 'x', 'y', 'z', 'rssBytes', 'heapUsedBytes', 'eventLoopDelayMs', 'attempt', 'attempts', 'queueDepth', 'activeCount', 'pendingPersistence', 'reservedTokens', 'queueWaitMs', 'failureCount', 'elapsedMs', 'movementSequence', 'inboundCount', 'outboundCount', 'omittedSamples', 'componentNodes', 'movementPacketCount', 'keepalivePacketCount', 'worldPacketCount', 'otherPacketCount', 'cpuUserMicros', 'cpuSystemMicros', 'droppedEvents', 'diskTotalBytes', 'diskFreeBytes', 'diskAvailableBytes', 'diskUsagePercent', 'logStorageBytes', 'logActiveBytes', 'logArchiveBytes', 'logFileCount']);
const BOOLEANS = new Set(['ready', 'handled', 'sent', 'success', 'verified', 'writable', 'replayed', 'storageSampleValid']);
const ENUMS = Object.freeze({
  mode: new Set(['off', 'canned', 'ai', 'ground', 'flight', 'unknown']),
  provider: new Set(['ollama', 'openai-compatible']),
  source: new Set(['player_chat_packet', 'system_chat_roster_resolved']),
  packetType: new Set(['chat', 'system', 'game_info', 'unknown']),
  packetCategory: new Set(['movement', 'keepalive', 'world', 'other']),
  status: new Set(['success', 'partial', 'noPath', 'timeout', 'pending', 'reached', 'failed', 'ready', 'initializing', 'degraded', 'closed', 'synchronized', 'indeterminate']),
  reason: new Set(['unsupported_position', 'unsupported_chat_type', 'invalid_signature', 'invalid_packet_uuid', 'player_chat_unbound_or_unaddressed', 'component_node_limit', 'component_depth_limit', 'formatted_text_too_long', 'invalid_component', 'unsupported_component', 'sender_header_unavailable', 'sender_not_found', 'uuid_missing', 'invalid_uuid', 'invalid_packet_uuid', 'ambiguous_sender', 'mention_missing', 'body_unavailable', 'bot_not_ready', 'unsupported_position', 'unsupported_chat_type', 'invalid_signature', 'invalid_message', 'duplicate_event', 'roster_unavailable', 'self_message', 'cooldown', 'already_pending', 'provider_unavailable', 'profile_unavailable', 'invalid_provider_response', 'provider_error', 'cancelled_or_timeout', 'cancelled_or_stale', 'stale_identity', 'invalid_request', 'not_addressed', 'unbound', 'privacy', 'irrelevant', 'unavailable', 'cancelled', 'validation', 'timeout', 'connection_end', 'kicked', 'error', 'manual', 'shutdown', 'admission_paused', 'queue_full', 'budget', 'ledger', 'context', 'rate_limit', 'provider_error', 'queue_timeout', 'request_timeout']),
  category: new Set(['public', 'system', 'unknown', 'operator', 'interactive_chat', 'agent_decision', 'background', 'maintenance']),
  kind: new Set(['message', 'command', 'preview']),
  usageSource: new Set(['provider_reported', 'tokenizer_exact', 'estimated', 'unknown']),
  state: new Set(['ready', 'initializing', 'degraded', 'failed', 'closing', 'closed', 'new', 'fully_synchronized', 'database_committed_json_pending', 'indeterminate', 'queued', 'running', 'succeeded', 'cancelled', 'timed_out', 'rejected', 'open', 'half_open', 'paused'])
});
const ID = /^[a-f0-9]{32}$/u;
const STACK_FILES = new Set(['connect.js', 'provider-registry.js', 'player-conversation.js', 'request-manager.js', 'token-manager.js', 'usage-ledger.js', 'usage-ledger-worker.js', 'async-memory-store.js', 'sqlite-client.js', 'sqlite-worker.js', 'structured-logger.js', 'memory-commands.js']);
const ERROR_CODES = new Set(['EACCES', 'EPERM', 'ENOENT', 'EEXIST', 'ENOSPC', 'EIO', 'EBUSY', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'MEMORY_LOCKED', 'MEMORY_CORRUPT', 'MEMORY_QUEUE_FULL', 'MEMORY_DB_INDETERMINATE', 'MEMORY_DB_WRITE_FAILED', 'MEMORY_DURABILITY_UNKNOWN', 'MEMORY_CLOSE_TIMEOUT', 'MEMORY_INIT_FAILED', 'MEMORY_WRITE_FAILED', 'MEMORY_SYNC_FAILED', 'MEMORY_RENAME_FAILED', 'MEMORY_DB_INIT_FAILED', 'MEMORY_DB_INVALID', 'MEMORY_DB_SCHEMA', 'MEMORY_DB_EXISTS', 'MEMORY_DB_BUSY', 'MEMORY_DB_CLOSED', 'MEMORY_DB_CORRUPT', 'MEMORY_DB_CONFLICT', 'AI_CANCELLED', 'AI_QUEUE_FULL', 'AI_ADMISSION_PAUSED', 'AI_QUEUE_TIMEOUT', 'AI_REQUEST_TIMEOUT', 'AI_SHUTDOWN_TIMEOUT', 'AI_MODEL_LIMITS_REQUIRED', 'AI_CONTEXT_LIMIT', 'AI_OUTPUT_LIMIT', 'AI_BUDGET_EXCEEDED', 'AI_LEDGER_UNAVAILABLE', 'AI_LEDGER_FAILED', 'AI_LEDGER_FULL', 'AI_LEDGER_LOCKED', 'AI_LEDGER_CORRUPT', 'AI_LEDGER_INDETERMINATE', 'AI_LEDGER_CONFLICT', 'AI_LEDGER_INVALID', 'AI_LEDGER_FILE_UNSAFE', 'AI_LEDGER_FILE_PERMISSIONS', 'AI_LEDGER_FILE_REPLACED', 'AI_LEDGER_SIDECAR_WITHOUT_FILE', 'AI_LEDGER_EMPTY_WITH_SIDECARS', 'AI_LEDGER_EMPTY_RECOVERY_FAILED', 'AI_LEDGER_MISSING', 'AI_LEDGER_SCHEMA', 'AI_LEDGER_TIMEOUT', 'AI_LEDGER_CLOSED', 'AI_RATE_LIMIT_TIMEOUT', 'AI_RATE_LIMIT_REQUEST_TOO_LARGE', 'AI_USAGE_UNSETTLED', 'AI_ACCOUNTING_FULL', 'AI_RESERVATION_MISSING', 'AI_INVALID_REQUEST', 'AI_CLOCK_INVALID', 'AI_DUPLICATE_REQUEST', 'AI_PROVIDER_TOOLS_UNSUPPORTED']);
const FAILURE_CODES = new Set(['ERR_LOG_IO', 'LOG_UNSAFE_DIRECTORY', 'LOG_UNSAFE_FILE', 'LOG_EVENT_TOO_LARGE', 'LOG_OWNER_REPLACED', 'LOG_SEGMENT_REPLACED', 'LOG_FLUSH_FAILED', 'LOG_RECOVERY_FAILED', 'COORD_WORKER_FAILED', 'COORD_LEASE_BUSY', 'COORD_CAPACITY_EXCEEDED', 'COORD_IO_ERROR']);
function id() { return crypto.randomBytes(16).toString('hex'); }
// Explicit movement-only schema. Names, commands, chat, exception text and
// arbitrary nested properties are never copied to persistent records.
const MOVEMENT_OBJECTS = new Set(['bot', 'target', 'context', 'pathfinder', 'position', 'velocity', 'bodyYaw', 'headYaw', 'pitch', 'viewForward', 'physicsTurnRates', 'abilities', 'controls', 'geometry', 'velocityHeading', 'targetBearing', 'displacementSincePreviousTick', 'packet', 'previousPosition', 'currentPosition', 'requested', 'current', 'actual', 'goal']);
const MOVEMENT_NUMBERS = new Set(['x', 'y', 'z', 'yaw', 'pitch', 'radians', 'degrees', 'normalizedDegrees', 'headYaw', 'yawSpeed', 'pitchSpeed', 'distance', 'horizontalSpeed', 'entityId', 'targetEntityId', 'flags', 'flyingSpeed', 'walkingSpeed', 'fovModifier', 'teleportId', 'velocityX', 'velocityY', 'velocityZ', 'dX', 'dY', 'dZ', 'headYawDegrees', 'intervalMs', 'displacementSpeed', 'yawRadians', 'yawDegrees', 'yawRateDegreesPerSecond', 'pitchDegrees', 'headYawDegrees', 'bodyToMovementDeltaDegrees', 'bodyToTargetDeltaDegrees', 'correctionDistance', 'requestedDegrees', 'actualDegrees', 'maxYawStep', 'maxPitchStep', 'rangeSq', 'pathLength', 'gameMode']);
const MOVEMENT_BOOLEANS = new Set(['active', 'known', 'mayFly', 'flying', 'invulnerable', 'instantBuild', 'onGround', 'onGroundField', 'groundStateReliable', 'headYawAvailable', 'isInWater', 'isInLava', 'isInWeb', 'isCollidedHorizontally', 'isCollidedVertically', 'forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak', 'sprinting', 'unavailable', 'localFlying', 'serverReportedFlying', 'limited', 'forceRequested', 'forceApplied']);
const MOVEMENT_ENUM = new Set(['survival', 'creative', 'adventure', 'spectator', 'unknown', 'play', 'configuration', 'success', 'partial', 'noPath', 'timeout', 'pending', 'reached', 'ground_pathfinding', 'flight', 'position', 'position_look', 'look', 'flying', 'entity_action', 'entity_head_rotation', 'entity_move_look', 'rel_entity_move', 'entity_teleport', 'entity_look', 'follow_stopped', 'destroyed', 'restarted', 'test_complete', 'test']);
function safeMovementDetail(value) {
  let nodes = 0; const seen = new Set();
  function visit(obj, depth) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || depth > 7 || ++nodes > 160 || seen.has(obj)) return undefined;
    const proto = Object.getPrototypeOf(obj); if (proto !== Object.prototype && proto !== null) return undefined;
    seen.add(obj); const out = {};
    for (const key of Object.keys(obj).slice(0, 80)) {
      const v = obj[key];
      if ((MOVEMENT_NUMBERS.has(key) || MOVEMENT_BOOLEANS.has(key)) && v === null) out[key] = null;
      else if (MOVEMENT_NUMBERS.has(key) && typeof v === 'number' && Number.isFinite(v)) out[key] = v;
      else if (MOVEMENT_BOOLEANS.has(key) && typeof v === 'boolean') out[key] = v;
      else if (['mode', 'status', 'state', 'name', 'reason', 'gameMode'].includes(key) && typeof v === 'string' && MOVEMENT_ENUM.has(v)) out[key] = v;
      else if (MOVEMENT_OBJECTS.has(key)) { const child = visit(v, depth + 1); if (child !== undefined) out[key] = child; }
    }
    seen.delete(obj); return out;
  }
  return visit(value, 0) || {};
}
function safeContext(input, subsystem) {
  const result = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return result;
  for (const key of Object.keys(input).slice(0, 64)) {
    let value;
    try { value = input[key]; } catch (_) { continue; }
    if (NUMBERS.has(key) && typeof value === 'number' && Number.isFinite(value)) result[key] = value;
    else if (BOOLEANS.has(key) && typeof value === 'boolean') result[key] = value;
    else if (Object.hasOwn(ENUMS, key) && ENUMS[key].has(value)) result[key] = value;
  }
  if (subsystem === 'movement' && input.movement && typeof input.movement === 'object') result.movement = safeMovementDetail(input.movement);
  return result;
}
function safeError(error) {
  if (!error || typeof error !== 'object') return null;
  const safeCode = typeof error.code === 'string' && (ERROR_CODES.has(error.code) || FAILURE_CODES.has(error.code)) ? error.code : null;
  const name = ['Error', 'TypeError', 'RangeError', 'AbortError', 'SyntaxError'].includes(error.name) ? error.name : 'Error';
  // Exception messages can contain response bodies, credentials, or raw chat.
  // Do not attempt to preserve them with incomplete regex-based redaction.
  const frames = typeof error.stack === 'string' ? error.stack.split('\n').slice(1, 9).map(line => {
    const match = /^\s*at\s+(?:[A-Za-z0-9_$.<>]+\s+\()?([^\s():]+\.(?:js|cjs|mjs)):(\d+):(\d+)\)?$/u.exec(line);
    return match && STACK_FILES.has(path.basename(match[1])) ? `${path.basename(match[1])}:${match[2]}:${match[3]}` : null;
  }).filter(Boolean) : [];
  const providerErrorType = typeof error.providerErrorType === 'string' && /^[A-Za-z0-9_.-]{1,80}$/u.test(error.providerErrorType) ? error.providerErrorType : null;
  const providerErrorCode = typeof error.providerErrorCode === 'string' && /^[A-Za-z0-9_.-]{1,80}$/u.test(error.providerErrorCode) ? error.providerErrorCode : null;
  const providerErrorParam = ['model', 'messages', 'temperature', 'max_tokens', 'max_completion_tokens', 'response_format', 'reasoning_effort', 'include_reasoning'].includes(error.providerErrorParam) ? error.providerErrorParam : null;
  const providerRequestId = typeof error.providerRequestId === 'string' && /^[A-Za-z0-9_.-]{1,80}$/u.test(error.providerRequestId) ? error.providerRequestId : null;
  const providerToolFailureReason = ['invalid_arguments_json', 'unknown_tool', 'missing_tool_call', 'arguments_schema_mismatch', 'tool_call_rejected'].includes(error.providerToolFailureReason) ? error.providerToolFailureReason : null;
  return { name, code: safeCode, message: '[redacted]', stack: frames,
    ...(providerErrorType ? { providerErrorType } : {}),
    ...(providerErrorCode ? { providerErrorCode } : {}),
    ...(providerErrorParam ? { providerErrorParam } : {}),
    ...(providerRequestId ? { providerRequestId } : {}),
    ...(providerToolFailureReason ? { providerToolFailureReason } : {}) };
}
async function secureDirectory(directory) {
  const root = path.parse(directory).root;
  let current = root;
  for (const segment of directory.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    try { await fsp.mkdir(current, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const st = await fsp.lstat(current);
    if (!st.isDirectory() || st.isSymbolicLink()) throw Object.assign(new Error('unsafe directory'), { code: 'LOG_UNSAFE_DIRECTORY' });
  }
  const st = await fsp.lstat(directory);
  if ((st.mode & 0o077) !== 0) throw Object.assign(new Error('unsafe directory permissions'), { code: 'LOG_UNSAFE_DIRECTORY' });
}
function createStructuredLogger(options = {}) {
  const directory = path.resolve(options.directory || process.env.FILBOT_LOG_ROOT || process.env.FILBOT_STRUCTURED_LOG_DIR || './logs');
  const applicationId = id(), contextStore = new AsyncLocalStorage();
  const maxEvents = options.maxEvents ?? 128, maxBytes = options.maxBytes ?? 256 * 1024;
  const maxFileBytes = options.maxFileBytes ?? 20 * 1024 * 1024, maxFileEvents = options.maxFileEvents ?? 10000, retentionDays = options.retentionDays ?? 14;
  const defaultLevel = options.defaultLevel || 'INFO', configured = options.subsystems || {};
  const faultHook = typeof options.faultHook === 'function' ? options.faultHook : () => {};
  const coordinatorFactory = options.coordinatorFactory || createStorageCoordinator;
  if (typeof coordinatorFactory !== 'function') throw TypeError('Invalid storage coordinator factory');
  const now = options.now || Date.now, retentionIntervalMs = options.retentionIntervalMs ?? 6 * 60 * 60 * 1000;
  if (!Number.isInteger(maxEvents) || maxEvents < 1 || maxEvents > 4096 || !Number.isInteger(maxBytes) || maxBytes < 1024 || maxBytes > 4 * 1024 * 1024 ||
      !Number.isInteger(maxFileBytes) || maxFileBytes < 1024 || maxFileBytes > 100 * 1024 * 1024 || !Number.isInteger(maxFileEvents) || maxFileEvents < 1 || maxFileEvents > 100000 || !Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365 ||
      typeof now !== 'function' || !Number.isInteger(retentionIntervalMs) || retentionIntervalMs < 10 || retentionIntervalMs > 7 * 86400000 ||
      !Object.hasOwn(LEVELS, defaultLevel) || !configured || typeof configured !== 'object' || Object.keys(configured).some(k => !Object.hasOwn(FILES, k) || !Object.hasOwn(LEVELS, configured[k]))) throw TypeError('Invalid structured logger configuration');
  // Until all writers and recovery stages share an atomic, crash-safe reservation
  // protocol, accepting a configured quota would silently violate it. Refuse
  // startup before creating any ownership or recovery artifacts instead.
  const budgetValues = [options.maxTotalBytes ?? 0, options.reservedFreeBytes ?? 0,
    process.env.FILBOT_LOG_MAX_TOTAL_BYTES || '0', process.env.FILBOT_LOG_RESERVED_FREE_BYTES || '0'];
  if (budgetValues.some(value => !/^[0-9]+$/u.test(String(value)) || !Number.isSafeInteger(Number(value)))) throw TypeError('Invalid log budget');
  if (budgetValues.some(value => Number(value) !== 0)) {
    const error = new Error('Configured log budget cannot be enforced safely; logging startup refused');
    error.code = 'LOG_BUDGET_UNSUPPORTED'; throw error;
  }
  let closing = false, closed = false, sequence = 0;
  const streams = new Map();
  let coordinator = null, writerLease = false;
  const failures = [];
  const failureCounts = new Map();
  let totalFailures = 0;
  const archiver = createArchiver({ concurrency: options.compressionConcurrency ?? 1, maxPending: options.compressionQueueSize ?? 64 });
  const retentionStatus = { runs: 0, removed: 0, removedBytes: 0, error: null, lastRun: null };
  let retentionTask = null;
  const recoveryStatus = { state: 'starting', leaseAcquired: false, recovered: 0, activeOwners: 0, failed: 0, backlog: 0, quarantined: 0, inspectionRequired: 0, error: null };
  const ownerDirectory = path.join(directory, '.owners');
  const writerLeaseName = 'logger_' + applicationId;
  const ownerReady = (async () => {
    await secureDirectory(directory); await secureDirectory(ownerDirectory);
    coordinator = coordinatorFactory(directory);
    await coordinator.ready;
    await coordinator.reconcile();
    await coordinator.acquire(writerLeaseName, 'writer');
    writerLease = true;
    const ownership = await createOwner(ownerDirectory, applicationId);
    return { ownership, coordinator };
  })();
  function reportFailure({ subsystem, operation, target, error, phase, reservationAcquired = false, retryAttempted = false }) {
    const name = ['Error', 'TypeError', 'RangeError', 'AbortError', 'SyntaxError'].includes(error && error.name) ? error.name : 'Error';
    const rawCode = error && typeof error.code === 'string' ? error.code : '';
    const code = /^[A-Z][A-Z0-9_]{0,63}$/u.test(rawCode) ? rawCode : 'ERR_LOG_IO';
    const cause = error && (error.cause || error);
    const causeClass = ['Error', 'TypeError', 'RangeError', 'AbortError', 'SyntaxError'].includes(cause && (cause.storageErrorClass || cause.name)) ? (cause.storageErrorClass || cause.name) : null;
    const rawCauseCode = cause && (cause.storageErrorCode || cause.code);
    const causeCode = typeof rawCauseCode === 'string' && /^[A-Z0-9_]{1,64}$/u.test(rawCauseCode) ? rawCauseCode : null;
    const targetPath = path.isAbsolute(target) ? (path.relative(directory, target) || '.') : String(target);
    const item = { subsystem, operation, target: targetPath, errorClass: name, errorCode: code, causeClass, causeCode, phase, reservationAcquired, retryAttempted, at: new Date().toISOString() };
    totalFailures++;
    failures.push(item);
    if (failures.length > 256) failures.shift();
    const key = `${subsystem}|${operation}|${target}|${name}|${code}|${phase}`;
    const count = (failureCounts.get(key) || 0) + 1;
    failureCounts.set(key, count);
    // Keep fallback output bounded per failure class while retaining the last
    // 256 exact safe observations in status for operator inspection.
    if ((count === 1 || count === 10 || count % 100 === 0) && !process.stderr.isTTY) {
      // Blessed owns the terminal when stderr is a TTY. Writing directly here
      // corrupts its screen buffer; interactive callers surface logger health
      // in the dashboard status panel instead.
      try { process.stderr.write(`[structured-log] ERROR subsystem=${subsystem} operation=${operation} target=${targetPath} error=${name} code=${code}${causeCode ? ` cause=${causeClass}:${causeCode}` : ''} phase=${phase} reservation=${reservationAcquired ? 'acquired' : 'none'} retry=${retryAttempted ? 'yes' : 'no'} occurrences=${count}\n`); } catch (_) {}
    }
    return item;
  }
  const recoveryTask = ownerReady.then(async ({ coordinator: storage }) => {
    recoveryStatus.state = 'running';
    await storage.acquire('admin_recovery', 'recovery');
    recoveryStatus.leaseAcquired = true;
    try {
      await recoverActive({ directory, files: FILES, ownerDirectory, archiver, status: recoveryStatus, faultHook });
      await recoverSealed({ directory, files: FILES, ownerDirectory, archiver, status: recoveryStatus, faultHook });
      recoveryStatus.state = recoveryStatus.inspectionRequired || recoveryStatus.failed || recoveryStatus.backlog ? 'inspection_required' : 'ready';
    } finally { await storage.releaseLease('admin_recovery'); recoveryStatus.leaseAcquired = false; }
  }).catch(error => {
    recoveryStatus.state = 'failed';
    recoveryStatus.error = reportFailure({ subsystem: 'recovery', operation: 'recover', target: directory, error, phase: 'recovery' });
    const reported = new Error('Structured log recovery failed'); reported.code = 'LOG_RECOVERY_FAILED'; reported.cause = error; throw reported;
  });
  // Keep the rejection observable to append/flush/close without allowing an
  // early startup failure to become an unhandled rejection.
  void recoveryTask.catch(() => {});
  function fallback(level, subsystem, event) {
    if (LEVELS[level] >= LEVELS.ERROR) { try { process.stderr.write(`[structured-log] ${level} ${subsystem} ${event} not persisted\n`); } catch (_) {} }
  }
  function stateFor(name) {
    if (!streams.has(name)) {
      const segmentId = id();
      const file = path.join(directory, FILES[name], name + '-' + applicationId + '-' + segmentId + '.jsonl');
      streams.set(name, { name, file, segmentId, hash: crypto.createHash('sha256'), createdAt: null, firstSequence: null, lastSequence: null, compressionError: null, identity: null, reservationId: null, accepted: 0, rejected: 0, written: 0, synchronized: 0, syncFailures: 0, degraded: false, durabilityEvents: [], lastWrittenSequence: 0, failedAccepted: 0, reportedFailures: 0, queue: [], bytes: 0, dropped: 0, writing: false, task: null, error: null, lastWrite: null, rotations: 0, level: configured[name] || defaultLevel, size: 0, fileEvents: 0, day: null, lastTimestampMs: 0 });
    }
    return streams.get(name);
  }
  // Bounded, process-local per-sequence observations complement monotonic
  // counters. Once evicted from this window an individual state is unknown.
  function noteDurability(s, sequence, state) {
    const entry = s.durabilityEvents.find(item => item.sequence === sequence);
    if (entry) entry.state = state;
    else { s.durabilityEvents.push({ sequence, state }); if (s.durabilityEvents.length > 256) s.durabilityEvents.shift(); }
  }
  function markSynchronized(s, through) {
    for (const item of s.durabilityEvents) if (item.sequence <= through && ['written', 'sync_uncertain'].includes(item.state)) item.state = 'synchronized';
  }
  async function seal(s) {
    const active = s.file, activeDir = path.dirname(active);
    const archiveDir = path.join(directory, 'archive', FILES[s.name]);
    await secureDirectory(archiveDir);
    faultHook('before_seal_sync');
    const source = await fsp.open(active, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const st = await source.stat();
    if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) || st.size !== s.size || !s.identity || st.dev !== s.identity.dev || st.ino !== s.identity.ino) throw Object.assign(Error('unsafe active segment'), { code: 'LOG_UNSAFE_FILE' });
      await source.sync(); await syncDirectory(activeDir); s.synchronized = s.written; markSynchronized(s, s.lastWrittenSequence);
    } finally { await source.close(); }
    faultHook('after_seal_sync');
    const sealed = path.join(archiveDir, `${s.name}-v1-${Date.now()}-${s.segmentId}.jsonl`);
    const meta = { segmentId: s.segmentId, applicationId, subsystem: FILES[s.name].replaceAll('/', '.'), formatVersion: 1,
      createdAt: s.createdAt, sealedAt: new Date(now()).toISOString(), firstSequence: s.firstSequence, lastSequence: s.lastSequence,
      eventCount: s.fileEvents, uncompressedBytes: s.size, sha256: s.hash.copy().digest('hex'), state: 'SEALED' };
    const metadataFile = sealed + '.meta.json';
    const mh = await fsp.open(metadataFile, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { await mh.writeFile(JSON.stringify(meta) + '\n'); await mh.sync(); } finally { await mh.close(); }
    await syncDirectory(archiveDir); faultHook('after_sealed_metadata');
    // Link refuses collisions; the original remains intact until publication.
    await fsp.link(active, sealed); await syncDirectory(archiveDir); faultHook('after_sealed_publication');
    if (s.reservationId) {
      const { coordinator: storage } = await ownerReady;
      await storage.complete(s.reservationId);
      await storage.commit(s.reservationId, s.size);
      s.reservationId = null;
    }
    await fsp.unlink(active); await syncDirectory(activeDir); faultHook('before_new_active');
    s.segmentId = id(); s.file = path.join(activeDir, `${s.name}-${applicationId}-${s.segmentId}.jsonl`);
    faultHook('after_new_active');
    s.hash = crypto.createHash('sha256'); s.identity = null; s.size = 0; s.fileEvents = 0; s.createdAt = null; s.firstSequence = null; s.lastSequence = null; s.rotations++;
    const archive = sealed + '.gz';
    const job = archiver.enqueue({ source: sealed, archive, metadata: meta, faultHook }, error => { s.compressionError = 'COMPRESSION_FAILED'; reportFailure({ subsystem: s.name, operation: 'compress', target: archive, error: error || Error('compression failed'), phase: 'background' }); });
    if (!job) { s.compressionError = 'COMPRESSION_QUEUE_FULL'; reportFailure({ subsystem: s.name, operation: 'enqueue_compression', target: archive, error: Object.assign(Error('compression queue full'), { code: 'LOG_COMPRESSION_QUEUE_FULL' }), phase: 'background' }); }
  }
  async function append(s, item) {
    const { ownership, coordinator: storage } = await ownerReady;
    await recoveryTask;
    const observedOwner = await readOwner(ownership.file, applicationId);
    if (observedOwner.dev !== ownership.dev || observedOwner.ino !== ownership.ino || ['token', 'hostname', 'pid', 'boot', 'startTicks'].some(key => observedOwner.owner[key] !== ownership.owner[key])) throw Error('LOG_OWNER_REPLACED');
    await secureDirectory(directory); await secureDirectory(path.dirname(s.file));
    let line = JSON.stringify({ ...item.record, segmentId: s.segmentId }) + '\n';
    const bytes = Buffer.byteLength(line), day = item.timestamp.slice(0, 10);
    if (bytes > maxFileBytes) throw Object.assign(new Error('log event exceeds file limit'), { code: 'LOG_EVENT_TOO_LARGE' });
    if (s.size && (s.size + bytes > maxFileBytes || s.fileEvents >= maxFileEvents || (s.day && s.day !== day))) {
      await seal(s); line = JSON.stringify({ ...item.record, segmentId: s.segmentId }) + '\n';
    }
    if (!s.reservationId) {
      const reservation = await storage.reserve(maxFileBytes, 'log_segment');
      await storage.start(reservation.id);
      s.reservationId = reservation.id;
    }
    const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW | (s.identity ? 0 : fs.constants.O_CREAT | fs.constants.O_EXCL);
    const handle = await fsp.open(s.file, flags, 0o600);
    try {
      const st = await handle.stat();
      if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) || st.size !== s.size || (s.identity && (st.dev !== s.identity.dev || st.ino !== s.identity.ino))) throw Object.assign(Error('unsafe log file'), { code: 'LOG_UNSAFE_FILE' });
      s.identity ||= { dev: st.dev, ino: st.ino };
      await handle.writeFile(line); s.written++; s.hash.update(line); s.size += Buffer.byteLength(line); s.fileEvents++;
      s.createdAt ||= item.timestamp; s.firstSequence ??= item.record.sequence; s.lastSequence = item.record.sequence;
      s.day = day; s.lastWrite = new Date().toISOString();
    } finally { await handle.close(); }
  }
  function schedule(s) {
    if (s.writing) return;
    s.writing = true;
    s.task = (async () => {
      while (s.queue.length) {
        const item = s.queue.shift(); s.bytes -= item.bytes;
        try { await append(s, item); s.lastWrittenSequence = item.record.sequence; noteDurability(s, item.record.sequence, 'written'); s.error = null; }
        catch (error) {
      const failure = reportFailure({ subsystem: s.name, operation: s.identity ? 'append_or_rotate' : 'create_or_append', target: s.file, error, phase: recoveryStatus.state, reservationAcquired: Boolean(s.reservationId) });
          s.lastFailure = failure;
          s.error = failure.errorCode; s.degraded = true; s.failedAccepted++; noteDurability(s, item.record.sequence, 'lost_or_uncertain'); s.dropped++;
        }
      }
    })().finally(() => { s.writing = false; if (s.queue.length) schedule(s); });
  }
  function write(name, level, event, details = {}, binding = {}) {
    if (!Object.hasOwn(FILES, name) || !Object.hasOwn(LEVELS, level) || typeof event !== 'string' || !/^[A-Z][A-Z0-9_]{1,79}$/u.test(event)) return false;
    const s = stateFor(name);
    if (closed || closing) { s.rejected++; fallback(level, name, event); return false; }
    if (LEVELS[level] < LEVELS[s.level]) { s.rejected++; return false; }
    const trace = contextStore.getStore() || {};
    const timestampMs = Math.max(s.lastTimestampMs, now());
    s.lastTimestampMs = timestampMs;
    const timestamp = new Date(timestampMs).toISOString();
    const record = { timestamp, level, subsystem: FILES[name].replaceAll('/', '.'), event, applicationId, sessionId: ID.test(binding.sessionId || trace.sessionId || '') ? (binding.sessionId || trace.sessionId) : null,
      traceId: ID.test(binding.traceId || trace.traceId || '') ? (binding.traceId || trace.traceId) : null,
      operationId: ID.test(binding.operationId || trace.operationId || '') ? (binding.operationId || trace.operationId) : null,
      sequence: ++sequence, context: safeContext(details, name), error: safeError(details && details.error) };
    const bytes = Buffer.byteLength(JSON.stringify({ ...record, segmentId: '0'.repeat(32) }) + '\n');
    // Preserve a small portion of each queue for errors even during a flood of
    // lower-severity events. Very small queues retain priority eviction only.
    const errorReserveEvents = maxEvents >= 4 ? Math.max(1, Math.min(16, Math.floor(maxEvents / 8))) : 0;
    const errorReserveBytes = maxEvents >= 4 ? Math.min(65536, Math.floor(maxBytes / 8)) : 0;
    const lowPriority = LEVELS[level] < LEVELS.ERROR;
    const eventLimit = lowPriority ? maxEvents - errorReserveEvents : maxEvents;
    const byteLimit = lowPriority ? maxBytes - errorReserveBytes : maxBytes;
    while (s.queue.length >= eventLimit || s.bytes + bytes > byteLimit) {
      const index = s.queue.findIndex(item => LEVELS[item.level] < LEVELS[level]);
      if (index < 0) { s.rejected++; s.dropped++; noteDurability(s, record.sequence, 'rejected'); fallback(level, name, event); return false; }
      const [removed] = s.queue.splice(index, 1); s.bytes -= removed.bytes; s.dropped++; s.failedAccepted++; s.degraded = true; noteDurability(s, removed.record.sequence, 'dropped'); fallback(removed.level, name, removed.event);
    }
    s.queue.push({ record, bytes, timestamp, level, event }); s.bytes += bytes; s.accepted++; noteDurability(s, record.sequence, 'accepted_volatile'); schedule(s); return true;
  }
  function child(name, binding = {}) {
    if (!Object.hasOwn(FILES, name)) throw TypeError('Unknown logging subsystem');
    const result = { child: extra => child(name, { ...binding, ...extra }) };
    for (const level of Object.keys(LEVELS)) result[level.toLowerCase()] = (event, details) => {
      try { return write(name, level, event, details, binding); }
      catch (_) { fallback(level, name, typeof event === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/u.test(event) ? event : 'INVALID_EVENT'); return false; }
    };
    return result;
  }
  async function safeExistingDirectory(dir) {
    const root = path.parse(dir).root; let current = root;
    for (const part of dir.slice(root.length).split(path.sep).filter(Boolean)) {
      current = path.join(current, part);
      let st; try { st = await fsp.lstat(current); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
      if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('unsafe retention directory');
    }
    return true;
  }
  function runRetention() {
    if (retentionTask) return retentionTask;
    retentionTask = (async () => {
      const time = now(); if (!Number.isFinite(time)) throw Error('invalid clock');
      const cutoff = time - retentionDays * 86400000;
      for (const [name, subpath] of Object.entries(FILES)) {
        const folder = path.join(directory, 'archive', subpath);
        if (!await safeExistingDirectory(folder)) continue;
        // Conditional unlink by inode is unavailable. Even after validation a
        // pathname can be replaced, so retain expired archives for inspection.
        // Offline cleanup reports bounded, deterministic decisions instead.
        // A found directory needs no mutation or unbounded directory listing.
      }
      retentionStatus.runs++; retentionStatus.lastRun = new Date(time).toISOString(); retentionStatus.error = null;
    })().catch(error => { retentionStatus.error = 'RETENTION_FAILED'; reportFailure({ subsystem: 'system', operation: 'retention', target: directory, error, phase: 'maintenance' }); })
      .finally(() => { retentionTask = null; });
    return retentionTask;
  }
  // Retention does not create directories and never scans legacy archive paths.
  void runRetention();
  const retentionTimer = setInterval(() => { void runRetention(); }, retentionIntervalMs);
  retentionTimer.unref();
  function status() {
    return { applicationId, closing, closed, recovery: { ...recoveryStatus }, storage: { coordinator: closed ? 'closed' : coordinator ? 'ready' : 'not_started', writerLeaseAcquired: writerLease, reservationCount: [...streams.values()].filter(s => s.reservationId).length }, failures: { total: totalFailures, recent: failures.map(item => ({ ...item })) }, compression: archiver.status(), retention: { ...retentionStatus }, subsystems: Object.fromEntries([...streams].map(([name, s]) => [name, { level: s.level, file: s.file, reservationAcquired: Boolean(s.reservationId), queued: s.queue.length, queuedBytes: s.bytes, dropped: s.dropped, durability: { accepted: s.accepted, rejected: s.rejected, written: s.written, synchronized: s.synchronized, lostOrUncertain: s.failedAccepted, syncFailures: s.syncFailures, volatile: Math.max(0, s.accepted - s.written - s.failedAccepted), degraded: s.degraded, recent: s.durabilityEvents.map(item => ({ ...item })) }, failedAccepted: s.failedAccepted, lastWrite: s.lastWrite, lastFailure: s.lastFailure || null, error: s.error, compressionError: s.compressionError, segmentId: s.segmentId, rotations: s.rotations }])) };
  }
  // `true` from a producer means queued, not durable. This explicit barrier
  // drains queued work, checks for lost accepted events, and syncs each active
  // file plus its parent directory. It reports rather than hiding failures.
  async function flush() {
    while ([...streams.values()].some(s => s.writing || s.queue.length)) await Promise.all([...streams.values()].map(s => s.task).filter(Boolean));
    const errors = [];
    for (const s of streams.values()) {
      if (s.identity && s.size) {
        let h;
        try {
          const ready = await ownerReady, owner = ready.ownership, observed = await readOwner(owner.file, applicationId);
          if (observed.dev !== owner.dev || observed.ino !== owner.ino || ['token', 'hostname', 'pid', 'boot', 'startTicks'].some(k => observed.owner[k] !== owner.owner[k])) throw Error('LOG_OWNER_REPLACED');
          const file = s.file, expected = s.identity, writtenBeforeSync = s.written, sequenceBeforeSync = s.lastWrittenSequence;
          h = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
          const st = await h.stat();
          if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) || st.dev !== expected.dev || st.ino !== expected.ino || st.size !== s.size) throw Error('LOG_SEGMENT_REPLACED');
          faultHook('before_active_fsync'); await h.sync(); await syncDirectory(path.dirname(file)); s.synchronized = Math.max(s.synchronized, writtenBeforeSync); markSynchronized(s, sequenceBeforeSync);
        } catch (error) { s.syncFailures++; s.degraded = true; const failure = reportFailure({ subsystem: s.name, operation: 'sync', target: s.file, error, phase: 'shutdown', reservationAcquired: Boolean(s.reservationId) }); s.lastFailure = failure; s.error = 'SYNC_FAILED'; for (const item of s.durabilityEvents) if (item.state === 'written') item.state = 'sync_uncertain'; errors.push(s.name); }
        finally { if (h) await h.close(); }
      }
      if (s.failedAccepted > s.reportedFailures) { errors.push(s.name); s.reportedFailures = s.failedAccepted; }
    }
    if (errors.length) { const error = new Error('Logging flush failed'); error.code = 'LOG_FLUSH_FAILED'; throw error; }
  }
  async function close({ timeoutMs = 5000 } = {}) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw TypeError('Invalid logger timeout');
    closing = true;
    clearInterval(retentionTimer);
    let timer, closeError = null;
    try {
      await Promise.race([(async () => {
        await flush(); await recoveryTask;
        const { coordinator: storage } = await ownerReady;
        for (const s of streams.values()) {
          if (!s.reservationId) continue;
          if (s.syncFailures || s.error) await storage.fail(s.reservationId);
          else { await storage.complete(s.reservationId); await storage.commit(s.reservationId, s.size); }
          s.reservationId = null;
        }
        await Promise.all([archiver.flush(), retentionTask]);
      })(), new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('Logging shutdown timed out'), { code: 'ETIMEDOUT' })), timeoutMs); })]);
    } catch (error) { closeError = error; }
    finally {
      clearTimeout(timer);
      const ready = await ownerReady.catch(() => null);
      if (ready) {
        for (const s of streams.values()) {
          if (!s.reservationId) continue;
          try { await ready.coordinator.fail(s.reservationId); s.reservationId = null; }
          catch (error) { closeError ||= error; reportFailure({ subsystem: s.name, operation: 'fail_reservation', target: s.file, error, phase: 'shutdown', reservationAcquired: true }); }
        }
        try { await closeOwner(ready.ownership); }
        catch (error) { closeError ||= error; reportFailure({ subsystem: 'system', operation: 'close_owner', target: ready.ownership.file, error, phase: 'shutdown' }); }
        try { await ready.ownership.handle.close(); } catch (error) { closeError ||= error; }
        if (writerLease) {
          try { await ready.coordinator.releaseLease(writerLeaseName); writerLease = false; }
          catch (error) { closeError ||= error; reportFailure({ subsystem: 'system', operation: 'release_writer_lease', target: path.join(directory, '.storage-coordinator'), error, phase: 'shutdown' }); }
        }
      }
      if (coordinator) {
        try { await coordinator.close(); }
        catch (error) { closeError ||= error; reportFailure({ subsystem: 'system', operation: 'close_coordinator', target: path.join(directory, '.storage-coordinator', 'state.sqlite'), error, phase: 'shutdown' }); }
      }
      closed = true;
    }
    if (closeError) throw closeError;
  }
  function withTrace(fn, binding = {}) {
    const parent = contextStore.getStore() || {};
    return contextStore.run({ ...parent, ...binding, traceId: binding.traceId || parent.traceId || id(), operationId: binding.operationId || parent.operationId || id() }, fn);
  }
  function setLevel(name, level) { if (!Object.hasOwn(FILES, name) || !Object.hasOwn(LEVELS, level)) throw TypeError('Invalid logging level'); stateFor(name).level = level; }
  const api = { applicationId, child, withTrace, flush, close, status, setLevel, runRetention, newId: id };
  for (const name of Object.keys(FILES)) api[name] = child(name);
  return api;
}
module.exports = { createStructuredLogger, safeContext, safeError, LEVELS, FILES };
