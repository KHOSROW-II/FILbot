'use strict';

const EVENT_TYPES = new Set([
  'incoming_addressed_message', 'outgoing_chat', 'outgoing_command',
  'provider_failure', 'movement_activity', 'network_error',
  'outbox_failure', 'antibot_challenge', 'authentication_event'
]);
const COUNTERS = Object.freeze([...EVENT_TYPES]);

function finiteMetric(value, max = 10000000) {
  return Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : null;
}

function createKickAnalyzer({
  now = Date.now,
  windowMs = 60000,
  maxEvents = 512,
  movementSampleMs = 1000
} = {}) {
  if (typeof now !== 'function' ||
      !Number.isInteger(windowMs) || windowMs < 5000 || windowMs > 300000 ||
      !Number.isInteger(maxEvents) || maxEvents < 16 || maxEvents > 8192 ||
      !Number.isInteger(movementSampleMs) || movementSampleMs < 100 || movementSampleMs > 10000) {
    throw new TypeError('Invalid kick analyzer configuration');
  }

  const events = [];
  let lastMovementAt = Number.NEGATIVE_INFINITY;

  function prune(time) {
    while (events.length && events[0].at <= time - windowMs) events.shift();
  }

  function record(type) {
    if (!EVENT_TYPES.has(type)) return false;
    const time = now();
    if (!Number.isFinite(time)) return false;
    prune(time);
    if (type === 'movement_activity') {
      if (time < lastMovementAt || time - lastMovementAt < movementSampleMs) return false;
      lastMovementAt = time;
    }
    events.push({ type, at: time });
    if (events.length > maxEvents) events.splice(0, events.length - maxEvents);
    return true;
  }

  function analyze(serverReason, telemetry = {}) {
    const time = now();
    if (!Number.isFinite(time)) throw new TypeError('Kick analysis clock is unavailable');
    prune(time);

    const reason = typeof serverReason === 'string'
      ? serverReason.replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 256)
      : '';
    const genericReason = /^(?:server kick|kick|kicked|disconnect(?:ed)?|connection (?:closed|ended)|unknown|no reason|)$/iu.test(reason);
    const serverReasonProvided = Boolean(reason) && !genericReason;

    const eventCounts = Object.fromEntries(COUNTERS.map(type => [type, 0]));
    for (const event of events) eventCounts[event.type]++;

    const metrics = {
      eventLoopP99Ms: finiteMetric(telemetry.eventLoopP99Ms, 60000),
      chatQueueDepth: finiteMetric(telemetry.chatQueueDepth, 100000),
      pingMs: finiteMetric(telemetry.pingMs, 600000)
    };

    const signals = [];
    if (eventCounts.outgoing_command >= 4) signals.push('Several server commands were sent shortly before the kick.');
    if (eventCounts.outgoing_chat >= 10) signals.push('The bot sent a burst of public chat messages.');
    if (metrics.eventLoopP99Ms !== null && metrics.eventLoopP99Ms >= 250) signals.push('The local event loop showed high delay.');
    if (metrics.chatQueueDepth !== null && metrics.chatQueueDepth >= 16) signals.push('The outgoing chat queue had a backlog.');
    if (eventCounts.provider_failure >= 3) signals.push('The AI provider failed repeatedly; this is a local service signal, not proof of a kick cause.');
    if (eventCounts.antibot_challenge > 0) signals.push('An anti-bot challenge was observed before the disconnect.');
    if (eventCounts.network_error > 0 || (metrics.pingMs !== null && metrics.pingMs >= 1000)) signals.push('Network instability was observed near the disconnect.');

    let summary;
    if (serverReasonProvided) {
      summary = 'Server kick reason: ' + reason + '.';
      if (signals.length) summary += ' Other recent signals: ' + signals.join(' ');
    } else {
      const observed = COUNTERS.filter(type => eventCounts[type] > 0)
        .map(type => type + '=' + eventCounts[type]).join(', ') || 'no recorded events';
      summary = 'The server did not provide a useful kick reason. Observed during the previous ' +
        Math.round(windowMs / 1000) + ' seconds: ' + observed + '. ';
      summary += signals.length
        ? 'Possible signals (not proof): ' + signals.join(' ')
        : 'No strong local cause is visible in the recorded events; server-side rules, proxy decisions and transient network causes cannot be distinguished from this client data.';
    }

    return {
      reasonSource: serverReasonProvided ? 'server' : (reason ? 'generic_server_reason' : 'missing_server_reason'),
      serverReasonProvided,
      serverReason: reason || null,
      windowMs,
      eventCounts,
      telemetry: metrics,
      possibleSignals: signals,
      interpretation: 'observational_only_not_causation',
      summary
    };
  }

  function status() {
    const time = now();
    if (Number.isFinite(time)) prune(time);
    return { retainedEvents: events.length, windowMs, maxEvents };
  }

  function clear() {
    events.length = 0;
    lastMovementAt = Number.NEGATIVE_INFINITY;
  }

  return { record, analyze, status, clear };
}

module.exports = { createKickAnalyzer };
