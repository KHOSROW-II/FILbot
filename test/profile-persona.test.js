'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createProfileRegistry, compileCommunicationPrompt } = require('../src/ai/profile-registry');

test('russian-man is selectable and its persona, humor and boundaries reach the model', () => {
  const registry = createProfileRegistry();
  assert.ok(registry.list().includes('russian-man'));
  const profile = registry.get('russian-man');
  assert.equal(profile.speech.humor, 'medium');
  assert.equal(profile.speech.social, 'social');
  const compiled = compileCommunicationPrompt(profile);
  assert.match(compiled.core, /Russian Man/);
  assert.match(compiled.personality, /self-assured/);
  assert.match(compiled.personality, /dry, situational adult humor/);
  assert.match(compiled.personality, /servile/);
  assert.match(compiled.personality, /initiative/);
  assert.match(compiled.personality, /riskTolerance/);
  assert.match(compiled.personality, /sharp, clever and non-abusive comeback/);
});
