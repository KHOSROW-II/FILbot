'use strict';
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const LANGUAGES = new Set(['english', 'persian', 'swedish', 'spanish', 'french', 'german']);
const INTERESTS = new Set(['building', 'mining', 'crafting', 'pvp', 'redstone', 'farming', 'exploration']);
const normalize = text => String(text || '').trim().replace(/[.!?]+$/u, '').toLowerCase();

function createSocialContext({ memory, now = Date.now, followupWindowMs = 180000, onError = () => {} } = {}) {
  if (!memory || typeof memory.list !== 'function' || typeof memory.put !== 'function' || !Number.isInteger(followupWindowMs) || followupWindowMs < 1000 || followupWindowMs > 1800000) throw TypeError('Invalid social memory');
  const followups = new Map();
  function put(record) { try { memory.put(record); return true; } catch (_) { onError(); return false; } }
  function questionStatus(player) {
    return memory.list({ player, category: 'question_clans' }).sort((a, b) => b.lastConfirmedAt - a.lastConfirmedAt).at(0)?.content || null;
  }
  function rememberStatement(player, message) {
    if (!PLAYER.test(player || '') || typeof message !== 'string' || message.length > 256) return;
    const text = normalize(message), source = 'player:' + player;
    let match = /^remember (?:that )?i (?:like|enjoy) ([a-z]+)$/u.exec(text);
    if (match && INTERESTS.has(match[1])) put({ category: 'player_interest', player, content: match[1], source, confidence: 'provisional', explicitlyConfirmed: true });
    match = /^remember (?:that )?i prefer (english|persian|swedish|spanish|french|german)$/u.exec(text);
    if (match && LANGUAGES.has(match[1])) put({ category: 'player_language', player, content: match[1], source, confidence: 'provisional', explicitlyConfirmed: true });
    match = /^(?:remember (?:that )?)?(?:the )?clans? (?:use|are) (teams|individuals)$/u.exec(text);
    if (match && (questionStatus(player) === 'open' || text.startsWith('remember '))) {
      put({ category: 'clan_mechanic', player: null, content: match[1], source, confidence: 'provisional', explicitlyConfirmed: true });
      put({ category: 'question_clans', player, content: 'answered', source, confidence: 'provisional', explicitlyConfirmed: true });
      followups.delete(player);
    } else if (questionStatus(player) === 'open' && /^(?:no|no thanks|i (?:do not|don't) know|skip)$/u.test(text)) {
      put({ category: 'question_clans', player, content: 'declined', source, confidence: 'provisional', explicitlyConfirmed: true });
      followups.delete(player);
    }
  }
  function prepare({ sender, message }) {
    if (!PLAYER.test(sender || '')) return null;
    rememberStatement(sender, message);
    const text = normalize(message), records = memory.list();
    const selected = records.filter(r => {
      if (r.player === sender && r.category === 'player_interest') return /\b(?:like|enjoy|interest|remember|building|mining|crafting|pvp|redstone|farming|explor)/u.test(text);
      if (r.player === sender && r.category === 'player_language') return /\b(?:language|speak|prefer|remember|english|persian|swedish|spanish|french|german)/u.test(text);
      if (r.player === null && r.category === 'clan_mechanic') return /\bclans?\b/u.test(text);
      if (r.player === null && ['observed_game_mode', 'server_mode_claim'].includes(r.category)) return /\b(?:server|mode|game)\b/u.test(text);
      return false;
    }).slice(-8).map(({ category, content, confidence, conflict, source }) => ({ category, content, confidence, conflict, provenance: source === 'observation' ? 'observed' : 'player_claim' }));
    const asksClans = /\bclans?\b/u.test(text) && /\b(?:how|what|know|explain)\b/u.test(text);
    const existing = records.some(r => r.category === 'clan_mechanic');
    const status = questionStatus(sender);
    const curiosity = asksClans && !existing && status !== 'open' && status !== 'declined' ? 'The clan mechanic is unknown; ask one brief relevant question if appropriate.' : null;
    return { version: 1, facts: selected, curiosity };
  }
  function onDelivered({ sender, message, reply }) {
    if (!PLAYER.test(sender || '') || typeof message !== 'string' || typeof reply !== 'string') return;
    const text = normalize(message);
    const known = memory.list({ category: 'clan_mechanic' }).length > 0;
    if (/\bclans?\b/u.test(text) && /\b(?:how|what|know|explain)\b/u.test(text) && !known && /\bclans?\b/iu.test(reply) && /[?؟]/u.test(reply) && !['open', 'declined'].includes(questionStatus(sender))) {
      if (put({ category: 'question_clans', player: sender, content: 'open', source: 'system', confidence: 'provisional', explicitlyConfirmed: false })) {
        followups.delete(sender); followups.set(sender, now());
        while (followups.size > 64) followups.delete(followups.keys().next().value);
      }
    }
  }
  function canContinue(player, message) {
    const time = followups.get(player), text = normalize(message);
    const answer = /^(?:(?:the )?clans? (?:use|are) (?:teams|individuals)|no|no thanks|i (?:do not|don't) know|skip)$/u.test(text);
    return answer && Number.isFinite(time) && now() >= time && now() - time < followupWindowMs && questionStatus(player) === 'open';
  }
  function isKnown(player) { return PLAYER.test(player || '') && memory.list({ player }).some(r => ['player_interest', 'player_language'].includes(r.category)); }
  function clear() { followups.clear(); }
  return { prepare, onDelivered, canContinue, isKnown, clear };
}
module.exports = { createSocialContext };
