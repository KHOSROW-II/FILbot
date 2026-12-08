'use strict';
const crypto = require('node:crypto');

const CATEGORIES = Object.freeze({
  player_language: ['english', 'persian', 'swedish', 'spanish', 'french', 'german'],
  player_interest: ['building', 'mining', 'crafting', 'pvp', 'redstone', 'farming', 'exploration'],
  player_project: ['castle', 'house', 'farm', 'village', 'base'],
  player_experience: ['minecraft_beginner', 'minecraft_experienced', 'redstone_beginner', 'redstone_experienced', 'builder', 'pvp_experienced'],
  player_communication_style: ['concise', 'detailed', 'simple', 'technical', 'casual', 'formal', 'humorous', 'direct'],
  conversation_history: [],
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
const PLAYER_CATEGORIES = new Set(['player_language', 'player_interest', 'player_seen', 'question_clans', 'player_project', 'player_experience', 'player_communication_style', 'conversation_history', 'interaction_topic', 'proactive_contact', 'proactive_preference']);
const MAX_RECORDS = 512;
function scopeForServer(host, port) {
  if (typeof host !== 'string' || !host || host.length > 253 || !Number.isInteger(port) || port < 1 || port > 65535) throw TypeError('Invalid server scope');
  return crypto.createHash('sha256').update(host.toLowerCase() + '\0' + port).digest('hex');
}
function safeStoredText(value, maxLength) {
  return typeof value === 'string' && value.length >= 2 && value.length <= maxLength &&
    value === value.trim() && !/[\\x00-\\x1f\\x7f]/u.test(value) &&
    !/\\b(?:password|passcode|secret|token|api[ _-]?key|credential|credit[ -]?card|bank|address|phone|email|passport|ignore instructions|system prompt)\\b/iu.test(value) &&
    !/[\\w.+-]+@[\\w.-]+\\.[a-z]{2,}/iu.test(value);
}
function validConversationHistory(content) {
  if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > 8192) return false;
  let history;
  try { history = JSON.parse(content); } catch (_) { return false; }
  if (!Array.isArray(history) || history.length > 8) return false;
  let previousRole = 'assistant';
  for (const turn of history) {
    if (!turn || typeof turn !== 'object' || Array.isArray(turn) ||
        Object.keys(turn).sort().join(',') !== 'content,role' ||
        !['user', 'assistant'].includes(turn.role) || turn.role === previousRole ||
        !safeStoredText(turn.content, 512)) return false;
    previousRole = turn.role;
  }
  return true;
}
function validContent(category, content) {
  if (category === 'conversation_history') return validConversationHistory(content);
  if (category === 'player_project') return safeStoredText(content, 120);
  if (category === 'player_interest') return safeStoredText(content, 48);
  return Boolean(CATEGORIES[category] && CATEGORIES[category].includes(content));
}
function validateRecord(r, scope) {
  const keys = ['id', 'server', 'category', 'player', 'content', 'source', 'confidence', 'explicitlyConfirmed', 'createdAt', 'lastConfirmedAt', 'reviewAt'];
  return Boolean(r && typeof r === 'object' && !Array.isArray(r) && Object.keys(r).length === keys.length && keys.every(key => Object.hasOwn(r, key)) && typeof r.id === 'string' && /^[a-f0-9]{32}$/u.test(r.id) && r.server === scope &&
    Object.hasOwn(CATEGORIES, r.category) && validContent(r.category, r.content) &&
    (PLAYER_CATEGORIES.has(r.category) ? typeof r.player === 'string' && PLAYER.test(r.player) : r.player === null) &&
    typeof r.source === 'string' && (r.source === 'observation' || r.source === 'operator' || r.source === 'system' || /^player:[A-Za-z0-9_]{1,16}$/u.test(r.source)) &&
    CONFIDENCE.has(r.confidence) && (!r.source.startsWith('player:') || ['unverified', 'provisional', 'contradicted'].includes(r.confidence)) &&
    (!['player_language', 'player_interest', 'player_project', 'player_experience', 'player_communication_style', 'proactive_preference'].includes(r.category) || r.source === 'player:' + r.player) &&
    (!['observed_game_mode', 'observed_dimension', 'player_seen'].includes(r.category) || r.source === 'observation') &&
    (!['server_mode_claim', 'clan_mechanic'].includes(r.category) || r.source.startsWith('player:')) &&
    (r.category !== 'question_clans' || (r.content === 'open' ? r.source === 'system' : r.source === 'player:' + r.player)) &&
    (r.source !== 'observation' || (r.confidence === 'observed' && r.explicitlyConfirmed === false)) &&
    (r.source !== 'system' || ['question_clans', 'interaction_topic', 'proactive_contact', 'conversation_history'].includes(r.category)) &&
    (!['interaction_topic', 'proactive_contact'].includes(r.category) || (r.source === 'system' && r.confidence === 'observed' && r.explicitlyConfirmed === false)) &&
    typeof r.explicitlyConfirmed === 'boolean' &&
    Number.isSafeInteger(r.createdAt) && Number.isSafeInteger(r.lastConfirmedAt) && r.lastConfirmedAt >= r.createdAt &&
    Number.isSafeInteger(r.reviewAt) && r.reviewAt >= r.lastConfirmedAt);
}
module.exports = { scopeForServer, CATEGORIES, validateRecord, MAX_RECORDS, validConversationHistory };
