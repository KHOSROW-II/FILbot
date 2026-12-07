'use strict';

const crypto = require('node:crypto');
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SERVER = /^[0-9a-f]{64}$/u;

// A player-list UUID is supplied by the server and is not proof of online-mode
// account authentication or trustworthy proxy forwarding. These keys live
// only until leave/disconnect and are never used to claim legacy memories.
function createIdentityResolver({ server, now = Date.now } = {}) {
  if (!SERVER.test(server || '') || typeof now !== 'function') throw TypeError('Invalid identity scope');
  const active = new Map();
  function observeJoin(player) {
    const username = player && player.username;
    if (typeof username !== 'string' || !PLAYER.test(username)) return null;
    const uuid = typeof player.uuid === 'string' ? player.uuid.toLowerCase() : '';
    const validUuid = UUID.test(uuid) && uuid !== '00000000-0000-0000-0000-000000000000';
    const time = now();
    if (!Number.isSafeInteger(time)) return null;
    const previous = active.get(username);
    if (previous && validUuid && previous.uuid === uuid) {
      previous.lastSeenAt = time;
      return { ...previous };
    }
    const identity = {
      sessionKey: crypto.randomBytes(16).toString('hex'), server, username,
      uuid: validUuid ? uuid : null, source: validUuid ? 'server_player_list' : 'player_list_without_uuid',
      assurance: validUuid ? 'unverified' : 'session_only', firstSeenAt: time, lastSeenAt: time
    };
    active.delete(username); active.set(username, identity);
    while (active.size > 256) active.delete(active.keys().next().value);
    return { ...identity };
  }
  function observeLeave(player) {
    const username = player && player.username;
    if (typeof username !== 'string' || !PLAYER.test(username)) return false;
    const current = active.get(username);
    if (!current) return false;
    // A delayed leave for an older UUID must not remove a newer occupant.
    if (current.uuid && (typeof player.uuid !== 'string' || current.uuid !== player.uuid.toLowerCase())) return false;
    active.delete(username);
    return true;
  }
  function get(username) { const identity = active.get(username); return identity ? { ...identity } : null; }
  function clear() { active.clear(); }
  function snapshot() {
    const counts = { unverified: 0, session_only: 0 };
    for (const value of active.values()) counts[value.assurance]++;
    return { active: active.size, counts, authenticated: 0, trustedForwarded: 0, chatBinding: 'unavailable' };
  }
  return { observeJoin, observeLeave, get, clear, snapshot };
}
module.exports = { createIdentityResolver };
