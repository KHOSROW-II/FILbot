'use strict';
const { normalizeUuid } = require('./identity');
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;

// Mineflayer 4.39 emits message, then messagestr; its pattern handler emits
// chat with exactly that same ChatMessage object. WeakMap avoids text/time
// correlation and never retains an unbounded history of message bodies.
function createChatIdentityBinding({ resolver, getPlayers, getBotName } = {}) {
  if (!resolver || typeof resolver.resolveUuid !== 'function' || typeof getPlayers !== 'function' || typeof getBotName !== 'function') throw TypeError('Invalid chat identity binding');
  let metadata = new WeakMap(), seen = new WeakSet();
  function capture(jsonMsg, position, sender, verified) {
    if (!jsonMsg || typeof jsonMsg !== 'object' || seen.has(jsonMsg)) return;
    if (metadata.has(jsonMsg)) { metadata.delete(jsonMsg); seen.add(jsonMsg); return; }
    metadata.set(jsonMsg, { position, sender, verified });
  }
  function consume({ jsonMsg, sender, message, translation } = {}) {
    if (!jsonMsg || typeof jsonMsg !== 'object') return null;
    const raw = metadata.get(jsonMsg); metadata.delete(jsonMsg);
    if (seen.has(jsonMsg)) return null;
    seen.add(jsonMsg);
    if (!raw || raw.position !== 'chat' || translation !== 'chat.type.text' || jsonMsg.translate !== 'chat.type.text' ||
        !PLAYER.test(sender || '') || !PLAYER.test(getBotName() || '') || sender.toLowerCase() === getBotName().toLowerCase() ||
        typeof message !== 'string' || message.length > 256 || /[\x00-\x1f\x7f]/u.test(message) || raw.verified === false) return null;
    // true means the installed protocol reports a signature valid, not that
    // the server, key issuer, proxy, or account ownership is trusted.
    if (![true, null, undefined].includes(raw.verified)) return null;
    const signatureStatus = raw.verified === true ? 'verified' : 'unsigned_or_unknown';
    const uuid = normalizeUuid(raw.sender);
    if (raw.sender !== null && raw.sender !== undefined && !uuid) return null;
    const identity = uuid ? resolver.resolveUuid(uuid, getPlayers()) : null;
    if (uuid && !identity) return null;
    if (identity && identity.username !== sender) return null;
    const identityContext = identity ? resolver.issue(identity, signatureStatus) : null;
    return { sender: identity ? identity.username : sender, message, translation, identityContext };
  }
  function clear() { metadata = new WeakMap(); seen = new WeakSet(); }
  return { capture, consume, clear };
}
module.exports = { createChatIdentityBinding };
