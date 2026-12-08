'use strict';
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
const MAX_RECORDS = 512;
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
module.exports = { scopeForServer, CATEGORIES, validateRecord, MAX_RECORDS };
