'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createProfileRegistry, compileCommunicationPrompt, validateProfile } = require('../src/ai/profile-registry');

test('built-in profiles compile to concise identity and voice guidance without scripted examples', () => {
  const registry = createProfileRegistry();
  const ids = registry.list();
  assert.deepEqual(ids, ['boy', 'cool-boy', 'cool-girl', 'default', 'man', 'russian-man']);
  for (const id of ids) {
    const profile = registry.get(id);
    assert.equal(validateProfile(profile).valid, true, id);
    assert.equal(profile.character, undefined, id);
    assert.ok(profile.prompt.text.length <= 400, id);
    const compiled = compileCommunicationPrompt(profile);
    assert.match(compiled.core, new RegExp('Persona: ' + profile.displayName));
    assert.match(compiled.core, /Profile guidance:/);
    assert.ok(compiled.core.length < 7000, id + ' prompt should remain compact');
    assert.ok(compiled.personality.length < 600, id + ' metadata should remain compact');
    assert.doesNotMatch(compiled.core, /Voice calibration examples|Signature behaviors|Character motivation|Personality traits|Communication style/);
  }
});

test('legacy custom profiles remain compatible without a character extension', () => {
  const registry = createProfileRegistry();
  const minimal = registry.get('default');
  delete minimal.character;
  assert.equal(validateProfile(minimal).valid, true);
  assert.ok(compileCommunicationPrompt(minimal).core.length < 7000);

  const malformed = registry.get('default');
  malformed.character = [];
  assert.equal(validateProfile(malformed).valid, false);

  const invalidPrompt = registry.get('default');
  invalidPrompt.prompt.text = '';
  assert.equal(validateProfile(invalidPrompt).valid, false);
});


test('legacy canned responder does not apply its own pre-send cooldown', () => {
  const { createProfileResponder } = require('../src/ai/profile-registry');
  const registry = createProfileRegistry();
  const responder = createProfileResponder({ getProfile: () => registry.get('default') });
  const input = { sender: 'Alice', botName: 'FILbot', message: '@FILbot hello', ready: true };
  const first = responder.respond(input);
  const second = responder.respond(input);
  assert.equal(typeof first, 'string');
  assert.equal(second, first);
});
