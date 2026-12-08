'use strict';
const CHAT_PACKETS = new Set(['chat', 'chat_message', 'chat_preview', 'chat_command', 'chat_command_signed']);
function packetDetails(name, params) {
  if (!CHAT_PACKETS.has(name)) return null;
  if (name === 'chat' || name === 'chat_message' || name === 'chat_preview') return { kind: name === 'chat_preview' ? 'preview' : 'message', message: params && params.message };
  return { kind: 'command', message: typeof (params && params.command) === 'string' ? '/' + params.command : null };
}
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
function createChatTransportMonitor(bot, {
  onEvent = () => {}, onIncoming = () => {}, log = () => {}, timeoutMs = 10000, now = Date.now,
  setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout, botName = bot && bot.username
} = {}) {
  const client = bot && bot._client;
  if (!client || typeof client.write !== 'function' || typeof client.on !== 'function' ||
      typeof onEvent !== 'function' || typeof onIncoming !== 'function' || typeof log !== 'function' ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000 ||
      typeof now !== 'function') throw new TypeError('Invalid chat transport monitor configuration');
  const originalWrite = client.write;
  const originalChat = typeof client.chat === 'function' ? client.chat : null;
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
  function handleEcho(packet) {
    if (closed || !packet || typeof packet !== 'object') return;
    const sender = normalizeUuid(packet.sender || packet.senderUuid);
    const text = typeof packet.plainMessage === 'string' ? packet.plainMessage :
      typeof packet.message === 'string' ? packet.message : null;
    if (sender && text) {
      const expected = firstPending(text);
      if (expected && expected.packetSubmitted && selfUuids().has(sender)) confirm(expected, 'player_chat');
    }
    if (typeof packet.plainMessage === 'string') {
      try {
        onIncoming({ senderUuid: normalizeUuid(packet.sender || packet.senderUuid), message: packet.plainMessage,
          verified: packet.verified, chatType: packet.type || null });
      } catch (_) {}
    }
  }
  function handleSystemChat(packet) {
    if (closed || !packet || typeof packet !== 'object' || packet.positionId !== 1) return;
    const text = flattenFormattedMessage(packet.formattedMessage);
    if (!text) return;
    for (const queue of pending.values()) {
      const item = queue[0];
      if (item && item.packetSubmitted && isSelfLabelledEcho(text, botName, item.message)) {
        confirm(item, 'system_chat_self_labelled');
        return;
      }
    }
  }
  function monitoredWrite(name, params) {
    const details = packetDetails(name, params);
    if (!details) return originalWrite.call(this, name, params);
    const message = typeof details.message === 'string' ? details.message : null;
    const expected = message && details.kind === 'message' ? firstPending(message) : null;
    const serializerWritable = Boolean(client.serializer && client.serializer.writable);
    const socketWritable = !client.socket || (client.socket.writable && !client.socket.destroyed);
    const writable = client.state === 'play' && !client.ended && serializerWritable && socketWritable;
    const metadata = { kind: details.kind, messageLength: message === null ? 0 : message.length,
      protocolState: typeof client.state === 'string' ? client.state : 'unknown' };
    if (!writable) {
      emit('warn', 'CHAT_PACKET_NOT_SUBMITTED', metadata);
      try { log('WARN', 'Minecraft chat packet was not submitted because the protocol transport was not writable.'); } catch (_) {}
      return originalWrite.call(this, name, params);
    }
    try {
      const result = originalWrite.call(this, name, params);
      if (details.kind === 'preview') emit('info', 'CHAT_PREVIEW_REQUESTED', metadata);
      else {
        if (expected) expected.packetSubmitted = true;
        emit('info', 'CHAT_PACKET_SUBMITTED', metadata);
      }
      return result;
    } catch (error) {
      emit('error', 'CHAT_PACKET_SUBMIT_FAILED', { ...metadata, error });
      try { log('WARN', 'Minecraft protocol threw while submitting an outbound chat packet.'); } catch (_) {}
      throw error;
    }
  }
  client.write = monitoredWrite;
  let monitoredChat = null;
  if (originalChat) {
    monitoredChat = function monitoredClientChat(message, ...args) {
      try { return originalChat.call(this, message, ...args); }
      catch (error) {
        emit('error', 'CHAT_CLIENT_API_FAILED', { messageLength: typeof message === 'string' ? message.length : 0, error });
        try { log('WARN', 'Minecraft chat API threw while preparing the outbound message; the queued send was not completed.'); } catch (_) {}
        return undefined;
      }
    };
    client.chat = monitoredChat;
  }
  client.on('playerChat', handleEcho);
  client.on('systemChat', handleSystemChat);
  function expectEcho(message, onConfirmed = null) {
    if (closed || typeof message !== 'string' || !message || message.startsWith('/') || message.length > 256) return () => {};
    const item = { message, onConfirmed, queuedAt: now(), packetSubmitted: false, timer: null };
    const queue = pending.get(message) || [];
    queue.push(item); pending.set(message, queue);
    item.timer = setTimeoutImpl(() => {
      if (closed || !pending.get(message) || !pending.get(message).includes(item)) return;
      const durationMs = Math.max(0, now() - item.queuedAt);
      remove(item);
      const event = item.packetSubmitted ? 'CHAT_SERVER_ECHO_NOT_OBSERVED' : 'CHAT_PACKET_NOT_OBSERVED';
      emit('warn', event, { messageLength: message.length, durationMs });
      try {
        log('WARN', item.packetSubmitted
          ? 'Chat packet reached the local protocol writer, but no server echo was observed; delivery remains unconfirmed.'
          : 'Mineflayer queued the chat call, but no outbound chat packet reached the protocol writer.');
      } catch (_) {}
    }, timeoutMs);
    if (item.timer && typeof item.timer.unref === 'function') item.timer.unref();
    return () => remove(item);
  }
  function close() {
    if (closed) return;
    closed = true;
    client.removeListener('playerChat', handleEcho);
    client.removeListener('systemChat', handleSystemChat);
    if (client.write === monitoredWrite) client.write = originalWrite;
    if (monitoredChat && client.chat === monitoredChat) client.chat = originalChat;
    for (const queue of pending.values()) for (const item of queue) clearTimeoutImpl(item.timer);
    pending.clear();
  }
  return { expectEcho, close, status: () => ({ pendingEchoes: [...pending.values()].reduce((sum, queue) => sum + queue.length, 0), closed }) };
}
module.exports = { createChatTransportMonitor, packetDetails, normalizeUuid, componentText, isSelfLabelledEcho };
