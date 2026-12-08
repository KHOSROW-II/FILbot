'use strict';
const CHAT_PACKETS = new Set(['chat', 'chat_message', 'chat_preview', 'chat_command', 'chat_command_signed']);
function packetDetails(name, params) {
  if (!CHAT_PACKETS.has(name)) return null;
  if (name === 'chat' || name === 'chat_message' || name === 'chat_preview') return { kind: name === 'chat_preview' ? 'preview' : 'message', message: params && params.message };
  return { kind: 'command', message: typeof (params && params.command) === 'string' ? '/' + params.command : null };
}
function normalizeUuid(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.replace(/-/gu, '').toLowerCase();
  return /^[a-f0-9]{32}$/u.test(normalized) ? normalized : null;
}
function createChatTransportMonitor(bot, {
  onEvent = () => {}, log = () => {}, timeoutMs = 10000, now = Date.now,
  setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout
} = {}) {
  const client = bot && bot._client;
  if (!client || typeof client.write !== 'function' || typeof client.on !== 'function' ||
      typeof onEvent !== 'function' || typeof log !== 'function' ||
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
  function localUuid() {
    return normalizeUuid(client.uuid || bot.uuid || (bot.player && bot.player.uuid) || (bot.entity && bot.entity.uuid));
  }
  function handleEcho(packet) {
    if (closed || !packet || typeof packet !== 'object') return;
    const sender = normalizeUuid(packet.sender || packet.senderUuid), self = localUuid();
    if (!sender || !self || sender !== self || typeof packet.plainMessage !== 'string') return;
    const item = firstPending(packet.plainMessage);
    if (!item) return;
    const durationMs = Math.max(0, now() - item.queuedAt);
    remove(item);
    emit('info', 'CHAT_SERVER_ECHO_OBSERVED', { messageLength: packet.plainMessage.length, durationMs });
    try { log('CHAT', 'Server echoed the bot chat message.'); } catch (_) {}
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
        // Mineflayer's internal sendChain does not expose its Promise to bot.chat().
        // Swallow after recording the failure so one bad send cannot poison later sends.
        return undefined;
      }
    };
    client.chat = monitoredChat;
  }
  client.on('playerChat', handleEcho);
  function expectEcho(message) {
    if (closed || typeof message !== 'string' || !message || message.startsWith('/') || message.length > 256) return () => {};
    const item = { message, queuedAt: now(), packetSubmitted: false, timer: null };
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
          ? 'Chat packet reached the local protocol writer, but no self-echo from the server was observed; delivery remains unconfirmed.'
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
    if (client.write === monitoredWrite) client.write = originalWrite;
    if (monitoredChat && client.chat === monitoredChat) client.chat = originalChat;
    for (const queue of pending.values()) for (const item of queue) clearTimeoutImpl(item.timer);
    pending.clear();
  }
  return { expectEcho, close, status: () => ({ pendingEchoes: [...pending.values()].reduce((sum, queue) => sum + queue.length, 0), closed }) };
}
module.exports = { createChatTransportMonitor, packetDetails, normalizeUuid };
