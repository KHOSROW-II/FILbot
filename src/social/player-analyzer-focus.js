'use strict';

function createPlayerAnalyzerFocus({
  getAgent = () => null,
  getInitiative = () => null,
  canResumeAgent = () => true
} = {}) {
  if (typeof getAgent !== 'function' || typeof getInitiative !== 'function' ||
      typeof canResumeAgent !== 'function') {
    throw TypeError('Invalid player-analyzer focus configuration');
  }

  let enabled = false;
  let agentPausedByFocus = null;

  function snapshot(agent) {
    try {
      return agent && typeof agent.snapshot === 'function' ? agent.snapshot() : null;
    } catch (_) {
      return null;
    }
  }

  function status() {
    return { enabled, agentPausedByFocus: Boolean(agentPausedByFocus) };
  }

  function setEnabled(next) {
    if (typeof next !== 'boolean') throw TypeError('Focus state must be a boolean');
    if (next === enabled) return status();

    if (next) {
      enabled = true;
      const agent = getAgent();
      const state = snapshot(agent);
      if (agent && state && state.paused !== true &&
          typeof agent.pause === 'function') {
        try {
          agent.pause();
          agentPausedByFocus = agent;
        } catch (_) {
          agentPausedByFocus = null;
        }
      }
      try {
        const initiative = getInitiative();
        if (initiative && typeof initiative.cancel === 'function') initiative.cancel();
      } catch (_) {}
      return status();
    }

    enabled = false;
    const previouslyPaused = agentPausedByFocus;
    agentPausedByFocus = null;
    try {
      const current = getAgent();
      const state = snapshot(current);
      if (previouslyPaused && current === previouslyPaused && state && state.paused === true &&
          canResumeAgent() && typeof current.resume === 'function') {
        current.resume();
      }
    } catch (_) {}
    return status();
  }

  function preserveAgentPause() {
    agentPausedByFocus = null;
  }

  return { isEnabled: () => enabled, setEnabled, preserveAgentPause, status };
}

function resumeAgentUnlessFocused({ focus, pauseState, agent } = {}) {
  if (!pauseState || typeof pauseState.resumeFromAi !== 'function') return false;
  const fullFocus = Boolean(focus && typeof focus.isEnabled === 'function' && focus.isEnabled());
  if (fullFocus) {
    if (typeof pauseState.clear === 'function') pauseState.clear();
    return false;
  }
  return Boolean(pauseState.resumeFromAi(agent));
}

module.exports = { createPlayerAnalyzerFocus, resumeAgentUnlessFocused };
