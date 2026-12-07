'use strict';

// Default-enabled diagnostics. File I/O and compression are asynchronous;
// callers can never pass raw chat, prompts, credentials or arbitrary objects to disk.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { createArchiver, syncDirectory, readMetadata, sameMetadata } = require('./segment-archiver');
const { createOwner, readOwner, closeOwner } = require('./log-ownership');
const { verifySegment } = require('./segment-integrity');
const { recoverSealed, recoverActive } = require('./segment-recovery');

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
  reason: new Set(['component_node_limit', 'component_depth_limit', 'formatted_text_too_long', 'invalid_component', 'unsupported_component', 'sender_header_unavailable', 'sender_not_found', 'uuid_missing', 'invalid_uuid', 'invalid_packet_uuid', 'ambiguous_sender', 'mention_missing', 'body_unavailable', 'bot_not_ready', 'unsupported_position', 'unsupported_chat_type', 'invalid_signature', 'invalid_message', 'duplicate_event', 'roster_unavailable', 'self_message', 'cooldown', 'already_pending', 'provider_unavailable', 'profile_unavailable', 'invalid_provider_response', 'provider_error', 'cancelled_or_timeout', 'cancelled_or_stale', 'stale_identity', 'invalid_request', 'not_addressed', 'unbound', 'privacy', 'irrelevant', 'unavailable', 'cancelled', 'validation', 'timeout', 'connection_end', 'kicked', 'error', 'manual', 'shutdown', 'admission_paused', 'queue_full', 'budget', 'ledger', 'context', 'rate_limit', 'provider_error', 'queue_timeout', 'request_timeout']),
  category: new Set(['public', 'system', 'unknown', 'operator', 'interactive_chat', 'agent_decision', 'background', 'maintenance']),
  usageSource: new Set(['provider_reported', 'tokenizer_exact', 'estimated', 'unknown']),
  state: new Set(['ready', 'initializing', 'degraded', 'failed', 'closing', 'closed', 'new', 'fully_synchronized', 'database_committed_json_pending', 'indeterminate', 'queued', 'running', 'succeeded', 'cancelled', 'timed_out', 'rejected', 'open', 'half_open', 'paused'])
});
const ID = /^[a-f0-9]{32}$/u;
const STACK_FILES = new Set(['connect.js', 'provider-registry.js', 'player-conversation.js', 'request-manager.js', 'token-manager.js', 'usage-ledger.js', 'usage-ledger-worker.js', 'async-memory-store.js', 'sqlite-client.js', 'sqlite-worker.js', 'structured-logger.js', 'memory-commands.js']);
const ERROR_CODES = new Set(['EACCES', 'EPERM', 'ENOENT', 'EEXIST', 'ENOSPC', 'EIO', 'EBUSY', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'MEMORY_LOCKED', 'MEMORY_CORRUPT', 'MEMORY_QUEUE_FULL', 'MEMORY_DB_INDETERMINATE', 'MEMORY_DB_WRITE_FAILED', 'MEMORY_DURABILITY_UNKNOWN', 'MEMORY_CLOSE_TIMEOUT', 'MEMORY_INIT_FAILED', 'MEMORY_WRITE_FAILED', 'MEMORY_SYNC_FAILED', 'MEMORY_RENAME_FAILED', 'MEMORY_DB_INIT_FAILED', 'MEMORY_DB_INVALID', 'MEMORY_DB_SCHEMA', 'MEMORY_DB_EXISTS', 'MEMORY_DB_BUSY', 'MEMORY_DB_CLOSED', 'MEMORY_DB_CORRUPT', 'MEMORY_DB_CONFLICT', 'AI_CANCELLED', 'AI_QUEUE_FULL', 'AI_ADMISSION_PAUSED', 'AI_QUEUE_TIMEOUT', 'AI_REQUEST_TIMEOUT', 'AI_SHUTDOWN_TIMEOUT', 'AI_MODEL_LIMITS_REQUIRED', 'AI_CONTEXT_LIMIT', 'AI_OUTPUT_LIMIT', 'AI_BUDGET_EXCEEDED', 'AI_LEDGER_UNAVAILABLE', 'AI_LEDGER_FAILED', 'AI_LEDGER_FULL', 'AI_LEDGER_LOCKED', 'AI_LEDGER_CORRUPT', 'AI_LEDGER_INDETERMINATE', 'AI_LEDGER_CONFLICT', 'AI_LEDGER_INVALID', 'AI_LEDGER_MISSING', 'AI_LEDGER_SCHEMA', 'AI_LEDGER_TIMEOUT', 'AI_LEDGER_CLOSED', 'AI_RATE_LIMIT_TIMEOUT', 'AI_RATE_LIMIT_REQUEST_TOO_LARGE', 'AI_USAGE_UNSETTLED', 'AI_ACCOUNTING_FULL', 'AI_RESERVATION_MISSING', 'AI_INVALID_REQUEST', 'AI_CLOCK_INVALID', 'AI_DUPLICATE_REQUEST', 'AI_PROVIDER_TOOLS_UNSUPPORTED']);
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
  const safeCode = typeof error.code === 'string' && ERROR_CODES.has(error.code) ? error.code : null;
  const name = ['Error', 'TypeError', 'RangeError', 'AbortError', 'SyntaxError'].includes(error.name) ? error.name : 'Error';
  // Exception messages can contain response bodies, credentials, or raw chat.
  // Do not attempt to preserve them with incomplete regex-based redaction.
  const frames = typeof error.stack === 'string' ? error.stack.split('\n').slice(1, 9).map(line => {
    const match = /^\s*at\s+(?:[A-Za-z0-9_$.<>]+\s+\()?([^\s():]+\.(?:js|cjs|mjs)):(\d+):(\d+)\)?$/u.exec(line);
    return match && STACK_FILES.has(path.basename(match[1])) ? `${path.basename(match[1])}:${match[2]}:${match[3]}` : null;
  }).filter(Boolean) : [];
  return { name, code: safeCode, message: '[redacted]', stack: frames };
}
async function secureDirectory(directory) {
  const root = path.parse(directory).root;
  let current = root;
  for (const segment of directory.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    try { await fsp.mkdir(current, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const st = await fsp.lstat(current);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('unsafe directory');
  }
  const st = await fsp.lstat(directory);
  if ((st.mode & 0o077) !== 0) throw new Error('unsafe directory permissions');
}
function createStructuredLogger(options = {}) {
  const directory = path.resolve(options.directory || process.env.FILBOT_LOG_ROOT || process.env.FILBOT_STRUCTURED_LOG_DIR || './logs');
  const applicationId = id(), contextStore = new AsyncLocalStorage();
  const maxEvents = options.maxEvents ?? 128, maxBytes = options.maxBytes ?? 256 * 1024;
  const maxFileBytes = options.maxFileBytes ?? 20 * 1024 * 1024, maxFileEvents = options.maxFileEvents ?? 10000, retentionDays = options.retentionDays ?? 14;
  const defaultLevel = options.defaultLevel || 'INFO', configured = options.subsystems || {};
  const faultHook = typeof options.faultHook === 'function' ? options.faultHook : () => {};
  const now = options.now || Date.now, retentionIntervalMs = options.retentionIntervalMs ?? 6 * 60 * 60 * 1000;
  if (!Number.isInteger(maxEvents) || maxEvents < 1 || maxEvents > 4096 || !Number.isInteger(maxBytes) || maxBytes < 1024 || maxBytes > 4 * 1024 * 1024 ||
      !Number.isInteger(maxFileBytes) || maxFileBytes < 1024 || maxFileBytes > 100 * 1024 * 1024 || !Number.isInteger(maxFileEvents) || maxFileEvents < 1 || maxFileEvents > 100000 || !Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365 ||
      typeof now !== 'function' || !Number.isInteger(retentionIntervalMs) || retentionIntervalMs < 10 || retentionIntervalMs > 7 * 86400000 ||
      !Object.hasOwn(LEVELS, defaultLevel) || !configured || typeof configured !== 'object' || Object.keys(configured).some(k => !Object.hasOwn(FILES, k) || !Object.hasOwn(LEVELS, configured[k]))) throw TypeError('Invalid structured logger configuration');
  let closing = false, closed = false, sequence = 0;
  const streams = new Map();
  const archiver = createArchiver({ concurrency: options.compressionConcurrency ?? 1, maxPending: options.compressionQueueSize ?? 64 });
  const retentionStatus = { runs: 0, removed: 0, removedBytes: 0, error: null, lastRun: null };
  let retentionTask = null;
  const recoveryStatus = { state: 'starting', recovered: 0, activeOwners: 0, failed: 0, backlog: 0, quarantined: 0, inspectionRequired: 0 };
  const ownerDirectory = path.join(directory, '.owners');
  const ownerReady = (async () => {
    await secureDirectory(directory); await secureDirectory(ownerDirectory);
    return createOwner(ownerDirectory, applicationId);
  })();
  const recoveryTask = ownerReady.then(async () => {
    recoveryStatus.state = 'running';
    await recoverActive({ directory, files: FILES, ownerDirectory, archiver, status: recoveryStatus, faultHook });
    await recoverSealed({ directory, files: FILES, ownerDirectory, archiver, status: recoveryStatus, faultHook });
    recoveryStatus.state = recoveryStatus.inspectionRequired || recoveryStatus.failed || recoveryStatus.backlog ? 'inspection_required' : 'ready';
  }).catch(() => { recoveryStatus.state = 'failed'; fallback('ERROR', 'recovery', 'LOG_RECOVERY_FAILED'); });
  function fallback(level, subsystem, event) {
    if (LEVELS[level] >= LEVELS.ERROR) { try { process.stderr.write(`[structured-log] ${level} ${subsystem} ${event} not persisted\n`); } catch (_) {} }
  }
  function stateFor(name) {
    if (!streams.has(name)) {
      const segmentId = id();
      const file = path.join(directory, FILES[name], name + '-' + applicationId + '-' + segmentId + '.jsonl');
      streams.set(name, { name, file, segmentId, hash: crypto.createHash('sha256'), createdAt: null, firstSequence: null, lastSequence: null, compressionError: null, identity: null, accepted: 0, rejected: 0, written: 0, synchronized: 0, syncFailures: 0, degraded: false, durabilityEvents: [], lastWrittenSequence: 0, failedAccepted: 0, reportedFailures: 0, queue: [], bytes: 0, dropped: 0, writing: false, task: null, error: null, lastWrite: null, rotations: 0, level: configured[name] || defaultLevel, size: 0, fileEvents: 0, day: null, lastTimestampMs: 0 });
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
      if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) || st.size !== s.size || !s.identity || st.dev !== s.identity.dev || st.ino !== s.identity.ino) throw Error('unsafe active segment');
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
    await fsp.unlink(active); await syncDirectory(activeDir); faultHook('before_new_active');
    s.segmentId = id(); s.file = path.join(activeDir, `${s.name}-${applicationId}-${s.segmentId}.jsonl`);
    faultHook('after_new_active');
    s.hash = crypto.createHash('sha256'); s.identity = null; s.size = 0; s.fileEvents = 0; s.createdAt = null; s.firstSequence = null; s.lastSequence = null; s.rotations++;
    const job = archiver.enqueue({ source: sealed, archive: sealed + '.gz', metadata: meta, faultHook }, () => { s.compressionError = 'COMPRESSION_FAILED'; fallback('ERROR', s.name, 'LOG_COMPRESSION_FAILED'); });
    if (!job) { s.compressionError = 'COMPRESSION_QUEUE_FULL'; fallback('ERROR', s.name, 'LOG_COMPRESSION_QUEUE_FULL'); }
  }
  async function append(s, item) {
    const ownership = await ownerReady;
    const observedOwner = await readOwner(ownership.file, applicationId);
    if (observedOwner.dev !== ownership.dev || observedOwner.ino !== ownership.ino || ['token', 'hostname', 'pid', 'boot', 'startTicks'].some(key => observedOwner.owner[key] !== ownership.owner[key])) throw Error('LOG_OWNER_REPLACED');
    await secureDirectory(directory); await secureDirectory(path.dirname(s.file));
    let line = JSON.stringify({ ...item.record, segmentId: s.segmentId }) + '\n';
    const bytes = Buffer.byteLength(line), day = item.timestamp.slice(0, 10);
    if (bytes > maxFileBytes) throw new Error('log event exceeds file limit');
    if (s.size && (s.size + bytes > maxFileBytes || s.fileEvents >= maxFileEvents || (s.day && s.day !== day))) {
      await seal(s); line = JSON.stringify({ ...item.record, segmentId: s.segmentId }) + '\n';
    }
    const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW | (s.identity ? 0 : fs.constants.O_CREAT | fs.constants.O_EXCL);
    const handle = await fsp.open(s.file, flags, 0o600);
    try {
      const st = await handle.stat();
      if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) || st.size !== s.size || (s.identity && (st.dev !== s.identity.dev || st.ino !== s.identity.ino))) throw Error('unsafe log file');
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
        catch (_) {
          if (!s.error) fallback('ERROR', s.name, 'LOG_WRITE_FAILURE');
          s.error = 'WRITE_OR_ROTATION_FAILED'; s.degraded = true; s.failedAccepted++; noteDurability(s, item.record.sequence, 'lost_or_uncertain'); s.dropped++; fallback(item.level, s.name, item.event);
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
        const expression = new RegExp('^' + name + '-(?:v1-)?(\\d{13})-[a-f0-9]{32}\\.jsonl\\.gz$', 'u');
        for (const filename of await fsp.readdir(folder)) {
          const match = expression.exec(filename);
          if (!match || Number(match[1]) >= cutoff) continue;
          const file = path.join(folder, filename), st = await fsp.lstat(file);
          if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) continue;
          if (filename.startsWith(name + '-v1-')) {
            // Do not retire an archive during publication or while an
            // uncompressed representation still exists.
            try { await fsp.lstat(file.slice(0, -3)); continue; }
            catch (error) { if (error.code !== 'ENOENT') throw error; }
            const metadata = await readMetadata(file + '.meta.json');
            if (metadata.state !== 'ARCHIVED' || metadata.subsystem !== subpath.replaceAll('/', '.')) throw Error('unsafe archive metadata');
            await verifySegment(file, metadata, { compressed: true });
            const marker = file.slice(0, -3) + '.retired.json', retired = { ...metadata, state: 'RETIRED' };
            let handle;
            try {
              handle = await fsp.open(marker, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
              await handle.writeFile(JSON.stringify(retired) + '\n'); await handle.sync(); await handle.close(); handle = null;
              await syncDirectory(folder);
            } catch (error) {
              if (handle) await handle.close();
              if (error.code !== 'EEXIST' || (await readMetadata(marker)).state !== 'RETIRED' || !sameMetadata(await readMetadata(marker), retired)) throw error;
            }
          }
          await fsp.unlink(file); await syncDirectory(folder); retentionStatus.removed++; retentionStatus.removedBytes += st.size;
          // Sidecars are retained for inspection for now, rather than
          // deleting an unexpected or replaced metadata file.
        }
      }
      retentionStatus.runs++; retentionStatus.lastRun = new Date(time).toISOString(); retentionStatus.error = null;
    })().catch(() => { retentionStatus.error = 'RETENTION_FAILED'; fallback('ERROR', 'system', 'LOG_RETENTION_FAILED'); })
      .finally(() => { retentionTask = null; });
    return retentionTask;
  }
  // Retention does not create directories and never scans legacy archive paths.
  void runRetention();
  const retentionTimer = setInterval(() => { void runRetention(); }, retentionIntervalMs);
  retentionTimer.unref();
  function status() {
    return { applicationId, closing, closed, recovery: { ...recoveryStatus }, compression: archiver.status(), retention: { ...retentionStatus }, subsystems: Object.fromEntries([...streams].map(([name, s]) => [name, { level: s.level, file: s.file, queued: s.queue.length, queuedBytes: s.bytes, dropped: s.dropped, durability: { accepted: s.accepted, rejected: s.rejected, written: s.written, synchronized: s.synchronized, lostOrUncertain: s.failedAccepted, syncFailures: s.syncFailures, volatile: Math.max(0, s.accepted - s.written - s.failedAccepted), degraded: s.degraded, recent: s.durabilityEvents.map(item => ({ ...item })) }, failedAccepted: s.failedAccepted, lastWrite: s.lastWrite, error: s.error, compressionError: s.compressionError, segmentId: s.segmentId, rotations: s.rotations }])) };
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
          const owner = await ownerReady, observed = await readOwner(owner.file, applicationId);
          if (observed.dev !== owner.dev || observed.ino !== owner.ino || ['token', 'hostname', 'pid', 'boot', 'startTicks'].some(k => observed.owner[k] !== owner.owner[k])) throw Error('LOG_OWNER_REPLACED');
          const file = s.file, expected = s.identity, writtenBeforeSync = s.written, sequenceBeforeSync = s.lastWrittenSequence;
          h = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
          const st = await h.stat();
          if (!st.isFile() || st.nlink !== 1 || (st.mode & 0o077) || st.dev !== expected.dev || st.ino !== expected.ino || st.size < s.size) throw Error('LOG_SEGMENT_REPLACED');
          faultHook('before_active_fsync'); await h.sync(); await syncDirectory(path.dirname(file)); s.synchronized = Math.max(s.synchronized, writtenBeforeSync); markSynchronized(s, sequenceBeforeSync);
        } catch (_) { s.syncFailures++; s.degraded = true; s.error = 'SYNC_FAILED'; for (const item of s.durabilityEvents) if (item.state === 'written') item.state = 'sync_uncertain'; errors.push(s.name); }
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
    let timer;
    try { await Promise.race([(async () => { await flush(); await recoveryTask; await Promise.all([archiver.flush(), retentionTask]); })(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Logging shutdown timed out')), timeoutMs); })]); closed = true;
      const ownership = await ownerReady.catch(() => null);
      if (ownership) { try { await closeOwner(ownership); } finally { await ownership.handle.close(); } } }
    finally { clearTimeout(timer); }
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
