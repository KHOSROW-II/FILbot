'use strict';
// Test-only historical synchronous implementation for dormant Phase 7/8
// behavior tests. The running application never imports this fixture.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { scopeForServer, validateRecord, MAX_RECORDS } = require('../src/social/memory-store');
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const HASH = /^[a-f0-9]{64}$/u;
const MAX_FILE_BYTES = 512 * 1024;
const REVIEW_MS = 30 * 86400000;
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
module.exports = { createMemoryStore, scopeForServer, MAX_RECORDS };
