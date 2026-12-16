'use strict';

function createReconnectController(options = {}) {
  const {
    getBot,
    cleanup,
    connect,
    log = () => {},
    onDiagnostic = () => {},
    isActive = () => true,
    delayMs = 1000,
    disconnectTimeoutMs = 3000,
    retryGraceMs = 500,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout
  } = options;

  if (typeof getBot !== 'function') throw new TypeError('getBot must be a function');
  if (typeof cleanup !== 'function') throw new TypeError('cleanup must be a function');
  if (typeof connect !== 'function') throw new TypeError('connect must be a function');
  if (typeof setTimeoutFn !== 'function' || typeof clearTimeoutFn !== 'function') {
    throw new TypeError('Timer functions must be callable');
  }

  let pending = false;
  let generation = 0;
  let disconnectTimer = null;
  let reconnectTimer = null;
  let pendingBot = null;
  let pendingEndHandler = null;

  function report(message, level = 'INFO') {
    try { log(message, level); } catch (_) {}
  }

  function diagnostic(event, context = {}) {
    try { onDiagnostic(event, context); } catch (_) {}
  }

  function clearDisconnectTimer() {
    if (disconnectTimer !== null) clearTimeoutFn(disconnectTimer);
    disconnectTimer = null;
  }

  function clearReconnectTimer() {
    if (reconnectTimer !== null) clearTimeoutFn(reconnectTimer);
    reconnectTimer = null;
  }

  function detachEndHandler() {
    if (pendingBot && pendingEndHandler && typeof pendingBot.removeListener === 'function') {
      pendingBot.removeListener('end', pendingEndHandler);
    }
    pendingBot = null;
    pendingEndHandler = null;
  }

  function finish(ticket, reason, requestedDelayMs = delayMs) {
    if (!pending || ticket !== generation) return false;

    pending = false;
    clearDisconnectTimer();
    detachEndHandler();

    try {
      cleanup(reason);
    } catch (error) {
      diagnostic('RECONNECT_CLEANUP_FAILED');
      report('Reconnect cleanup failed: ' + (error && error.message ? error.message : String(error)) +
        '. Cleanup will be retried.', 'WARN');

      // Do not abandon automatic reconnect because one cleanup operation
      // temporarily failed. Retry cleanup before allowing a new connection.
      reconnectTimer = setTimeoutFn(() => {
        reconnectTimer = null;
        if (ticket !== generation || !isActive()) return;
        pending = true;
        finish(ticket, reason, requestedDelayMs);
      }, retryGraceMs);
      if (reconnectTimer && typeof reconnectTimer.unref === 'function') reconnectTimer.unref();
      return false;
    }

    diagnostic('RECONNECT_SCHEDULED', { delayMs: requestedDelayMs });
    report('Old connection closed. Reconnecting in ' + requestedDelayMs + ' ms.');
    reconnectTimer = setTimeoutFn(() => {
      reconnectTimer = null;
      if (ticket !== generation || !isActive()) return;
      try {
        diagnostic('RECONNECT_DISPATCHED');
        connect();
      } catch (error) {
        diagnostic('RECONNECT_START_FAILED');
        report('Could not start the new connection: ' + (error && error.message ? error.message : String(error)), 'WARN');
      }
    }, requestedDelayMs);
    if (reconnectTimer && typeof reconnectTimer.unref === 'function') reconnectTimer.unref();
    return true;
  }

  function request(requestOptions = {}) {
    if (!requestOptions || typeof requestOptions !== 'object' || Array.isArray(requestOptions)) {
      throw new TypeError('Reconnect request options must be an object');
    }
    const requestedDelayMs = requestOptions.delayMs === undefined ? delayMs : Number(requestOptions.delayMs);
    if (!Number.isSafeInteger(requestedDelayMs) || requestedDelayMs < 0 || requestedDelayMs > 2147483647) {
      throw new RangeError('Reconnect delay must be an integer between 0 and 2147483647 milliseconds');
    }
    if (pending || reconnectTimer !== null) {
      diagnostic('RECONNECT_REJECTED');
      report('A reconnect request is already in progress.', 'WARN');
      return false;
    }

    pending = true;
    diagnostic('RECONNECT_REQUESTED');
    const ticket = ++generation;
    let bot;
    try {
      bot = getBot();
    } catch (error) {
      pending = false;
      report('Could not inspect the current bot connection: ' + error.message, 'WARN');
      return false;
    }

    const client = bot && bot._client;
    const socketAlreadyClosed = !bot || !client || client.ended === true;
    if (socketAlreadyClosed) {
      return finish(ticket, 'manual_reconnect_disconnected', requestedDelayMs);
    }

    if (typeof bot.once !== 'function') {
      pending = false;
      report('The active bot does not expose a connection end event; reconnect was not started.', 'WARN');
      return false;
    }

    pendingBot = bot;
    pendingEndHandler = reason => finish(ticket, 'manual_reconnect: ' + String(reason || 'connection ended'), requestedDelayMs);
    bot.once('end', pendingEndHandler);

    disconnectTimer = setTimeoutFn(() => {
      disconnectTimer = null;
      if (!pending || ticket !== generation) return;

      diagnostic('RECONNECT_CLOSE_TIMEOUT', { durationMs: disconnectTimeoutMs });
      report('The bot did not close its socket after quit; forcing the connection closed.', 'WARN');
      try {
        if (client && typeof client.end === 'function') client.end('Manual reconnect timeout');
      } catch (error) {
        report('Socket close reported an error: ' + error.message, 'WARN');
      }

      // Some protocol clients mark the socket ended without emitting Mineflayer's
      // end event. Give the event a brief grace period, then finish the cycle.
      if (pending && ticket === generation) {
        disconnectTimer = setTimeoutFn(() => {
          disconnectTimer = null;
          finish(ticket, 'manual_reconnect_forced_close', requestedDelayMs);
        }, retryGraceMs);
      }
    }, disconnectTimeoutMs);

    try {
      if (typeof bot.quit === 'function') bot.quit('Manual reconnect');
      else if (client && typeof client.end === 'function') client.end('Manual reconnect');
      else {
        pending = false;
        clearDisconnectTimer();
        detachEndHandler();
        report('The current bot cannot close its connection; reconnect was not started.', 'WARN');
        return false;
      }
    } catch (error) {
      report('Could not gracefully quit the current connection: ' + error.message, 'WARN');
      try {
        if (client && typeof client.end === 'function') client.end('Manual reconnect');
      } catch (_) {}
      if (pending && ticket === generation) finish(ticket, 'manual_reconnect_quit_error', requestedDelayMs);
    }

    return true;
  }

  function cancel() {
    if (pending || reconnectTimer !== null) diagnostic('RECONNECT_CANCELLED');
    generation += 1;
    pending = false;
    clearDisconnectTimer();
    clearReconnectTimer();
    detachEndHandler();
  }

  return {
    request,
    cancel,
    get pending() {
      return pending || reconnectTimer !== null;
    }
  };
}

module.exports = { createReconnectController };
