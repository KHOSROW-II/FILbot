'use strict';
const crypto = require('node:crypto');
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SERVER = /^[0-9a-f]{64}$/u;
function normalizeUuid(value) {
  if (typeof value !== 'string') return null;
  let uuid = value.toLowerCase();
  if (/^[0-9a-f]{32}$/u.test(uuid)) uuid = uuid.replace(/^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/u, '$1-$2-$3-$4-$5');
  return UUID.test(uuid) && uuid !== '00000000-0000-0000-0000-000000000000' ? uuid : null;
}
// Server-supplied identity, not global account authentication. Player object
// identity matters: a delayed leave for an old object cannot evict a rejoin.
function createIdentityResolver({ server, now = Date.now, getPlayers = null } = {}) {
  if (!SERVER.test(server || '') || typeof now !== 'function' || (getPlayers !== null && typeof getPlayers !== 'function')) throw TypeError('Invalid identity scope');
  const active = new Map(), issued = new WeakSet();
  function observeJoin(player) {
    const username = player && player.username;
    if (typeof username !== 'string' || !PLAYER.test(username)) {
      for (const [name, entry] of active) if (entry.ref === player) active.delete(name);
      return null;
    }
    const uuid = normalizeUuid(player.uuid), time = now();
    if (!Number.isSafeInteger(time)) return null;
    for (const [name, entry] of active) { if (entry.ref === player && name !== username) active.delete(name); }
    const previous = active.get(username);
    if (previous && previous.ref === player && previous.identity.uuid === uuid) {
      previous.identity.lastSeenAt = time;
      return { ...previous.identity };
    }
    const identity = { sessionKey: crypto.randomBytes(16).toString('hex'), server, username, uuid,
      source: uuid ? 'server_player_list' : 'player_list_without_uuid', assurance: uuid ? 'unverified' : 'session_only', firstSeenAt: time, lastSeenAt: time };
    active.delete(username); active.set(username, { identity, ref: player });
    while (active.size > 256) active.delete(active.keys().next().value);
    return { ...identity };
  }
  function observeLeave(player) {
    const username = player && player.username;
    if (typeof username !== 'string' || !PLAYER.test(username)) return false;
    const entry = active.get(username);
    if (!entry || entry.ref !== player) return false;
    if (getPlayers) { const players = getPlayers(); if (players && players[username] === player) return false; }
    active.delete(username); return true;
  }
  function getByPlayer(player) { for (const entry of active.values()) if (entry.ref === player) return { ...entry.identity }; return null; }
  function get(username) { const entry = active.get(username); return entry ? { ...entry.identity } : null; }
  function resolveUuid(uuid, players) {
    uuid = normalizeUuid(uuid);
    if (!uuid || !players || typeof players !== 'object') return null;
    const matches = Object.values(players).filter(player => player && normalizeUuid(player.uuid) === uuid);
    if (matches.length !== 1) return null;
    const player = matches[0];
    if (!PLAYER.test(player.username || '') || players[player.username] !== player) return null;
    const entry = active.get(player.username);
    return entry && entry.ref === player && entry.identity.uuid === uuid ? { ...entry.identity } : null;
  }
  function issue(identity, signatureStatus) {
    const entry = identity && active.get(identity.username);
    if (!entry || entry.identity.sessionKey !== identity.sessionKey || !entry.identity.uuid || !['verified', 'unsigned_or_unknown'].includes(signatureStatus)) return null;
    const context = Object.freeze({ serverScope: server, sessionKey: identity.sessionKey, playerUuid: identity.uuid,
      username: identity.username, identitySource: 'minecraft_message_sender', binding: 'matched_current_player',
      signatureStatus, assurance: 'session_bound' });
    issued.add(context); return context;
  }
  function isCurrent(context) {
    if (!context || !issued.has(context) || context.serverScope !== server || context.assurance !== 'session_bound') return false;
    const entry = active.get(context.username);
    if (!entry || entry.identity.sessionKey !== context.sessionKey || entry.identity.uuid !== context.playerUuid) return false;
    if (getPlayers) {
      const current = resolveUuid(context.playerUuid, getPlayers());
      if (!current || current.sessionKey !== context.sessionKey) return false;
    }
    return true;
  }
  function clear() { active.clear(); }
  function snapshot() {
    const counts = { unverified: 0, session_only: 0 };
    for (const value of active.values()) counts[value.identity.assurance]++;
    return { active: active.size, counts, authenticated: 0, trustedForwarded: 0, chatBinding: 'session_only' };
  }
  return { observeJoin, observeLeave, get, getByPlayer, resolveUuid, issue, isCurrent, clear, snapshot };
}
module.exports = { createIdentityResolver, normalizeUuid };
