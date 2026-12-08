'use strict';

function createAiPauseState() {
  let pausedByAi = false;
  function snapshot(agent) {
    try { return agent && typeof agent.snapshot === 'function' ? agent.snapshot() : null; }
    catch (_) { return null; }
  }
  return {
    pauseManually(agent) {
      pausedByAi = false;
      if (agent && typeof agent.pause === 'function') agent.pause();
    },
    pauseForAi(agent) {
      const current = snapshot(agent);
      if (pausedByAi) return true;
      pausedByAi = Boolean(current && current.mode !== 'default' && !current.paused);
      if (pausedByAi && agent && typeof agent.pause === 'function') agent.pause();
      return pausedByAi;
    },
    resumeManually(agent) {
      pausedByAi = false;
      if (agent && typeof agent.resume === 'function') agent.resume();
    },
    resumeFromAi(agent) {
      const shouldResume = pausedByAi;
      pausedByAi = false;
      if (shouldResume && agent && typeof agent.resume === 'function') agent.resume();
      return shouldResume;
    },
    wasPausedByAi() { return pausedByAi; },
    clear() { pausedByAi = false; }
  };
}

module.exports = { createAiPauseState };
