'use strict';

function normalizeUuid(value) {
  if (typeof value === 'string') {
    const normalized = value.replace(/-/gu, '').toLowerCase();
    return /^[a-f0-9]{32}$/u.test(normalized) ? normalized : null;
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    if (value.byteLength !== 16) return null;
    return Buffer.from(value).toString('hex');
  }
  return null;
}

function componentText(value, depth = 0) {
  if (depth > 20 || value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.slice(0, 64).map(item => componentText(item, depth + 1)).join('');
  if (typeof value !== 'object') return '';
  if (typeof value.type === 'string' && Object.hasOwn(value, 'value')) return componentText(value.value, depth + 1);
  if (Object.hasOwn(value, 'text')) return componentText(value.text, depth + 1) + componentText(value.extra, depth + 1);
  if (Object.hasOwn(value, 'translate')) return componentText(value.fallback || value.translate, depth + 1) +
    componentText(value.with, depth + 1) + componentText(value.extra, depth + 1);
  if (Object.hasOwn(value, 'extra')) return componentText(value.extra, depth + 1);
  return '';
}

function flattenFormattedMessage(value) {
  let component = value;
  if (typeof component === 'string') { try { component = JSON.parse(component); } catch (_) {} }
  return componentText(component).replace(/§[0-9a-fk-orx]/giu, '').replace(/\s+/gu, ' ').trim();
}

function isSelfLabelledEcho(formatted, botName, message) {
  if (typeof formatted !== 'string' || typeof botName !== 'string' || !/^[A-Za-z0-9_]{1,16}$/u.test(botName) || typeof message !== 'string') return false;
  const match = new RegExp('(^|[^A-Za-z0-9_])' + botName + '(?=$|[^A-Za-z0-9_])', 'iu').exec(formatted);
  if (!match) return false;
  const start = match.index + match[1].length + botName.length;
  const body = formatted.slice(start).replace(/^[\s:：»›|>[\](){}\-–—]+/u, '').trim();
  return body === message;
}

// This monitor only observes incoming server echoes. Outbound messages always
// go through Mineflayer's public bot.chat() API; this module never patches
// client.write/client.chat and never constructs or submits protocol packets.
function createChatTransportMonitor(bot, {
  onEvent = () => {}, onIncoming = () => {}, log = () => {}, timeoutMs = 10000, now = Date.now,
  setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout, botName = bot && bot.username
} = {}) {
  const client = bot && bot._client;
  if (!client || typeof client.on !== 'function' || typeof client.removeListener !== 'function' ||
      typeof onEvent !== 'function' || typeof onIncoming !== 'function' || typeof log !== 'function' ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000 ||
      typeof now !== 'function') throw new TypeError('Invalid chat echo monitor configuration');

  const pending = new Map();
  let closed = false;
  function emit(level, event, context = {}) { try { onEvent(level, event, context); } catch (_) {} }
  function remove(item) {
    const queue = pending.get(item.message);
    if (!queue) return;
    const index = queue.indexOf(item);
    if (index >= 0) queue.splice(index, 1);
    if (!queue.length) pending.delete(item.message);
    clearTimeoutImpl(item.timer);
  }
  function firstPending(message) {
    const queue = pending.get(message);
    return queue && queue.length ? queue[0] : null;
  }
  function selfUuids() {
    const ownPlayer = bot && bot.players && bot.username ? bot.players[bot.username] : null;
    return new Set([client.uuid, bot && bot.uuid, bot && bot.player && bot.player.uuid,
      bot && bot.entity && bot.entity.uuid, ownPlayer && ownPlayer.uuid].map(normalizeUuid).filter(Boolean));
  }
  function confirm(item, source) {
    const durationMs = Math.max(0, now() - item.queuedAt);
    remove(item);
    emit('info', 'CHAT_SERVER_ECHO_OBSERVED', {
      messageLength: item.message.length, durationMs, source,
      identity: source === 'player_chat' ? 'sender_uuid_match' : 'self_name_header_match'
    });
    try { log('CHAT', source === 'player_chat'
      ? 'Server echoed the bot chat message with the bot sender UUID.'
      : 'Server echoed the bot chat text with the bot username header.'); } catch (_) {}
    if (typeof item.onConfirmed === 'function') {
      try { Promise.resolve(item.onConfirmed({ source, durationMs })).catch(() => {}); } catch (_) {}
    }
  }
  function handleEcho(event) {
    if (closed || !event || typeof event !== 'object') return;
    const sender = normalizeUuid(event.sender || event.senderUuid);
    const text = typeof event.plainMessage === 'string' ? event.plainMessage :
      typeof event.message === 'string' ? event.message : null;
    if (sender && text) {
      const expected = firstPending(text);
      if (expected && selfUuids().has(sender)) confirm(expected, 'player_chat');
    }
    if (typeof event.plainMessage === 'string') {
      try {
        onIncoming({ senderUuid: normalizeUuid(event.sender || event.senderUuid), message: event.plainMessage,
          verified: event.verified, chatType: event.type || null });
      } catch (_) {}
    }
  }
  function handleSystemChat(event) {
    if (closed || !event || typeof event !== 'object' || event.positionId !== 1) return;
    const text = flattenFormattedMessage(event.formattedMessage);
    if (!text) return;
    for (const queue of pending.values()) {
      const item = queue[0];
      if (item && isSelfLabelledEcho(text, botName, item.message)) {
        confirm(item, 'system_chat_self_labelled');
        return;
      }
    }
  }

  // Mineflayer also emits a normalized message event after parsing playerChat
  // and systemChat packets. Use it as a fallback for server/proxy variants
  // whose raw packet fields differ, without trusting another player's UUID.
  function handleBotMessage(message, position, sender) {
    if (closed || !message || typeof message.toString !== 'function') return;
    const text = String(message.toString()).replace(/\s+/gu, ' ').trim();
    if (!text) return;
    if (position === 'chat') {
      const uuid = normalizeUuid(sender);
      if (!uuid || !selfUuids().has(uuid)) return;
      const direct = firstPending(text);
      if (direct) { confirm(direct, 'bot_message_player_chat'); return; }
      for (const queue of pending.values()) {
        const item = queue[0];
        if (item && isSelfLabelledEcho(text, botName, item.message)) {
          confirm(item, 'bot_message_player_chat');
          return;
        }
      }
      return;
    }
    if (position === 'system') {
      for (const queue of pending.values()) {
        const item = queue[0];
        if (item && isSelfLabelledEcho(text, botName, item.message)) {
          confirm(item, 'bot_message_system_chat');
          return;
        }
      }
    }
  }

  client.on('playerChat', handleEcho);
  client.on('systemChat', handleSystemChat);
  const canObserveBotMessages = Boolean(bot && typeof bot.on === 'function' && typeof bot.removeListener === 'function');
  if (canObserveBotMessages) bot.on('message', handleBotMessage);

  function expectEcho(message, onConfirmed = null) {
    if (closed || typeof message !== 'string' || !message || message.startsWith('/') || message.length > 256) return () => {};
    const item = { message, onConfirmed, queuedAt: now(), timer: null };
    const queue = pending.get(message) || [];
    queue.push(item); pending.set(message, queue);
    item.timer = setTimeoutImpl(() => {
      if (closed || !pending.get(message) || !pending.get(message).includes(item)) return;
      const durationMs = Math.max(0, now() - item.queuedAt);
      remove(item);
      emit('warn', 'CHAT_SERVER_ECHO_NOT_OBSERVED', { messageLength: message.length, durationMs });
      try { log('WARN', 'Mineflayer wrote the outgoing chat packet, but the server returned no matching chat echo; delivery is unconfirmed. Check server mute, chat filtering, or server-side rejection.'); } catch (_) {}
    }, timeoutMs);
    if (item.timer && typeof item.timer.unref === 'function') item.timer.unref();
    return () => remove(item);
  }

  function close() {
    if (closed) return;
    closed = true;
    client.removeListener('playerChat', handleEcho);
    client.removeListener('systemChat', handleSystemChat);
    if (canObserveBotMessages) bot.removeListener('message', handleBotMessage);
    for (const queue of pending.values()) for (const item of queue) clearTimeoutImpl(item.timer);
    pending.clear();
  }

  return {
    expectEcho,
    close,
    status: () => ({ pendingEchoes: [...pending.values()].reduce((sum, queue) => sum + queue.length, 0), closed })
  };
}

module.exports = { createChatTransportMonitor, normalizeUuid, componentText, isSelfLabelledEcho };
