'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CATEGORIES = Object.freeze({
  player_language: ['english', 'persian', 'swedish', 'spanish', 'french', 'german'],
  player_interest: ['building', 'mining', 'crafting', 'pvp', 'redstone', 'farming', 'exploration'],
  player_project: ['castle', 'house', 'farm', 'village', 'base'],
  interaction_topic: ['interests', 'projects', 'clans'],
  proactive_contact: ['return'],
  proactive_preference: ['opted_out'],
  player_seen: ['present'],
  clan_mechanic: ['teams', 'individuals'],
  server_mode_claim: ['survival', 'creative', 'adventure', 'minigames'],
  observed_game_mode: ['survival', 'creative', 'adventure', 'spectator'],
  observed_dimension: ['overworld', 'the_nether', 'the_end'],
  question_clans: ['open', 'answered', 'declined']
});
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const HASH = /^[a-f0-9]{64}$/u;
const CONFIDENCE = new Set(['unverified', 'provisional', 'observed', 'confirmed', 'contradicted']);
const PLAYER_CATEGORIES = new Set(['player_language', 'player_interest', 'player_seen', 'question_clans', 'player_project', 'interaction_topic', 'proactive_contact', 'proactive_preference']);
const MAX_RECORDS = 512, MAX_FILE_BYTES = 512 * 1024;
const REVIEW_MS = 30 * 86400000;
function scopeForServer(host, port) {
  if (typeof host !== 'string' || !host || host.length > 253 || !Number.isInteger(port) || port < 1 || port > 65535) throw TypeError('Invalid server scope');
  return crypto.createHash('sha256').update(host.toLowerCase() + '\0' + port).digest('hex');
}
function validateRecord(r, scope) {
  const keys = ['id', 'server', 'category', 'player', 'content', 'source', 'confidence', 'explicitlyConfirmed', 'createdAt', 'lastConfirmedAt', 'reviewAt'];
  return Boolean(r && typeof r === 'object' && !Array.isArray(r) && Object.keys(r).length === keys.length && keys.every(key => Object.hasOwn(r, key)) && typeof r.id === 'string' && /^[a-f0-9]{32}$/u.test(r.id) && r.server === scope &&
    Object.hasOwn(CATEGORIES, r.category) && CATEGORIES[r.category] && CATEGORIES[r.category].includes(r.content) &&
    (PLAYER_CATEGORIES.has(r.category) ? typeof r.player === 'string' && PLAYER.test(r.player) : r.player === null) &&
    typeof r.source === 'string' && (r.source === 'observation' || r.source === 'operator' || r.source === 'system' || /^player:[A-Za-z0-9_]{1,16}$/u.test(r.source)) &&
    CONFIDENCE.has(r.confidence) && (!r.source.startsWith('player:') || ['unverified', 'provisional', 'contradicted'].includes(r.confidence)) &&
    (!['player_language', 'player_interest', 'player_project', 'proactive_preference'].includes(r.category) || r.source === 'player:' + r.player) &&
    (!['observed_game_mode', 'observed_dimension', 'player_seen'].includes(r.category) || r.source === 'observation') &&
    (!['server_mode_claim', 'clan_mechanic'].includes(r.category) || r.source.startsWith('player:')) &&
    (r.category !== 'question_clans' || (r.content === 'open' ? r.source === 'system' : r.source === 'player:' + r.player)) &&
    (r.source !== 'observation' || (r.confidence === 'observed' && r.explicitlyConfirmed === false)) &&
    (r.source !== 'system' || ['question_clans', 'interaction_topic', 'proactive_contact'].includes(r.category)) &&
    (!['interaction_topic', 'proactive_contact'].includes(r.category) || (r.source === 'system' && r.confidence === 'observed' && r.explicitlyConfirmed === false)) &&
    typeof r.explicitlyConfirmed === 'boolean' &&
    Number.isSafeInteger(r.createdAt) && Number.isSafeInteger(r.lastConfirmedAt) && r.lastConfirmedAt >= r.createdAt &&
    Number.isSafeInteger(r.reviewAt) && r.reviewAt >= r.lastConfirmedAt);
}
function createMemoryStore({ directory, server, now = Date.now } = {}) {
  if (typeof directory !== 'string' || !directory || !HASH.test(server || '') || typeof now !== 'function') throw TypeError('Invalid memory configuration');
  const filename = path.join(path.resolve(directory), server + '.json');
  let records = [], fault = null;
  try {
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES) throw Error('invalid memory file');
    const raw = JSON.parse(fs.readFileSync(filename, 'utf8'));
    // v0 used "facts" and otherwise the current record format.
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== 3 || !Object.hasOwn(raw, 'version') || !Object.hasOwn(raw, 'server') || !(Object.hasOwn(raw, 'records') || Object.hasOwn(raw, 'facts'))) throw Error('invalid memory schema');
    const data = raw && raw.version === 0 ? { version: 1, server: raw.server, records: raw.facts } : raw;
    if (!data || data.version !== 1 || data.server !== server || !Array.isArray(data.records) || data.records.length > MAX_RECORDS || data.records.some(r => !validateRecord(r, server))) throw Error('invalid memory schema');
    if (new Set(data.records.map(r => r.id)).size !== data.records.length) throw Error('duplicate memory id');
    records = data.records.map(r => ({ ...r }));
  } catch (error) { if (error.code !== 'ENOENT') fault = 'Memory file is unreadable or invalid; writes disabled until explicitly cleared.'; }
  function save(next) {
    if (fault) throw Error(fault);
    fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    const tmp = filename + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
    const serialized = JSON.stringify({ version: 1, server, records: next });
    if (Buffer.byteLength(serialized) > MAX_FILE_BYTES) throw Error('Memory size limit exceeded');
    try {
      const fd = fs.openSync(tmp, 'wx', 0o600);
      try { fs.writeFileSync(fd, serialized); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, filename);
    } finally { try { fs.unlinkSync(tmp); } catch (_) {} }
    records = next;
  }
  function put({ category, player = null, content, source, confidence, explicitlyConfirmed = false }) {
    if (fault) throw Error(fault);
    const time = now();
    const sample = { id: crypto.randomBytes(16).toString('hex'), server, category, player, content, source, confidence, explicitlyConfirmed, createdAt: time, lastConfirmedAt: time, reviewAt: category === 'proactive_preference' ? Number.MAX_SAFE_INTEGER : time + (['player_interest', 'player_language', 'player_project', 'interaction_topic', 'proactive_contact'].includes(category) ? 365 * 86400000 : REVIEW_MS) };
    if (!validateRecord(sample, server)) throw TypeError('Invalid memory record');
    // Same source can refresh its own statement, never promote its confidence.
    const existing = records.find(r => r.category === category && r.player === player && r.content === content && r.source === source);
    const singleValue = ['question_clans', 'player_language', 'player_project'].includes(category);
    const next = records.filter(r => !singleValue || r.category !== category || r.player !== player || r.content === content).map(r => ({ ...r }));
    if (existing) {
      const item = next.find(r => r.id === existing.id);
      if (time < item.lastConfirmedAt) throw Error('Invalid memory clock');
      item.lastConfirmedAt = time; item.reviewAt = sample.reviewAt;
    } else next.push(sample);
    while (next.length > MAX_RECORDS) {
      const evict = next.findIndex(r => r.category !== 'proactive_preference');
      if (evict < 0) throw Error('Memory capacity exhausted');
      next.splice(evict, 1);
    }
    save(next);
  }
  function list({ player, category, includeExpired = false } = {}) {
    const time = now();
    return records.filter(r => (player === undefined || r.player === player) && (!category || r.category === category) && (includeExpired || r.reviewAt > time)).map(r => {
      const conflict = !['question_clans', 'player_interest', 'interaction_topic', 'proactive_contact'].includes(r.category) && records.some(other => other.category === r.category && other.player === r.player && other.content !== r.content && other.reviewAt > time);
      return { ...r, confidence: r.reviewAt <= time ? 'expired' : r.confidence, conflict };
    });
  }
  function forgetPlayer(player) {
    if (!PLAYER.test(player || '')) throw TypeError('Invalid player');
    save(records.filter(r => r.player !== player && r.source !== 'player:' + player));
  }
  function clear() {
    // Explicit operator confirmation is enforced by the dashboard. Never erase
    // a corrupt file silently: preserve it before creating an empty store.
    if (fault) {
      if (fs.existsSync(filename)) fs.renameSync(filename, filename + '.corrupt-' + crypto.randomBytes(6).toString('hex'));
      fault = null;
    }
    save([]);
  }
  return { put, list, forgetPlayer, clear, status: () => ({ version: 1, count: records.length, fault, filename }), flush: () => {} };
}
module.exports = { createMemoryStore, scopeForServer, CATEGORIES, validateRecord, MAX_RECORDS };
