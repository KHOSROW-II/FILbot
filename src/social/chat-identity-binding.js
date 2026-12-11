'use strict';
const { normalizeUuid } = require('./identity');
const { inspectChatText } = require('./bounded-chat-text');
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const MAX_FORMATTED_CHAT_CHARS = 2048;
const MAX_PLAYER_MESSAGE_CHARS = 240;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function cleanChatRemainder(value) {
  return String(value || '')
    .replace(/^\s*(?:says|said|whispers?|whispered)(?=$|\s)\s*/iu, '')
    .replace(/^[\s:：<>\[\](){}»›|!?.,\-–—•·]+/u, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

// Extract only the text addressed to this bot, not the server's rank/name
// decoration. The sender is already bound to the packet UUID before this runs.
function extractAddressedMessage(formattedText, sender, botName) {
  if (typeof formattedText !== 'string' || formattedText.length > MAX_FORMATTED_CHAT_CHARS ||
      !PLAYER.test(sender || '') || !PLAYER.test(botName || '')) return null;
  const text = formattedText
    .replace(/§[0-9a-fk-orx]/giu, '')
    .replace(/[\r\n\t]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!text || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(text)) return null;

  const mention = new RegExp('(^|[^A-Za-z0-9_])(@?' + escapeRegExp(botName) + ')(?=$|[^A-Za-z0-9_])', 'iu');
  const match = mention.exec(text);
  if (!match) return null;
  const mentionStart = match.index + match[1].length;
  const mentionEnd = mentionStart + match[2].length;
  const beforeMention = text.slice(0, mentionStart);
  const afterMention = text.slice(mentionEnd);

  // Formats such as "[Member] Alice ? @Bot message" and
  // "<Alice> message @Bot" are both handled without assuming one server's
  // exact delimiters. Only content after the protocol-bound sender is kept.
  const senderPattern = new RegExp('(^|[^A-Za-z0-9_])(' + escapeRegExp(sender) + ')(?=$|[^A-Za-z0-9_])', 'giu');
  let lastSenderMatch = null;
  for (const candidate of beforeMention.matchAll(senderPattern)) lastSenderMatch = candidate;
  const beforeBody = lastSenderMatch
    ? cleanChatRemainder(beforeMention.slice(lastSenderMatch.index + lastSenderMatch[0].length))
    : '';
  const afterBody = cleanChatRemainder(afterMention);
  const body = [beforeBody, afterBody].filter(Boolean).join(' ').trim();
  if (!body || body.length > MAX_PLAYER_MESSAGE_CHARS ||
      /[\x00-\x1f\x7f]/u.test(body)) return null;
  return body;
}

function createChatIdentityBinding({ resolver, getPlayers, getBotName, isConversationActive = () => false } = {}) {
  if (!resolver || typeof resolver.resolveUuid !== 'function' || typeof getPlayers !== 'function' || typeof getBotName !== 'function' || typeof isConversationActive !== 'function') throw TypeError('Invalid chat identity binding');
  let metadata = new WeakMap(), seen = new WeakSet(), incomingSeen = new WeakSet(), systemSeen = new WeakSet(), eventRefs = new WeakMap();

  // Resolve the sender of any public player-chat event, including messages that
  // are not addressed to the bot. Player packets require their protocol UUID;
  // server-decorated system chat requires a unique online-roster header match.
  function resolveIncomingSender({ message, position, senderUuid, verified } = {}) {
    if (!message || typeof message !== 'object') return null;
    const botName = getBotName();
    if (!PLAYER.test(botName || '')) return null;
    const players = getPlayers();
    if (!players || typeof players !== 'object' || Array.isArray(players)) return null;

    if (position === 'chat') {
      if (verified === false || ![true, null, undefined].includes(verified)) return null;
      const uuid = normalizeUuid(senderUuid);
      if (!uuid) return null;
      const identity = resolver.resolveUuid(uuid, players);
      if (!identity || identity.username.toLowerCase() === botName.toLowerCase()) return null;
      return identity;
    }

    if (position !== 'system') return null;
    let text;
    try {
      const inspected = inspectChatText(message.json);
      if (!inspected.text) return null;
      text = inspected.text;
    } catch (_) {
      return null;
    }
    if (typeof text !== 'string' || !text || text.length > MAX_FORMATTED_CHAT_CHARS ||
        /[\x00-\x1f\x7f]/u.test(text)) return null;

    text = text.replace(/§[0-9a-fk-orx]/giu, '').replace(/\s+/gu, ' ').trim();
    const header = /^(?:\[[^\]\r\n]{1,48}\]\s*){0,3}(?:<([A-Za-z0-9_]{1,16})>\s*|([A-Za-z0-9_]{1,16})\s*[:：»›|?\-–—>]+\s*)/u.exec(text);
    const headerName = header && (header[1] || header[2]);
    if (!headerName || Object.keys(players).length > 512) return null;

    const matches = Object.values(players).filter(player =>
      player && typeof player.username === 'string' &&
      player.username.toLowerCase() === headerName.toLowerCase()
    );
    if (matches.length !== 1) return null;
    const player = matches[0];
    if (!PLAYER.test(player.username || '') || players[player.username] !== player ||
        player.username.toLowerCase() === botName.toLowerCase()) return null;
    const uuid = normalizeUuid(player.uuid);
    if (!uuid) return null;
    const identity = resolver.resolveUuid(uuid, players);
    return identity && identity.username === player.username ? identity : null;
  }

  // Legacy Mineflayer chat-pattern correlation is retained for consumers that
  // still need it. AI routing uses consumeMessage() from the raw player packet.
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

  // This path is independent of Mineflayer's built-in "chat" pattern. Servers
  // may decorate public chat differently or not emit that legacy event at all.
  // The protocol sender UUID is the authority; the visible name is never used
  // to establish identity.
  function consumeMessage({ message, position, senderUuid, verified } = {}) {
    if (!message || typeof message !== 'object' || incomingSeen.has(message)) return null;
    incomingSeen.add(message);
    if (position !== 'chat' || verified === false || ![true, null, undefined].includes(verified)) return null;
    const uuid = normalizeUuid(senderUuid);
    if (!uuid) return null;
    const identity = resolver.resolveUuid(uuid, getPlayers());
    if (!identity) return null;
    const botName = getBotName();
    if (!PLAYER.test(botName || '') || identity.username.toLowerCase() === botName.toLowerCase()) return null;

    let formattedText;
    try {
      formattedText = typeof message === 'string' ? message : message.toString();
    } catch (_) {
      return null;
    }
    if (typeof formattedText !== 'string' || !formattedText || formattedText === '[object Object]') return null;
    const body = extractAddressedMessage(formattedText, identity.username, botName);
    if (!body) return null;

    const signatureStatus = verified === true ? 'verified' : 'unsigned_or_unknown';
    const identityContext = resolver.issue(identity, signatureStatus);
    // Downstream privacy and conversation handlers require an explicit bot
    // mention. Reintroduce a canonical marker only after UUID binding succeeds.
    const addressedMessage = '@' + botName + ' ' + body;
    if (addressedMessage.length > 256) return null;
    return {
      sender: identity.username,
      message: addressedMessage,
      translation: 'player_chat',
      identityContext
    };
  }

  // A system-chat name is only a roster match, never proof of authorship.
  // Recognize a bounded header followed by a separator; do not search the
  // message body for a convenient online username.
  function consumeIncoming({ message, position, senderUuid, verified } = {}) {
    const reject = reason => ({ event: null, reason });
    if (!message || typeof message !== 'object') return reject('invalid_message');
    if (systemSeen.has(message)) return reject('duplicate_event');
    systemSeen.add(message);
    if (!['chat', 'system'].includes(position)) return reject('unsupported_position');
    // Keep the existing player-packet parser and all its server-format support.
    if (position === 'chat') {
      if (typeof message.translate === 'string' && /^(?:commands\\.message|chat\\.type\\.team)/u.test(message.translate)) return reject('unsupported_chat_type');
      if (verified === false || ![true, null, undefined].includes(verified)) return reject('invalid_signature');
      const uuid = normalizeUuid(senderUuid);
      if (!uuid) return reject('invalid_packet_uuid');
      const players = getPlayers();
      const identity = resolver.resolveUuid(uuid, players);
      if (!identity) return reject('sender_not_found');
      const botName = getBotName();
      if (!PLAYER.test(botName || '')) return reject('bot_not_ready');
      let formattedText = '';
      try { formattedText = typeof message === 'string' ? message : message.toString(); } catch (_) {}
      if (!formattedText || formattedText === '[object Object]') return reject('body_unavailable');
      // Append a synthetic marker solely to reuse the strict header/body parser.
      // The marker is added after UUID binding and is never used as identity proof.
      const body = extractAddressedMessage(formattedText + ' @' + botName, identity.username, botName);
      if (!body) return reject('body_unavailable');
      const identityContext = resolver.issue(identity, verified === true ? 'verified' : 'unsigned_or_unknown');
      const event = { sender: identity.username, message: '@' + botName + ' ' + body,
        body, translation: 'player_chat', identityContext };
      if (event.message.length > 256) return reject('body_unavailable');
      event.senderUuid = identity.uuid; event.source = 'player_chat_packet';
      event.identityResolution = 'protocol_uuid';
      eventRefs.set(event, { player: players[identity.username], sessionKey: identity.sessionKey });
      return { event, reason: null };
    }
    const botName = getBotName();
      if (!PLAYER.test(botName || '')) return reject('bot_not_ready');
      let event = consumeMessage({ message, position, senderUuid, verified });
      if (!event) {
        let formattedText = '';
        try { formattedText = typeof message === 'string' ? message : message.toString(); } catch (_) {}
        const hasMention = new RegExp('(^|[^A-Za-z0-9_])@?' + escapeRegExp(botName) + '(?=$|[^A-Za-z0-9_])', 'iu').test(formattedText);
        let active = false; try { active = !hasMention && isConversationActive(identity.username) === true; } catch (_) {}
        if (active && formattedText) {
          const body = extractAddressedMessage(formattedText + ' @' + botName, identity.username, botName);
          if (body) event = { sender: identity.username, message: '@' + botName + ' ' + body,
            translation: 'player_chat', identityContext: resolver.issue(identity, verified === true ? 'verified' : 'unsigned_or_unknown') };
        }
      }
      if (!event) return reject('player_chat_unbound_or_unaddressed');
      const player = players && players[event.sender];
      if (!player || !identity || identity.username !== event.sender || !event.identityContext) return reject('sender_not_found');
      event.senderUuid = identity.uuid; event.source = 'player_chat_packet';
      event.identityResolution = 'protocol_uuid'; event.body = event.message.slice(getBotName().length + 2);
      eventRefs.set(event, { player, sessionKey: identity.sessionKey });
      return { event, reason: null };
    }
    const botName = getBotName();
    if (!PLAYER.test(botName || '')) return reject('bot_not_ready');
    let text;
    try {
      if (position === 'system') {
        const inspected = inspectChatText(message.json);
        if (!inspected.text) return reject(inspected.reason || 'invalid_message');
        text = inspected.text;
      } else {
        text = message.toString();
      }
    } catch (_) { return reject('invalid_message'); }
    if (typeof text !== 'string' || !text || text === '[object Object]' || /[\x00-\x1f\x7f]/u.test(text)) return reject('invalid_message');
    if (text.length > MAX_FORMATTED_CHAT_CHARS) return reject('formatted_text_too_long');
    text = text.replace(/§[0-9a-fk-orx]/giu, '').replace(/\s+/gu, ' ').trim();
    const escapedBot = botName.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const mention = new RegExp('(^|[^A-Za-z0-9_])(@?' + escapedBot + ')(?=$|[^A-Za-z0-9_])', 'iu');
    const hasMention = mention.test(text);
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
    if (!player || identity.username.toLowerCase() === botName.toLowerCase()) return reject('self_message');
    let body = header ? text.slice(header[0].length) : text;
    if (!leadingMention) {
      const hit = mention.exec(body);
      if (hit) {
        const start = hit.index + hit[1].length;
        body = (body.slice(0, start) + ' ' + body.slice(start + hit[2].length));
      }
    }
    body = body.replace(/^[\s:：<>\[\](){}»›|!?.,\-–—•·]+/u, '').replace(/\s+/gu, ' ').trim();
    if (!body || body.length > 240) return reject('body_unavailable');
    const identityContext = null;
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
  function clear() { metadata = new WeakMap(); seen = new WeakSet(); incomingSeen = new WeakSet(); systemSeen = new WeakSet(); eventRefs = new WeakMap(); }
  return { capture, consume, consumeMessage, consumeIncoming, resolveIncomingSender, isCurrentMessage, clear };
}
module.exports = { createChatIdentityBinding };
