'use strict';

// Route only an already-resolved event. Roster-derived names identify the
// record, not the author of a system message, so they never authorize history.
async function routeAiChat({ event, binding, conversation, privacyGuard, botName, identityPolicy,
  isReady, isEnabled, getContext, send, profileOnly = () => false, log = () => {}, diagnostic = () => {} }) {
  if (!event || !binding.isCurrentMessage(event)) return { status: 'stale_identity' };
  if (!isReady()) { diagnostic('chat', 'info', 'MESSAGE_REJECTED', { reason: 'bot_not_ready' }); log('WARN', 'Public chat ignored: bot is not ready.'); return { status: 'not_ready' }; }
  if (!isEnabled()) return { status: 'disabled' };
  const identityContext = event.source === 'player_chat_packet' && identityPolicy === 'session' ? event.identityContext : null;
  log('CHAT', 'Incoming public player message');
  log('CHAT', 'Identity resolution: ' + event.source + (event.source === 'system_chat_roster_resolved' ? ' (sender UUID matched to the current server roster; Owner authentication is checked separately)' : ''));
  log('CHAT', 'Player: ' + event.sender);
  log('CHAT', 'UUID: ' + event.senderUuid);
  // Do not duplicate unredacted player chat into the bot event log.
  log('CHAT', 'Message received (' + event.body.length + ' characters); routing to AI conversation.');
  diagnostic('chat', 'info', 'MESSAGE_RECEIVED', { category: 'public', messageLength: event.message.length });
  diagnostic('chat', 'info', 'IDENTITY_RESOLVED', { source: event.source });
  diagnostic('chat', 'info', 'MESSAGE_ROUTED', { mode: 'ai' });
  const privacy = privacyGuard.handle({ ...event, identityContext, botName, ready: true });
  if (privacy.handled) {
    diagnostic('security', 'info', 'PRIVACY_GUARD_HANDLED', { handled: true });
    if (privacy.reply && isReady() && isEnabled() && binding.isCurrentMessage(event)) send(`${event.sender}: ${privacy.reply}`);
    return { status: 'privacy_guard' };
  }
  if (profileOnly()) {
    diagnostic('chat', 'info', 'PLAYER_ANALYZER_FOCUS_SKIPPED_REPLY', { mode: 'profile_only' });
    return { status: 'profile_only' };
  }
  let reply, skipReason = 'unknown';
  try {
    diagnostic('chat', 'info', 'CONVERSATION_STARTED', {});
    reply = await conversation.respond({ sender: event.sender, botName, message: event.message,
      ready: true, identityContext, context: getContext(), onOutcome: reason => { skipReason = reason; },
      onProgress: progress => {
        if (typeof progress !== 'string' || !progress || profileOnly() || !isReady() || !isEnabled() || !binding.isCurrentMessage(event)) return false;
        return send(`${event.sender}: ${progress}`);
      } });
  } catch (error) {
    const code = error && typeof error.code === 'string' && /^[A-Z0-9_]{2,64}$/u.test(error.code)
      ? error.code : error && /^[A-Za-z][A-Za-z0-9]{0,40}$/u.test(error.name || '') ? error.name : 'UNKNOWN';
    diagnostic('chat', 'error', 'AI_CONVERSATION_ROUTING_FAILED', {
      stage: 'conversation_respond', code
    });
    log('WARN', `AI conversation failed unexpectedly (${code}); no reply was sent.`);
    if (!profileOnly() && isReady() && isEnabled() && binding.isCurrentMessage(event)) {
      send(`${event.sender}: Your message was received, but the AI service could not prepare a reply right now. Please try again shortly.`);
    }
    return { status: 'provider_failed', code };
  }
  if (profileOnly()) return { status: 'profile_only' };
  if (!reply) {
    diagnostic('chat', 'info', 'CONVERSATION_SKIPPED', { reason: skipReason });
    const explanations = {
      provider_error: 'AI provider request failed; inspect the AI diagnostics for HTTP status, provider code and request ID.',
      input_cooldown: 'Public message ignored: this player is sending requests too quickly.',
      global_rate_limit: 'Public message ignored: the global chat-to-AI request limit has been reached.',
      capacity: 'Addressed message ignored: the AI chat worker is at its concurrency limit.',
      invalid_provider_response: 'AI provider returned a response that did not satisfy the public-chat format.',
      provider_unavailable: 'AI provider is not configured or available.',
      daily_quota_exhausted: 'All configured AI endpoints have exhausted their daily quota; the bot is waiting for the next daily reset.'
    };
    log(skipReason === 'provider_error' ? 'ERROR' : 'WARN', explanations[skipReason] || ('AI conversation produced no reply: ' + skipReason + '.'));
    if (['provider_error', 'invalid_provider_response', 'provider_unavailable'].includes(skipReason) &&
        !profileOnly() && isReady() && isEnabled() && binding.isCurrentMessage(event)) {
      send(`${event.sender}: Your message was received, but the AI service could not prepare a reply right now. Please try again shortly.`);
    }
    return { status: skipReason };
  }
  if (!isReady() || !isEnabled() || !binding.isCurrentMessage(event)) {
    log('WARN', 'AI reply discarded because the connection or player record changed.');
    return { status: 'stale_identity' };
  }
  diagnostic('chat', 'info', 'AI_RESPONSE_RECEIVED', {});
  log('CHAT', 'AI response generated');
  const onSubmitted = () => {
    if (!isReady() || !isEnabled() || !binding.isCurrentMessage(event) ||
        typeof conversation.submitted !== 'function') return;
    Promise.resolve(conversation.submitted({ sender: event.sender }))
      .catch(() => log('WARN', 'Submitted conversation could not be saved to player memory.'));
  };
  const onConfirmed = () => {
    if (!isReady() || !isEnabled() || !binding.isCurrentMessage(event)) return;
    Promise.resolve(conversation.delivered({ sender: event.sender, botName, message: event.message, reply }))
      .catch(() => log('WARN', 'Confirmed chat echo could not update player interaction memory.'));
  };
  if (!send(event.sender + ': ' + reply, onConfirmed, null, onSubmitted)) { diagnostic('chat', 'warn', 'REPLY_QUEUE_FAILED', { sent: false }); log('WARN', 'AI reply could not be queued.'); return { status: 'send_failed' }; }
  diagnostic('chat', 'info', 'REPLY_QUEUED', { sent: false });
  log('CHAT', 'Reply queued to Mineflayer; waiting for server echo before recording the delivered turn.');
  return { status: 'queued' };
}
module.exports = { routeAiChat };
