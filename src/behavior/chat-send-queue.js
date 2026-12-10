'use strict';
const { performance } = require('node:perf_hooks');
function createChatSendQueue({
  send, intervalMs = 3500, maxQueued = 128, now = () => performance.now(),
  setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout,
  onEvent = () => {}, onFailure = () => {}, onDrop = () => {}
} = {}) {
  if (typeof send !== 'function' || !Number.isInteger(intervalMs) || intervalMs < 500 || intervalMs > 60000 ||
      !Number.isInteger(maxQueued) || maxQueued < 1 || maxQueued > 1024 || typeof now !== 'function' ||
      typeof setTimeoutImpl !== 'function' || typeof clearTimeoutImpl !== 'function' ||
      typeof onEvent !== 'function' || typeof onFailure !== 'function' || typeof onDrop !== 'function') {
    throw new TypeError('Invalid chat send queue configuration');
  }
  const queue = [];
  let timer = null, closed = false, dispatching = false, lastDispatchAt = null;
  let sent = 0, failed = 0, dropped = 0, sequence = 0;
  function emit(event, item, extra = {}) {
    try { onEvent(event, { queueDepth: queue.length, messageLength: item && item.message.length || 0, intervalMs, ...extra }); } catch (_) {}
  }
  function notifyDrop(item, reason) {
    dropped++; emit('dropped', item, { reason });
    try { onDrop(item, reason); } catch (_) {}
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
    dispatching = true; lastDispatchAt = time;
    try {
      const result = send(item.message, item.metadata);
      if (result === false) throw Object.assign(new Error('Chat sender rejected the message'), { code: 'CHAT_SEND_REJECTED' });
      sent++; emit('submitted', item);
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
    if (queue.length >= maxQueued) { emit('rejected', { message }, { reason: 'queue_full' }); return false; }
    const item = { id: ++sequence, message, metadata: metadata || {} };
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
    return { closed, queued: queue.length, dispatching, sent, failed, dropped, intervalMs, lastDispatchAt,
      nextDispatchAt: lastDispatchAt === null ? null : lastDispatchAt + intervalMs };
  }
  return { enqueue, clear, close, status };
}
module.exports = { createChatSendQueue };
