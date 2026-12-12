'use strict';
const { performance } = require('node:perf_hooks');
function createChatSendQueue({
  send, intervalMs = 3500, playerCooldownMs = 0, maxQueued = 128, now = () => performance.now(),
  setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout,
  onEvent = () => {}, onFailure = () => {}, onDrop = () => {}
} = {}) {
  if (typeof send !== 'function' || !Number.isInteger(intervalMs) || intervalMs < 500 || intervalMs > 60000 ||
      !Number.isInteger(playerCooldownMs) || playerCooldownMs < 0 || playerCooldownMs > 600000 ||
      !Number.isInteger(maxQueued) || maxQueued < 1 || maxQueued > 1024 || typeof now !== 'function' ||
      typeof setTimeoutImpl !== 'function' || typeof clearTimeoutImpl !== 'function' ||
      typeof onEvent !== 'function' || typeof onFailure !== 'function' || typeof onDrop !== 'function') {
    throw new TypeError('Invalid chat send queue configuration');
  }
  const queue = [];
  const lastSentByPlayer = new Map();
  let timer = null, closed = false, dispatching = false, lastDispatchAt = null;
  let sent = 0, failed = 0, dropped = 0, sequence = 0;
  function emit(event, item, extra = {}) {
    try { onEvent(event, { queueDepth: queue.length, messageLength: item && item.message.length || 0, intervalMs, playerCooldownMs, ...extra }); } catch (_) {}
  }
  function notifyDrop(item, reason) {
    dropped++; emit('dropped', item, { reason });
    try { onDrop(item, reason); } catch (_) {}
  }
  function cooldownKey(item) {
    const value = item && item.metadata && item.metadata.cooldownKey;
    return typeof value === 'string' ? value.trim().toLowerCase() : '';
  }
  function schedule() {
    if (closed || dispatching || timer !== null || !queue.length) return;
    const time = now();
    if (!Number.isFinite(time)) {
      const item = queue.shift();
      const error = Object.assign(new Error('Chat queue clock is unavailable'), { code: 'CHAT_QUEUE_CLOCK_INVALID' });
      failed++; emit('failed', item, { reason: 'clock_invalid' });
      try { onFailure(item, error); } catch (_) {}
      schedule();
      return;
    }
    const delay = lastDispatchAt === null ? 0 : Math.max(0, intervalMs - (time - lastDispatchAt));
    timer = setTimeoutImpl(() => { timer = null; dispatch(); }, delay);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }
  function dispatch() {
    if (closed || dispatching || !queue.length) return;
    const time = now();
    if (!Number.isFinite(time)) { schedule(); return; }
    if (lastDispatchAt !== null && time - lastDispatchAt < intervalMs) { schedule(); return; }
    const item = queue.shift();
    const key = cooldownKey(item);
    const lastPlayerSend = key ? lastSentByPlayer.get(key) : undefined;
    if (playerCooldownMs > 0 && lastPlayerSend !== undefined &&
        (time < lastPlayerSend || time - lastPlayerSend < playerCooldownMs)) {
      // A response that reaches its send slot during the player's cooldown is
      // stale for public chat. Drop it; never delay it and surprise the player later.
      notifyDrop(item, 'player_cooldown');
      schedule();
      return;
    }
    dispatching = true; lastDispatchAt = time;
    try {
      const result = send(item.message, item.metadata);
      if (result === false) throw Object.assign(new Error('Chat sender rejected the message'), { code: 'CHAT_SEND_REJECTED' });
      sent++;
      if (playerCooldownMs > 0 && key) {
        lastSentByPlayer.delete(key); lastSentByPlayer.set(key, time);
        while (lastSentByPlayer.size > 256) lastSentByPlayer.delete(lastSentByPlayer.keys().next().value);
      }
      emit('submitted', item);
      if (typeof item.metadata.onSubmitted === 'function') {
        try { item.metadata.onSubmitted({ id: item.id, message: item.message }); } catch (_) {}
      }
    } catch (error) {
      failed++; emit('failed', item, { reason: 'send_failed' });
      try { onFailure(item, error); } catch (_) {}
    } finally { dispatching = false; schedule(); }
  }
  function enqueue(message, metadata = null) {
    if (closed || typeof message !== 'string' || !message ||
        (metadata !== null && (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)))) return false;
    const item = { id: ++sequence, message, metadata: metadata || {} };
    const key = cooldownKey(item), time = now(), lastPlayerSend = key ? lastSentByPlayer.get(key) : undefined;
    if (playerCooldownMs > 0 && key && Number.isFinite(time) && lastPlayerSend !== undefined &&
        (time < lastPlayerSend || time - lastPlayerSend < playerCooldownMs)) {
      // Reject immediately when cooldown is already active. The item never
      // enters the FIFO and onDrop/onFailure remain internal callbacks.
      notifyDrop(item, 'player_cooldown');
      return false;
    }
    if (queue.length >= maxQueued) { emit('rejected', item, { reason: 'queue_full' }); return false; }
    queue.push(item); emit('queued', item); schedule(); return true;
  }
  function clear(reason = 'cleared') {
    if (timer !== null) clearTimeoutImpl(timer);
    timer = null;
    const items = queue.splice(0);
    for (const item of items) notifyDrop(item, reason);
    return items.length;
  }
  function close(reason = 'closed') {
    if (closed) return 0;
    closed = true;
    return clear(reason);
  }
  function status() {
    return { closed, queued: queue.length, dispatching, sent, failed, dropped, intervalMs, playerCooldownMs, lastDispatchAt,
      nextDispatchAt: lastDispatchAt === null ? null : lastDispatchAt + intervalMs };
  }
  return { enqueue, clear, close, status };
}
module.exports = { createChatSendQueue };
