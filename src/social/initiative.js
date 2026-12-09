'use strict';
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const HOUR = 3600000;
const MODES = Object.freeze({ quiet: { player: 7 * 24 * HOUR, global: HOUR, absence: 24 * HOUR }, balanced: { player: 24 * HOUR, global: 15 * 60000, absence: 6 * HOUR }, active: { player: 6 * HOUR, global: 5 * 60000, absence: HOUR } });

// A single pending join, no queued messages or speculative future timers. All
// generated text goes through the existing conversation provider and validator.

function createSilenceContinuation({ memory, social, isAvailable, isInitiatorAuthorized = () => true, getCandidates, generate, send, now = Date.now, onError = () => {} }) {
  const attempted = new Map(), completed = new Set();
  let pending = false, lastGlobal = null;
  async function continueAfterSilence({ target, initiator } = {}) {
    if (pending || !PLAYER.test(target || '') || !PLAYER.test(initiator || '') ||
        typeof getCandidates !== 'function' || typeof generate !== 'function') return false;
    const requestKey = initiator.toLowerCase() + ':' + target.toLowerCase();
    if (completed.has(requestKey)) return false;
    const time = now();
    if (!Number.isFinite(time) || (lastGlobal !== null && (time < lastGlobal || time - lastGlobal < 15000))) return false;
    try { if (!await isAvailable(initiator) || !await isInitiatorAuthorized(initiator)) return false; }
    catch (_) { return false; }
    let roster = [];
    try { roster = getCandidates(); } catch (_) { return false; }
    if (!Array.isArray(roster)) return false;
    const excluded = new Set([target.toLowerCase(), initiator.toLowerCase()]);
    const names = [...new Set(roster.map(value => typeof value === 'string' ? value : value && value.username)
      .filter(name => PLAYER.test(name || '') && !excluded.has(name.toLowerCase())))];
    const eligible = [];
    for (const name of names) {
      try { if (!await isAvailable(name) || await social.isOptedOut(name)) continue; }
      catch (_) { continue; }
      const last = attempted.get(name.toLowerCase());
      if (last !== undefined && (time < last || time - last < 300000)) continue;
      eligible.push(name);
    }
    if (!eligible.length) return false;
    const next = eligible[Math.floor(Math.random() * eligible.length)];
    pending = true;
    completed.add(requestKey);
    while (completed.size > 256) completed.delete(completed.values().next().value);
    attempted.delete(next.toLowerCase()); attempted.set(next.toLowerCase(), time);
    while (attempted.size > 64) attempted.delete(attempted.keys().next().value);
    lastGlobal = time;
    try {
      const reply = await generate(next);
      if (!reply || !await isAvailable(initiator) || !await isInitiatorAuthorized(initiator) ||
          !await isAvailable(next) || await social.isOptedOut(next)) return false;
      const onConfirmed = () => {
        Promise.resolve().then(() => memory.put({
          category: 'proactive_contact', player: next, content: 'silence_fallback',
          source: 'system', confidence: 'observed', explicitlyConfirmed: false
        })).then(() => typeof social.onProactiveDelivered === 'function'
          ? social.onProactiveDelivered(next, reply) : null)
          .catch(() => { try { onError(); } catch (_) {} });
      };
      return Boolean(await send(next, reply, onConfirmed));
    } catch (_) { try { onError(); } catch (_) {} return false; }
    finally { pending = false; }
  }
  return continueAfterSilence;
}

function createAsyncSocialInitiative({ memory, social, getMode, isAvailable, isInitiatorAuthorized = () => true, generate, generateOutreach = null, getCandidates = () => [], send, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, onError = () => {} } = {}) {
  if (!memory || memory.asyncOperations !== true || !social || typeof getMode !== 'function' ||
      typeof isAvailable !== 'function' || typeof generate !== 'function' || typeof send !== 'function') {
    throw TypeError('Invalid asynchronous social initiative configuration');
  }
  let timer = null, pending = false, epoch = 0, lastGlobal = null, disabled = false;
  const lastAttempt = new Map(), lastActivity = new Map();
  const continueAfterSilence = createSilenceContinuation({ memory, social, isAvailable, isInitiatorAuthorized, getCandidates,
    generate: typeof generateOutreach === 'function' ? generateOutreach : generate, send, now, onError });

  async function canContact(player, rateCheck = true) {
    const rules = MODES[getMode()], time = now();
    if (disabled || !rules || !Number.isFinite(time) || !PLAYER.test(player || '') ||
        await social.isOptedOut(player) || !await isAvailable(player)) return false;
    const relationship = await social.relationship(player);
    if (!relationship || relationship.level !== 'close') return false;
    const [topics, seen, priorContacts] = await Promise.all([
      memory.list({ player, category: 'interaction_topic' }),
      memory.list({ player, category: 'player_seen' }),
      memory.list({ player, category: 'proactive_contact' })
    ]);
    const lastInteraction = Math.max(
      ...topics.map(r => r.lastConfirmedAt),
      ...seen.map(r => r.lastConfirmedAt),
      lastActivity.get(player) || 0
    );
    if (!Number.isFinite(lastInteraction) || time < lastInteraction || time - lastInteraction < rules.absence) return false;
    if (!rateCheck) return true;
    if (lastGlobal !== null && (time < lastGlobal || time - lastGlobal < rules.global)) return false;
    const last = lastAttempt.get(player);
    if (last !== undefined && (time < last || time - last < rules.player)) return false;
    const prior = priorContacts.sort((a, b) => b.lastConfirmedAt - a.lastConfirmedAt)[0];
    return !prior || (time >= prior.lastConfirmedAt && time - prior.lastConfirmedAt >= rules.player);
  }

  async function deliver(player, ticket) {
    try {
      if (ticket !== epoch || !await canContact(player)) return;
      pending = true;
      const time = now();
      lastGlobal = time;
      lastAttempt.delete(player); lastAttempt.set(player, time);
      while (lastAttempt.size > 128) lastAttempt.delete(lastAttempt.keys().next().value);
      const reply = await generate(player);
      if (!reply || ticket !== epoch || !await canContact(player, false)) return;
      const onConfirmed = () => {
        if (ticket !== epoch) return;
        Promise.resolve().then(async () => {
          await memory.put({ category: 'proactive_contact', player, content: 'return', source: 'system', confidence: 'observed', explicitlyConfirmed: false });
          if (typeof social.onProactiveDelivered === 'function') await social.onProactiveDelivered(player, reply);
        }).catch(() => { try { onError(); } catch (_) {} });
      };
      if (!await send(player, reply, onConfirmed)) return;
    } catch (_) {
      try { onError(); } catch (_) {}
    } finally {
      if (ticket === epoch) pending = false;
    }
  }

  async function onJoin(player) {
    if (pending || timer || !await canContact(player)) return false;
    const ticket = epoch;
    if (ticket !== epoch || pending || timer) return false;
    timer = setTimer(() => {
      timer = null;
      void deliver(player, ticket);
    }, 3000);
    return true;
  }
  function noteActivity(player) {
    if (!PLAYER.test(player || '')) return;
    const time = now();
    if (!Number.isFinite(time)) return;
    lastActivity.delete(player); lastActivity.set(player, time);
    while (lastActivity.size > 128) lastActivity.delete(lastActivity.keys().next().value);
  }
  function cancel() {
    epoch++;
    if (timer) clearTimer(timer);
    timer = null; pending = false;
  }
  return { onJoin, noteActivity, cancel, canContact, continueAfterSilence,
    snapshot: () => ({ pending: pending || Boolean(timer), disabled }) };
}

function createSocialInitiative({ memory, social, getMode, isAvailable, isInitiatorAuthorized = () => true, generate, generateOutreach = null, getCandidates = () => [], send, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, onError = () => {} } = {}) {
  if (memory && memory.asyncOperations === true) return createAsyncSocialInitiative({ memory, social, getMode, isAvailable, isInitiatorAuthorized, generate, generateOutreach, getCandidates, send, now, setTimer, clearTimer, onError });
  if (!memory || !social || typeof getMode !== 'function' || typeof isAvailable !== 'function' || typeof generate !== 'function' || typeof send !== 'function') throw TypeError('Invalid social initiative configuration');
  let timer = null, pending = false, epoch = 0, lastGlobal = null, disabled = false;
  const lastAttempt = new Map(), lastActivity = new Map();
  const continueAfterSilence = createSilenceContinuation({ memory, social, isAvailable, isInitiatorAuthorized, getCandidates,
    generate: typeof generateOutreach === 'function' ? generateOutreach : generate, send, now, onError });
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
  return { onJoin, noteActivity, cancel, canContact, continueAfterSilence,
    snapshot: () => ({ pending: pending || Boolean(timer), disabled }) };
}
module.exports = { createSocialInitiative };
