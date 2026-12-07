'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAiPauseState } = require('../src/agents/ai-pause-state');

function agent(mode = 'hybrid', initiallyPaused = false) {
  const state = { mode, paused: initiallyPaused, pauses: 0, resumes: 0 };
  return {
    snapshot: () => ({ mode: state.mode, paused: state.paused }),
    pause() { state.paused = true; state.pauses++; },
    resume() { state.paused = false; state.resumes++; },
    state
  };
}

test('ai resume only restarts an AI-mode agent that ai pause itself paused', () => {
  const state = createAiPauseState();
  const bot = agent('hybrid');
  assert.equal(state.pauseForAi(bot), true);
  assert.equal(bot.state.paused, true);
  assert.equal(state.resumeFromAi(bot), true);
  assert.equal(bot.state.paused, false);
  assert.equal(bot.state.resumes, 1);
  assert.equal(state.resumeFromAi(bot), false);
  assert.equal(bot.state.resumes, 1);
});

test('repeated ai pause preserves ownership until ai resume', () => {
  const state = createAiPauseState();
  const bot = agent('hybrid');
  assert.equal(state.pauseForAi(bot), true);
  assert.equal(state.pauseForAi(bot), true);
  assert.equal(bot.state.pauses, 1);
  assert.equal(state.resumeFromAi(bot), true);
  assert.equal(bot.state.paused, false);
  assert.equal(bot.state.resumes, 1);
});

test('manual stop after ai pause cancels ownership and ai resume leaves the agent paused', () => {
  const state = createAiPauseState();
  const bot = agent('hybrid');
  assert.equal(state.pauseForAi(bot), true);
  state.pauseManually(bot);
  assert.equal(state.wasPausedByAi(), false);
  assert.equal(state.resumeFromAi(bot), false);
  assert.equal(bot.state.paused, true);
  assert.equal(bot.state.resumes, 0);
});

test('ai pause does not claim an already manually paused or default-mode agent', () => {
  const state = createAiPauseState();
  const manual = agent('hybrid', true);
  assert.equal(state.pauseForAi(manual), false);
  assert.equal(state.resumeFromAi(manual), false);
  assert.equal(manual.state.paused, true);
  const offline = agent('default');
  assert.equal(state.pauseForAi(offline), false);
  assert.equal(offline.state.paused, false);
});

test('manual resume clears any pending ai-owned pause', () => {
  const state = createAiPauseState();
  const bot = agent('hybrid');
  assert.equal(state.pauseForAi(bot), true);
  state.resumeManually(bot);
  assert.equal(state.wasPausedByAi(), false);
  assert.equal(bot.state.paused, false);
  assert.equal(bot.state.resumes, 1);
});
