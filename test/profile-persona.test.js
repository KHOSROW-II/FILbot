'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createProfileRegistry, compileCommunicationPrompt, validateProfile } = require('../src/ai/profile-registry');

test('russian-man personality, behavioral anchors and boundaries reach the model', () => {
  const registry = createProfileRegistry();
  assert.ok(registry.list().includes('russian-man'));
  const profile = registry.get('russian-man');
  assert.equal(profile.speech.humor, 'medium');
  assert.equal(profile.speech.social, 'social');
  assert.equal(profile.version, 2);
  assert.equal(profile.character.initiativeStyle.includes('conversational initiative'), true);
  const compiled = compileCommunicationPrompt(profile);
  assert.match(compiled.core, /Russian Man/);
  assert.match(compiled.core, /Character motivation:/);
  assert.match(compiled.core, /Disagreement and boundaries:/);
  assert.match(compiled.core, /Persona consistency:/);
  assert.match(compiled.core, /Voice calibration examples/);
  assert.match(compiled.personality, /self-assured/);
  assert.match(compiled.personality, /servile/);
  assert.match(compiled.personality, /initiative/);
  assert.match(compiled.personality, /riskTolerance/);
  assert.match(compiled.personality, /sharp, clever and non-abusive comeback/);
  assert.match(compiled.personality, /signatureBehaviors/);
  assert.match(compiled.personality, /voiceExamples/);
});

test('every built-in profile has distinct, operational character guidance', () => {
  const registry = createProfileRegistry();
  const ids = registry.list();
  assert.deepEqual(ids, ['boy', 'cool-boy', 'cool-girl', 'default', 'man', 'russian-man']);
  const motivations = new Set();
  const socialStyles = new Set();
  for (const id of ids) {
    const profile = registry.get(id);
    assert.equal(profile.version, 2, id);
    assert.equal(validateProfile(profile).valid, true, id);
    assert.equal(profile.character.signatureBehaviors.length >= 3, true, id);
    assert.equal(profile.character.avoidPatterns.length >= 3, true, id);
    assert.equal(profile.character.voiceExamples.length, 3, id);
    assert.ok(profile.character.motivation.length > 40, id);
    motivations.add(profile.character.motivation);
    socialStyles.add(profile.character.socialStyle);
    const compiled = compileCommunicationPrompt(profile);
    assert.match(compiled.core, /Conversation rhythm:/, id);
    assert.match(compiled.core, /Humor:/, id);
    assert.match(compiled.core, /Initiative:/, id);
    assert.match(compiled.core, /Voice calibration examples/, id);
    assert.match(compiled.personality, /"character":\{/u, id);
  }
  assert.equal(motivations.size, ids.length);
  assert.equal(socialStyles.size, ids.length);
});

test('legacy custom profiles remain compatible, but incomplete character extensions are rejected', () => {
  const registry = createProfileRegistry();
  const legacy = registry.get('default');
  delete legacy.character;
  assert.equal(validateProfile(legacy).valid, true);
  const incomplete = registry.get('default');
  delete incomplete.character.disagreementStyle;
  assert.equal(validateProfile(incomplete).valid, false);
  const invalidExamples = registry.get('default');
  invalidExamples.character.voiceExamples = [{ situation: 'hello', response: '' }];
  assert.equal(validateProfile(invalidExamples).valid, false);
});
