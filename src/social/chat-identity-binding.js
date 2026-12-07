'use strict';
const { normalizeUuid } = require('./identity');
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

function createChatIdentityBinding({ resolver, getPlayers, getBotName } = {}) {
  if (!resolver || typeof resolver.resolveUuid !== 'function' || typeof getPlayers !== 'function' || typeof getBotName !== 'function') throw TypeError('Invalid chat identity binding');
  let metadata = new WeakMap(), seen = new WeakSet(), incomingSeen = new WeakSet();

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

  function clear() { metadata = new WeakMap(); seen = new WeakSet(); incomingSeen = new WeakSet(); }
  return { capture, consume, consumeMessage, clear };
}
module.exports = { createChatIdentityBinding };
