'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const KINDS = new Set(['skill', 'goal', 'region']);
const OUTCOMES = new Set(['success', 'failure', 'blocked', 'cancelled', 'timeout', 'unknown']);
const GAME_MODES = new Set(['survival', 'creative', 'adventure', 'spectator', 'unknown']);
const BANDS = new Set(['healthy', 'low', 'critical', 'unknown']);
const IDENTIFIER = /^[a-z][a-z0-9_]{1,63}$/u;
const DIMENSION = /^[a-z0-9_:.-]{1,64}$/u;
const BLOCK = /^[a-z0-9_]{1,64}$/u;
const ERROR_CODES = new Set([
  'permission_denied', 'target_unavailable', 'pathfinding',
  'resource_missing', 'safety_gate', 'timeout', 'provider_failure',
  'inventory_changed', 'verification_failed', 'unknown'
]);

function sanitizeRegion(input) {
  if (!input || typeof input !== 'object' ||
      typeof input.dimension !== 'string' || !DIMENSION.test(input.dimension) ||
      !Number.isSafeInteger(input.chunkX) || !Number.isSafeInteger(input.chunkZ) ||
      Math.abs(input.chunkX) > 2000000 || Math.abs(input.chunkZ) > 2000000) return null;
  return { dimension: input.dimension, chunkX: input.chunkX, chunkZ: input.chunkZ };
}

function normalizeRecord(input, now = Date.now) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !KINDS.has(input.kind)) return null;
  const at = Number.isSafeInteger(input.at) && input.at > 0 ? input.at : now();
  if (!Number.isSafeInteger(at) || at < 1) return null;
  const record = { version: 1, kind: input.kind, at };
  if (input.kind === 'skill' || input.kind === 'goal') {
    const id = input.kind === 'skill' ? input.skill : input.goal;
    if (typeof id !== 'string' || !IDENTIFIER.test(id)) return null;
    const outcome = OUTCOMES.has(input.outcome) ? input.outcome : 'unknown';
    record[input.kind] = id;
    record.outcome = outcome;
    if (input.code && ERROR_CODES.has(input.code)) record.code = input.code;
    const context = input.context && typeof input.context === 'object' && !Array.isArray(input.context) ? input.context : {};
    const gameMode = GAME_MODES.has(context.gameMode) ? context.gameMode : 'unknown';
    const dimension = typeof context.dimension === 'string' && DIMENSION.test(context.dimension) ? context.dimension : 'unknown';
    const healthBand = BANDS.has(context.healthBand) ? context.healthBand : 'unknown';
    const foodBand = BANDS.has(context.foodBand) ? context.foodBand : 'unknown';
    const region = sanitizeRegion(context.region);
    const inventoryHash = typeof context.inventoryHash === 'string' && /^[a-f0-9]{16}$/u.test(context.inventoryHash)
      ? context.inventoryHash : null;
    record.context = {
      gameMode, dimension, healthBand, foodBand,
      threatNearby: context.threatNearby === true,
      dangerNearby: context.dangerNearby === true,
      ...(region ? { region } : {}),
      ...(inventoryHash ? { inventoryHash } : {})
    };
  } else {
    const region = sanitizeRegion(input.region || input);
    if (!region) return null;
    const blocks = Array.isArray(input.blocks)
      ? input.blocks.slice(0, 24).flatMap(item => {
        if (!item || typeof item.name !== 'string' || !BLOCK.test(item.name) ||
            !Number.isSafeInteger(item.count) || item.count < 1 || item.count > 2304) return [];
        return [{ name: item.name, count: item.count }];
      }) : [];
    record.region = region;
    record.blocks = blocks;
    if (input.hazardNearby === true) record.hazardNearby = true;
  }
  return record;
}

function createExperienceMemory({
  filePath = null,
  now = Date.now,
  maxRecords = 2048,
  maxBytes = 2 * 1024 * 1024
} = {}) {
  if (filePath !== null && (typeof filePath !== 'string' || !filePath || filePath.length > 4096)) throw new TypeError('Invalid experience memory path');
  if (typeof now !== 'function' || !Number.isInteger(maxRecords) || maxRecords < 32 || maxRecords > 20000 ||
      !Number.isInteger(maxBytes) || maxBytes < 32768 || maxBytes > 64 * 1024 * 1024) throw new TypeError('Invalid experience memory configuration');

  const records = [];
  let ready = false, closed = false, fileBytes = 0, fault = null, queue = Promise.resolve();
  let initialization = null;

  function addMemory(record) {
    records.push(record);
    if (records.length > maxRecords) records.splice(0, records.length - maxRecords);
  }

  async function compact() {
    if (!filePath) return;
    const directory = path.dirname(filePath);
    const temporary = filePath + '.tmp-' + process.pid + '-' + crypto.randomBytes(6).toString('hex');
    const data = records.map(record => JSON.stringify(record)).join('\n') + (records.length ? '\n' : '');
    let handle;
    try {
      handle = await fs.open(temporary, 'wx', 0o600);
      await handle.writeFile(data, 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      await fs.rename(temporary, filePath);
      await fs.chmod(filePath, 0o600);
      try {
        const directoryHandle = await fs.open(directory, 'r');
        try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
      } catch (_) { /* Directory fsync is not available on every supported filesystem. */ }
      fileBytes = Buffer.byteLength(data, 'utf8');
    } catch (error) {
      if (handle) { try { await handle.close(); } catch (_) {} }
      try { await fs.unlink(temporary); } catch (_) {}
      throw error;
    }
  }

  async function initialize() {
    if (initialization) return initialization;
    initialization = (async () => {
      if (closed) throw Object.assign(new Error('Experience memory is closed'), { code: 'EXPERIENCE_MEMORY_CLOSED' });
      if (!filePath) { ready = true; return status(); }
      const directory = path.dirname(filePath);
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      try { await fs.chmod(directory, 0o700); } catch (_) {}
      try {
        const stat = await fs.stat(filePath);
        if (!stat.isFile() || stat.size > maxBytes * 4) {
          throw Object.assign(new Error('Experience memory file exceeds the recovery size limit'), { code: 'EXPERIENCE_MEMORY_TOO_LARGE' });
        }
        const data = await fs.readFile(filePath, 'utf8');
        fileBytes = Buffer.byteLength(data, 'utf8');
        for (const line of data.split('\n').slice(-maxRecords * 2)) {
          if (!line || Buffer.byteLength(line, 'utf8') > 4096) continue;
          try {
            const record = normalizeRecord(JSON.parse(line), now);
            if (record) addMemory(record);
          } catch (_) { /* Skip one damaged record; preserve later valid entries. */ }
        }
        if (fileBytes > maxBytes || records.length > maxRecords) await compact();
      } catch (error) {
        if (error && error.code === 'ENOENT') {
          const handle = await fs.open(filePath, 'a', 0o600);
          try { await handle.sync(); } finally { await handle.close(); }
          fileBytes = 0;
        } else {
          throw error;
        }
      }
      try { await fs.chmod(filePath, 0o600); } catch (_) {}
      ready = true;
      return status();
    })().catch(error => {
      fault = error && error.code ? error.code : 'EXPERIENCE_MEMORY_INITIALIZATION_FAILED';
      throw error;
    });
    return initialization;
  }

  function record(input) {
    if (closed || !ready) return Promise.resolve(false);
    const record = normalizeRecord(input, now);
    if (!record) return Promise.resolve(false);
    const operation = queue.then(async () => {
      if (closed) return false;
      const encoded = JSON.stringify(record) + '\n';
      if (Buffer.byteLength(encoded, 'utf8') > 4096) return false;
      addMemory(record);
      if (filePath) {
        await fs.appendFile(filePath, encoded, { encoding: 'utf8', mode: 0o600 });
        fileBytes += Buffer.byteLength(encoded, 'utf8');
        if (fileBytes > maxBytes) await compact();
      }
      return true;
    });
    queue = operation.catch(error => {
      fault = error && error.code ? error.code : 'EXPERIENCE_MEMORY_WRITE_FAILED';
    });
    return operation;
  }

  function recent({ kind = null, limit = 32 } = {}) {
    const safeLimit = Number.isInteger(limit) ? Math.max(1, Math.min(128, limit)) : 32;
    return records.filter(record => !kind || record.kind === kind).slice(-safeLimit)
      .map(record => JSON.parse(JSON.stringify(record)));
  }

  function lessons({ dimension = null, gameMode = null } = {}) {
    const stats = new Map();
    for (const record of records) {
      if (record.kind !== 'skill' || !record.context) continue;
      if (dimension && record.context.dimension !== dimension) continue;
      if (gameMode && record.context.gameMode !== gameMode) continue;
      const previous = stats.get(record.skill) || { skill: record.skill, attempts: 0, successes: 0, failures: 0, lastOutcome: null, lastAt: 0 };
      previous.attempts++;
      if (record.outcome === 'success') previous.successes++;
      if (['failure', 'blocked', 'timeout'].includes(record.outcome)) previous.failures++;
      previous.lastOutcome = record.outcome;
      previous.lastAt = record.at;
      stats.set(record.skill, previous);
    }
    return [...stats.values()].sort((a, b) => b.attempts - a.attempts || a.skill.localeCompare(b.skill))
      .map(item => ({ ...item, successRate: item.attempts ? Number((item.successes / item.attempts).toFixed(3)) : null,
        confidence: item.attempts >= 10 ? 'high' : item.attempts >= 3 ? 'medium' : 'low' }));
  }

  function goalLessons({ dimension = null, gameMode = null } = {}) {
    const stats = new Map();
    for (const record of records) {
      if (record.kind !== 'goal' || !record.context) continue;
      if (dimension && record.context.dimension !== dimension) continue;
      if (gameMode && record.context.gameMode !== gameMode) continue;
      const previous = stats.get(record.goal) || {
        goal: record.goal, attempts: 0, successes: 0, failures: 0,
        lastOutcome: null, lastAt: 0
      };
      previous.attempts++;
      if (record.outcome === 'success') previous.successes++;
      if (['failure', 'blocked', 'timeout'].includes(record.outcome)) previous.failures++;
      previous.lastOutcome = record.outcome;
      previous.lastAt = record.at;
      stats.set(record.goal, previous);
    }
    return [...stats.values()].sort((a, b) => b.attempts - a.attempts || a.goal.localeCompare(b.goal))
      .map(item => ({ ...item, successRate: item.attempts ? Number((item.successes / item.attempts).toFixed(3)) : null,
        confidence: item.attempts >= 10 ? 'high' : item.attempts >= 3 ? 'medium' : 'low' }));
  }

  function knownRegions() {
    const result = new Map();
    for (const record of records) {
      if (record.kind !== 'region') continue;
      const key = record.region.dimension + ':' + record.region.chunkX + ':' + record.region.chunkZ;
      result.set(key, JSON.parse(JSON.stringify(record)));
    }
    return [...result.values()];
  }

  async function flush() {
    await queue;
    if (fault) throw Object.assign(new Error('Experience memory write failed'), { code: fault });
    return true;
  }

  async function close() {
    if (closed) return;
    if (initialization) { try { await initialization; } catch (_) {} }
    await queue;
    closed = true;
  }

  function status() {
    return { state: fault ? 'degraded' : ready ? 'ready' : 'uninitialized',
      records: records.length, fileBytes, persistent: Boolean(filePath), closed, error: fault };
  }

  return { initialize, record, recent, lessons, goalLessons, knownRegions, flush, close, status };
}

module.exports = { createExperienceMemory, normalizeRecord };
