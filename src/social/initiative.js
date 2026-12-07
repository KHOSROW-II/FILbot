'use strict';
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const HOUR = 3600000;
const MODES = Object.freeze({ quiet: { player: 7 * 24 * HOUR, global: HOUR, absence: 24 * HOUR }, balanced: { player: 24 * HOUR, global: 15 * 60000, absence: 6 * HOUR }, active: { player: 6 * HOUR, global: 5 * 60000, absence: HOUR } });

// A single pending join, no queued messages or speculative future timers. All
// generated text goes through the existing conversation provider and validator.
function createSocialInitiative({ memory, social, getMode, isAvailable, generate, send, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, onError = () => {} } = {}) {
  if (memory && memory.asyncOperations === true) throw TypeError('Persistent social initiative remains paused.');
  if (!memory || !social || typeof getMode !== 'function' || typeof isAvailable !== 'function' || typeof generate !== 'function' || typeof send !== 'function') throw TypeError('Invalid social initiative configuration');
  let timer = null, pending = false, epoch = 0, lastGlobal = null, disabled = false;
  const lastAttempt = new Map(), lastActivity = new Map();
  function canContact(player, rateCheck = true) {
    const rules = MODES[getMode()], time = now();
    if (disabled || !rules || !Number.isFinite(time) || !PLAYER.test(player || '') || social.isOptedOut(player) || !isAvailable(player)) return false;
    const topics = memory.list({ player, category: 'interaction_topic' });
    const facts = memory.list({ player }).filter(r => ['player_project', 'player_interest'].includes(r.category));
    if (!topics.length || !facts.length) return false;
    const lastInteraction = Math.max(...topics.map(r => r.lastConfirmedAt), lastActivity.get(player) || 0);
    if (time < lastInteraction || time - lastInteraction < rules.absence) return false;
    if (!rateCheck) return true;
    if (lastGlobal !== null && (time < lastGlobal || time - lastGlobal < rules.global)) return false;
    const last = lastAttempt.get(player);
    if (last !== undefined && (time < last || time - last < rules.player)) return false;
    const prior = memory.list({ player, category: 'proactive_contact' })[0];
    return !prior || (time >= prior.lastConfirmedAt && time - prior.lastConfirmedAt >= rules.player);
  }
  function onJoin(player) {
    if (pending || timer || !canContact(player)) return false;
    const ticket = epoch;
    timer = setTimer(() => {
      timer = null;
      if (ticket !== epoch || !canContact(player)) return;
      pending = true;
      const time = now(); lastGlobal = time;
      lastAttempt.delete(player); lastAttempt.set(player, time);
      while (lastAttempt.size > 128) lastAttempt.delete(lastAttempt.keys().next().value);
      Promise.resolve().then(() => generate(player)).then(reply => {
        if (!reply || ticket !== epoch || !canContact(player, false) || !send(player, reply)) return;
        try { memory.put({ category: 'proactive_contact', player, content: 'return', source: 'system', confidence: 'observed', explicitlyConfirmed: false }); }
        catch (_) { disabled = true; onError(); }
      }).catch(() => { try { onError(); } catch (_) {} }).finally(() => { if (ticket === epoch) pending = false; });
    }, 3000);
    return true;
  }
  function noteActivity(player) {
    if (!PLAYER.test(player || '')) return;
    const time = now(); if (!Number.isFinite(time)) return;
    lastActivity.delete(player); lastActivity.set(player, time);
    while (lastActivity.size > 128) lastActivity.delete(lastActivity.keys().next().value);
  }
  function cancel() { epoch++; if (timer) clearTimer(timer); timer = null; pending = false; }
  return { onJoin, noteActivity, cancel, canContact, snapshot: () => ({ pending: pending || Boolean(timer), disabled }) };
}
module.exports = { createSocialInitiative };
