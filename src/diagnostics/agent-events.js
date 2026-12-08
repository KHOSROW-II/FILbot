'use strict';
// Only stable, non-sensitive craft lifecycle facts; never persist item names,
// inventory contents, user/player identities, free-form reasons or positions.
function recordAgentEvent(event, diagnostic, binding = {}) {
  if (!event || typeof event !== 'object' || typeof diagnostic !== 'function') return;
  try {
    if ((event.type === 'progress' || event.type === 'skill_progress') && event.stage === 'crafting') {
      diagnostic('inventory', 'info', 'CRAFT_STARTED', {}, binding);
    } else if ((event.type === 'decision' || event.type === 'skill_decision') && event.action === 'craft_item') {
      const success = event.status === 'success';
      diagnostic('inventory', success ? 'info' : 'warn', 'CRAFT_FINISHED', { success }, binding);
    }
  } catch (_) { /* Diagnostics must not alter gameplay. */ }
}
module.exports = { recordAgentEvent };
