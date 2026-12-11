'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlayerAnalyzerFocus } = require('../src/social/player-analyzer-focus');

function makeAgent({ mode = 'llm', paused = false } = {}) {
  const state = { mode, paused };
  return {
    state,
    snapshot: () => ({ ...state }),
    pause() { state.paused = true; },
    resume() { state.paused = false; }
  };
}

test('full focus pauses autonomous agent, cancels initiative, and restores previously running agent', () => {
  const agent = makeAgent();
  let cancellations = 0;
  const focus = createPlayerAnalyzerFocus({
    getAgent: () => agent,
    getInitiative: () => ({ cancel() { cancellations++; } })
  });
  assert.deepEqual(focus.setEnabled(true), { enabled: true, agentPausedByFocus: true });
  assert.equal(agent.state.paused, true);
  assert.equal(cancellations, 1);
  focus.setEnabled(true);
  assert.equal(cancellations, 1);
  assert.deepEqual(focus.setEnabled(false), { enabled: false, agentPausedByFocus: false });
  assert.equal(agent.state.paused, false);
});

test('pre-existing or explicitly requested agent pauses are never auto-resumed', () => {
  const alreadyPaused = makeAgent({ paused: true });
  const first = createPlayerAnalyzerFocus({ getAgent: () => alreadyPaused });
  first.setEnabled(true);
  first.setEnabled(false);
  assert.equal(alreadyPaused.state.paused, true);

  const running = makeAgent();
  const second = createPlayerAnalyzerFocus({ getAgent: () => running });
  second.setEnabled(true);
  second.preserveAgentPause();
  second.setEnabled(false);
  assert.equal(running.state.paused, true);
});

test('focus-off respects current emergency locks and does not resume a replaced agent', () => {
  const oldAgent = makeAgent();
  let current = oldAgent, locked = false;
  const focus = createPlayerAnalyzerFocus({
    getAgent: () => current,
    canResumeAgent: () => !locked
  });
  focus.setEnabled(true);
  locked = true;
  focus.setEnabled(false);
  assert.equal(oldAgent.state.paused, true);

  current = makeAgent();
  focus.setEnabled(true);
  current = makeAgent();
  focus.setEnabled(false);
  assert.equal(current.state.paused, false);
});

test('default-mode autonomous agent is paused and restored by full focus', () => {
  const agent = makeAgent({ mode: 'default' });
  const focus = createPlayerAnalyzerFocus({ getAgent: () => agent });
  focus.setEnabled(true);
  assert.equal(agent.state.paused, true);
  assert.deepEqual(focus.status(), { enabled: true, agentPausedByFocus: true });
  focus.setEnabled(false);
  assert.equal(agent.state.paused, false);
});
