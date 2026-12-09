'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAffectState } = require('../src/cognition/affect-state');

test('affect state records action outcomes and bounded player relationships', () => {
  let time = 100000;
  const affect = createAffectState({ now: () => time });
  affect.update('action_success');
  affect.noteInteraction('Alice', true);
  const state = affect.snapshot('Alice');
  assert.equal(state.kind, 'simulated_affective_state');
  assert.ok(state.valence > 0);
  assert.ok(state.relationship.trust > 0);
  assert.equal(state.relationship.interactions, 1);
});

test('no response lowers social energy without treating silence as hostility', () => {
  const affect = createAffectState({ now: () => 100000 });
  affect.noteNoResponse('Bob');
  const state = affect.snapshot('Bob');
  assert.ok(state.socialEnergy < 0.65);
  assert.equal(state.relationship.trust, 0);
  assert.equal(state.relationship.noResponseStreak, 1);
});

test('recent relationships record ignored players and reset after positive response', () => {
  const affect = createAffectState({ now: () => 100000 });
  affect.noteNoResponse('Bob');
  affect.noteNoResponse('Bob');
  let state = affect.snapshot();
  assert.equal(state.recentRelationships.at(-1).player, 'bob');
  assert.equal(state.recentRelationships.at(-1).noResponseStreak, 2);
  affect.update('social_success', { player: 'Bob' });
  state = affect.snapshot();
  assert.equal(state.recentRelationships.at(-1).noResponseStreak, 0);
  assert.equal(state.recentRelationships.at(-1).interactions, 1);
});

test('affect naturally decays toward baseline over time', () => {
  let time = 100000;
  const affect = createAffectState({ now: () => time, halfLifeMs: 60000 });
  affect.update('action_failure');
  const before = affect.snapshot().frustration;
  time += 60000;
  const after = affect.snapshot().frustration;
  assert.ok(before > after);
  assert.ok(after > 0);
});
