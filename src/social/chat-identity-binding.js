'use strict';
const { normalizeUuid } = require('./identity');
const { inspectChatText } = require('./bounded-chat-text');
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;

// Mineflayer 4.39 emits message, then messagestr; its pattern handler emits
// chat with exactly that same ChatMessage object. WeakMap avoids text/time
// correlation and never retains an unbounded history of message bodies.
function createChatIdentityBinding({ resolver, getPlayers, getBotName } = {}) {
  if (!resolver || typeof resolver.resolveUuid !== 'function' || typeof getPlayers !== 'function' || typeof getBotName !== 'function') throw TypeError('Invalid chat identity binding');
  let metadata = new WeakMap(), seen = new WeakSet(), incomingSeen = new WeakSet(), eventRefs = new WeakMap();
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
  // A system-chat name is only a roster match, never proof of authorship.
  // Recognize a bounded header followed by a separator; do not search the
  // message body for a convenient online username.
  function consumeMessage({ message, position, senderUuid, verified } = {}) {
    const reject = (reason, diagnosticReason = reason, componentNodes = null) => ({ event: null, reason, diagnosticReason, componentNodes });
    if (!message || typeof message !== 'object') return reject('invalid_message');
    if (incomingSeen.has(message)) return reject('duplicate_event');
    incomingSeen.add(message);
    if (!['chat', 'system'].includes(position)) return reject('unsupported_position');
    // Preserve the existing public-chat restriction; a whisper or team-chat
    // translation must not trigger a public response.
    if (position === 'chat' && message.translate !== 'chat.type.text') return reject('unsupported_chat_type');
    if (position === 'chat' && (verified === false || ![true, null, undefined].includes(verified))) return reject('invalid_signature');
    const botName = getBotName();
    if (!PLAYER.test(botName || '')) return reject('bot_not_ready');
    let text;
    try {
      if (position === 'system') {
        const parsed = inspectChatText(message.json);
        if (parsed.reason) return reject('invalid_message', parsed.reason, parsed.nodeCount);
        text = parsed.text;
      } else text = message.toString();
    } catch (_) { return reject('invalid_message'); }
    if (typeof text !== 'string' || !text || text === '[object Object]' || text.length > 2048 || /[\x00-\x1f\x7f]/u.test(text)) return reject('invalid_message');
    text = text.replace(/§[0-9a-fk-orx]/giu, '').replace(/\s+/gu, ' ').trim();
    const escapedBot = botName.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const mention = new RegExp('(^|[^A-Za-z0-9_])(@?' + escapedBot + ')(?=$|[^A-Za-z0-9_])', 'iu');
    if (!mention.test(text)) return reject('mention_missing');
    let leadingMention = false;
    const leading = new RegExp('^@' + escapedBot + '(?=$|[\\s,:!?])\\s*[, :!?]*\\s*', 'iu').exec(text);
    if (leading) { text = text.slice(leading[0].length); leadingMention = true; }
    const header = /^(?:\[[^\]\r\n]{1,48}\]\s*){0,3}(?:<([A-Za-z0-9_]{1,16})>\s*|([A-Za-z0-9_]{1,16})\s*[:：»›|?\-–—>]+\s*)/u.exec(text);
    const headerName = header && (header[1] || header[2]);
    const players = getPlayers();
    if (!players || typeof players !== 'object' || Array.isArray(players)) return reject('roster_unavailable');
    const entries = Object.values(players);
    if (entries.length > 512) return reject('ambiguous_sender');
    let identity, player, source;
    if (position === 'chat') {
      const uuid = normalizeUuid(senderUuid);
      if (!uuid) return reject('invalid_packet_uuid');
      identity = resolver.resolveUuid(uuid, players);
      if (!identity) return reject('sender_not_found');
      player = players[identity.username];
      if (headerName && headerName.toLowerCase() !== identity.username.toLowerCase()) return reject('ambiguous_sender');
      source = 'player_chat_packet';
    } else {
      if (!headerName) return reject('sender_header_unavailable');
      const matches = entries.filter(p => p && typeof p.username === 'string' && p.username.toLowerCase() === headerName.toLowerCase());
      if (matches.length === 0) return reject('sender_not_found');
      if (matches.length !== 1) return reject('ambiguous_sender');
      player = matches[0];
      if (!PLAYER.test(player.username) || players[player.username] !== player) return reject('sender_not_found');
      if (player.uuid === undefined || player.uuid === null || player.uuid === '') return reject('uuid_missing');
      const uuid = normalizeUuid(player.uuid);
      if (!uuid) return reject('invalid_uuid');
      identity = resolver.resolveUuid(uuid, players);
      if (!identity || identity.username !== player.username) return reject('ambiguous_sender');
      source = 'system_chat_roster_resolved';
    }
    if (!player || identity.username.toLowerCase() === botName.toLowerCase()) return reject('self_message');
    let body = header ? text.slice(header[0].length) : text;
    if (!leadingMention) {
      const hit = mention.exec(body);
      if (!hit) return reject('mention_missing');
      const start = hit.index + hit[1].length;
      body = (body.slice(0, start) + ' ' + body.slice(start + hit[2].length));
    }
    body = body.replace(/^[\s:：<>\[\](){}»›|!?.,\-–—•·]+/u, '').replace(/\s+/gu, ' ').trim();
    if (!body || body.length > 240) return reject('body_unavailable');
    const identityContext = source === 'player_chat_packet' ? resolver.issue(identity, verified === true ? 'verified' : 'unsigned_or_unknown') : null;
    if (source === 'player_chat_packet' && !identityContext) return reject('sender_not_found');
    const event = { sender: identity.username, senderUuid: identity.uuid, message: '@' + botName + ' ' + body,
      body, translation: 'chat.type.text', source, identityResolution: source === 'player_chat_packet' ? 'protocol_uuid' : 'online_player_registry', identityContext };
    if (event.message.length > 256) return reject('body_unavailable');
    eventRefs.set(event, { player, sessionKey: identity.sessionKey });
    return { event, reason: null };
  }
  function isCurrentMessage(event) {
    const ref = event && eventRefs.get(event), players = getPlayers();
    if (!ref || !players || players[event.sender] !== ref.player) return false;
    const current = resolver.resolveUuid(event.senderUuid, players);
    return Boolean(current && current.username === event.sender && current.sessionKey === ref.sessionKey);
  }
  function clear() { metadata = new WeakMap(); seen = new WeakSet(); incomingSeen = new WeakSet(); eventRefs = new WeakMap(); }
  return { capture, consume, consumeMessage, isCurrentMessage, clear };
}
module.exports = { createChatIdentityBinding };
