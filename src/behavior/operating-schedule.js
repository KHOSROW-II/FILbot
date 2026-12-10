'use strict';

const TIME = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/u;

function parseClock(value, label) {
  if (typeof value !== 'string' || !TIME.test(value)) throw new TypeError(label + ' must use HH:MM (24-hour) format');
  const [hour, minute] = value.split(':').map(Number);
  return hour * 60 + minute;
}

function isOnlineAt(date, { onlineTime = '12:00', offlineTime = '00:00', timeZone = 'system' } = {}) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) throw new TypeError('Invalid schedule date');
  const start = parseClock(onlineTime, 'onlineTime');
  const end = parseClock(offlineTime, 'offlineTime');
  if (start === end) throw new TypeError('Online and offline times must be different');
  const options = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  if (timeZone && timeZone !== 'system') options.timeZone = timeZone;
  let parts;
  try { parts = new Intl.DateTimeFormat('en-GB', options).formatToParts(date); }
  catch (_) { throw new TypeError('Invalid schedule time zone'); }
  const hour = Number(parts.find(part => part.type === 'hour').value);
  const minute = Number(parts.find(part => part.type === 'minute').value);
  const current = hour * 60 + minute;
  return start < end ? current >= start && current < end : current >= start || current < end;
}

function createOperatingSchedule({
  enabled = false,
  onlineTime = '12:00',
  offlineTime = '00:00',
  timeZone = 'system',
  checkIntervalMs = 15000,
  now = () => new Date(),
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  onChange = () => {}
} = {}) {
  if (typeof enabled !== 'boolean' || typeof timeZone !== 'string' ||
      (timeZone !== 'system' && timeZone.length > 128) ||
      !Number.isInteger(checkIntervalMs) || checkIntervalMs < 1000 || checkIntervalMs > 60000 ||
      typeof now !== 'function' || typeof setIntervalFn !== 'function' ||
      typeof clearIntervalFn !== 'function' || typeof onChange !== 'function') {
    throw new TypeError('Invalid operating schedule configuration');
  }
  parseClock(onlineTime, 'onlineTime');
  parseClock(offlineTime, 'offlineTime');
  if (onlineTime === offlineTime) throw new TypeError('Online and offline times must be different');
  // Validate the timezone at startup rather than silently falling back later.
  if (timeZone !== 'system') {
    try { new Intl.DateTimeFormat('en', { timeZone }).format(new Date()); }
    catch (_) { throw new TypeError('Invalid schedule time zone'); }
  }
  let online = enabled ? isOnlineAt(now(), { onlineTime, offlineTime, timeZone }) : true;
  let closed = false;
  function check() {
    if (closed || !enabled) return online;
    const next = isOnlineAt(now(), { onlineTime, offlineTime, timeZone });
    if (next !== online) {
      const previous = online;
      online = next;
      try { onChange({ online, previous, changed: true }); } catch (_) {}
    }
    return online;
  }
  const timer = enabled ? setIntervalFn(check, checkIntervalMs) : null;
  if (timer && typeof timer.unref === 'function') timer.unref();
  try { onChange({ online, previous: online, changed: false }); } catch (_) {}
  return {
    check,
    status: () => ({ enabled, online, onlineTime, offlineTime, timeZone }),
    close() { if (closed) return; closed = true; if (timer !== null) clearIntervalFn(timer); }
  };
}

module.exports = { createOperatingSchedule, isOnlineAt, parseClock };
