'use strict';
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const LANGUAGES = new Set(['english', 'persian', 'swedish', 'spanish', 'french', 'german']);
const PROJECTS = new Set(['castle', 'house', 'farm', 'village', 'base']);
const INTERESTS = new Set(['building', 'mining', 'crafting', 'pvp', 'redstone', 'farming', 'exploration']);
const normalize = text => String(text || '').trim().replace(/[.!?]+$/u, '').toLowerCase();
const { createAsyncSocialContext } = require('./async-social-context');

function createSocialContext({ memory, profileStore = null, profileReady = Promise.resolve(true), semanticExtractor = null, now = Date.now, followupWindowMs = 180000, onError = () => {}, ready = Promise.resolve(true) } = {}) {
  if (memory && memory.asyncOperations === true) return createAsyncSocialContext({ memory, profileStore, profileReady, semanticExtractor, now, followupWindowMs, onError, ready });
  if (!memory || typeof memory.list !== 'function' || typeof memory.put !== 'function' || !Number.isInteger(followupWindowMs) || followupWindowMs < 1000 || followupWindowMs > 1800000) throw TypeError('Invalid social memory');
  const followups = new Map(), projectFollowups = new Map(), activeConversations = new Map();
  const localOptOut = new Set();
  let optOutOverflow = false;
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
    match = /^(?:remember (?:that )?)?i(?: am|'m) building (?:a |an )?(castle|house|farm|village|base)$/u.exec(text);
    if (match && PROJECTS.has(match[1])) put({ category: 'player_project', player, content: match[1], source, confidence: 'provisional', explicitlyConfirmed: true });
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
  function control({ sender, message }) {
    if (!PLAYER.test(sender || '') || typeof message !== 'string') return false;
    if (!/^(?:please )?(?:(?:do not|don't) (?:initiate conversations|start conversations)(?: with me)?|(?:do not|don't) greet me|stop (?:greeting me|initiating conversations with me|starting conversations with me))(?: please)?$/u.test(normalize(message))) return false;
    if (localOptOut.size >= 512 && !localOptOut.has(sender)) optOutOverflow = true;
    else localOptOut.add(sender);
    if (!memory.list({ player: sender, category: 'proactive_preference', includeExpired: true }).length) {
      put({ category: 'proactive_preference', player: sender, content: 'opted_out', source: 'player:' + sender, confidence: 'provisional', explicitlyConfirmed: true });
    }
    return true;
  }
  function isOptedOut(player) { return optOutOverflow || localOptOut.has(player) || memory.list({ player, category: 'proactive_preference', includeExpired: true }).length > 0; }
  function relationship(player) {
    const topics = memory.list({ player, category: 'interaction_topic' });
    const distinctTopics = new Set(topics.map(r => r.content)).size;
    return { familiarity: distinctTopics >= 2 ? 'familiar' : distinctTopics ? 'newly_met' : 'unknown', distinctTopics };
  }
  function prepare({ sender, message, initiative = false }) {
    if (!PLAYER.test(sender || '')) return null;
    if (!initiative) { rememberStatement(sender, message); projectFollowups.delete(sender); }
    const text = normalize(message), records = memory.list();
    const selected = records.filter(r => {
      if (r.player === sender && ['player_project', 'player_interest', 'player_language',
        'player_communication_style', 'player_experience'].includes(r.category)) return true;
      if (r.player === null && r.category === 'clan_mechanic') return /\bclans?\b/u.test(text);
      if (r.player === null && ['observed_game_mode', 'server_mode_claim'].includes(r.category)) return /\b(?:server|mode|game)\b/u.test(text);
      return false;
    }).sort((a, b) => a.lastConfirmedAt - b.lastConfirmedAt).slice(-8)
      .map(({ category, content, confidence, conflict, source }) => ({
        category, content, confidence, conflict, provenance: source === 'observation' ? 'observed' : 'player_claim'
      }));
    const asksClans = /\bclans?\b/u.test(text) && /\b(?:how|what|know|explain)\b/u.test(text);
    const existing = records.some(r => r.category === 'clan_mechanic');
    const status = questionStatus(sender);
    const curiosity = asksClans && !existing && status !== 'open' && status !== 'declined' ? 'The clan mechanic is unknown; ask one brief relevant question if appropriate.' : null;
    const rel = relationship(sender);
    return { version: 1, facts: selected, curiosity, ...(rel.distinctTopics ? { relationship: rel } : {}) };
  }
  function onSubmitted({ sender } = {}) {
    if (!PLAYER.test(sender || '')) return false;
    const submittedAt = now();
    if (Number.isFinite(submittedAt)) {
      const key = sender.toLowerCase(); activeConversations.delete(key); activeConversations.set(key, submittedAt);
      while (activeConversations.size > 128) activeConversations.delete(activeConversations.keys().next().value);
    }
    return true;
  }
  function onDelivered({ sender, message, reply }) {
    if (!PLAYER.test(sender || '') || typeof message !== 'string' || typeof reply !== 'string') return;
    onSubmitted({ sender });
    const text = normalize(message);
    let topic = null;
    if (/^(?:remember (?:that )?)?i(?: am|'m) building (?:a |an )?(?:castle|house|farm|village|base)$/u.test(text)) topic = 'projects';
    else if (/^remember (?:that )?i (?:like|enjoy) (?:building|mining|crafting|pvp|redstone|farming|exploration)$/u.test(text)) topic = 'interests';
    else if (/^(?:the )?clans? (?:use|are) (?:teams|individuals)$/u.test(text)) topic = 'clans';
    if (topic) {
      const prior = memory.list({ player: sender, category: 'interaction_topic' }).find(r => r.content === topic);
      if (!prior || now() - prior.lastConfirmedAt >= 86400000) put({ category: 'interaction_topic', player: sender, content: topic, source: 'system', confidence: 'observed', explicitlyConfirmed: false });
    }
    const known = memory.list({ category: 'clan_mechanic' }).length > 0;
    if (/\bclans?\b/u.test(text) && /\b(?:how|what|know|explain)\b/u.test(text) && !known && /\bclans?\b/iu.test(reply) && /[?؟]/u.test(reply) && !['open', 'declined'].includes(questionStatus(sender))) {
      if (put({ category: 'question_clans', player: sender, content: 'open', source: 'system', confidence: 'provisional', explicitlyConfirmed: false })) {
        followups.delete(sender); followups.set(sender, now());
        while (followups.size > 64) followups.delete(followups.keys().next().value);
      }
    }
  }
  function onProactiveDelivered(player, reply) {
    if (!PLAYER.test(player || '') || typeof reply !== 'string' || !/[?؟]/u.test(reply)) return;
    const project = memory.list({ player, category: 'player_project' })[0];
    if (!project || !new RegExp('\\b' + project.content + '\\b', 'iu').test(reply)) return;
    projectFollowups.delete(player); projectFollowups.set(player, { at: now(), project: project.content });
    while (projectFollowups.size > 64) projectFollowups.delete(projectFollowups.keys().next().value);
  }
  function isConversationActive(player) {
    if (!PLAYER.test(player || '')) return false;
    const key = player.toLowerCase(), at = activeConversations.get(key), time = now();
    if (!Number.isFinite(at) || !Number.isFinite(time) || time < at || time - at >= followupWindowMs) { activeConversations.delete(key); return false; }
    return true;
  }
  function canContinue(player, message) {
    const time = now(), text = normalize(message);
    const answer = /^(?:(?:the )?clans? (?:use|are) (?:teams|individuals)|no|no thanks|i (?:do not|don't) know|skip)$/u.test(text);
    const followup = projectFollowups.get(player);
    const projectActive = followup && Number.isFinite(followup.at) && Number.isFinite(time) &&
      time >= followup.at && time - followup.at < followupWindowMs;
    if (projectActive) return Boolean(new RegExp('\\b' + followup.project + '\\b', 'iu').test(text));
    const clanQuestionActive = Number.isFinite(followups.get(player)) && Number.isFinite(time) &&
      time >= followups.get(player) && time - followups.get(player) < followupWindowMs && questionStatus(player) === 'open';
    if (clanQuestionActive) return Boolean(answer);
    return isConversationActive(player);
  }
  function isKnown(player) { return PLAYER.test(player || '') && memory.list({ player }).some(r => ['player_interest', 'player_language'].includes(r.category)); }
  function clearPlayer(player) { if (!PLAYER.test(player || '')) return false; activeConversations.delete(player.toLowerCase()); followups.delete(player); projectFollowups.delete(player); return true; }
  function clear() { followups.clear(); projectFollowups.clear(); activeConversations.clear(); }
  return { prepare, control, isOptedOut, relationship, onSubmitted, onDelivered, onProactiveDelivered, canContinue, isConversationActive, clearPlayer, isKnown, clear };
}
module.exports = { createSocialContext };
