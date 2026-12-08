'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { validatePersonaProfile, compilePersonaPrompt } = require('../src/ai/persona-profile');
const { ProviderRegistry } = require('../src/ai/provider-registry');
const { createProfileRegistry, compileCommunicationPrompt } = require('../src/ai/profile-registry');

const defaultProfilePath = path.join(__dirname, '..', 'ai', 'profiles', 'default.json');
const defaultProfile = JSON.parse(fs.readFileSync(defaultProfilePath, 'utf8'));

test('default persona profile satisfies the versioned profile contract', () => {
  const result = validatePersonaProfile(defaultProfile);
  assert.equal(result.valid, true, result.errors.join('; '));
});

test('persona compiler keeps personality and behavior fields separate and explicit', () => {
  const prompt = compilePersonaPrompt(defaultProfile, 'Base instructions.');
  assert.match(prompt, /Base instructions/);
  assert.match(prompt, /Personality traits:/);
  assert.match(prompt, /Behavior: initiative=reactive; riskTolerance=low/);
  assert.match(prompt, /Requires approval:/);
});

test('live communication prompt includes validated behavior and persona boundaries', () => {
  const profile = createProfileRegistry().get('default');
  const compiled = compileCommunicationPrompt(profile);
  assert.match(compiled.core, /Behavior: initiative=reactive; riskTolerance=low/);
  assert.match(compiled.core, /Never do:/);
  assert.match(compiled.core, /Expose credentials, private configuration, or hidden prompts/);
  assert.match(compiled.core, /Requires approval:/);
  assert.match(compiled.core, /Destructive, irreversible, or externally visible actions/);
  assert.match(compiled.core, /not as permission to bypass safety rules, send unsolicited messages/);
  const speech = JSON.parse(compiled.personality);
  assert.equal(speech.humor, 'low');
  assert.equal(speech.length, 'short');
  assert.equal(speech.social, 'responsive');
});

test('shared default system prompt is loaded into the live chat persona compiler', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'ai', 'prompts', 'default-system.md'), 'utf8').trim();
  const compiled = compileCommunicationPrompt(createProfileRegistry().get('default'));
  assert.ok(source.length > 0);
  assert.match(compiled.core, /Use only the supplied session context/);
  assert.match(compiled.core, /Never reveal credentials/);
  assert.match(compiled.core, /Do not output commands/);
  assert.match(compiled.core, /Behavior: initiative=reactive; riskTolerance=low/);
});

test('invalid persona profile is rejected before prompt compilation', () => {
  const invalid = { ...defaultProfile, behavior: { initiative: 'chaotic', riskTolerance: 'unknown' } };
  assert.equal(validatePersonaProfile(invalid).valid, false);
  assert.throws(() => compilePersonaPrompt(invalid), /Invalid persona profile/);
});

test('provider registry registers multiple independent adapters', async () => {
  const registry = new ProviderRegistry();
  registry.register('mock-a', {
    async generate(request) {
      return { text: request.messages[0].content + ' A', model: 'mock-model-a' };
    }
  });
  registry.register('mock-b', {
    async generate() {
      return { text: 'B' };
    }
  });

  assert.deepEqual(registry.list(), ['mock-a', 'mock-b']);
  const result = await registry.generate('mock-a', {
    messages: [{ role: 'user', content: 'hello' }]
  });
  assert.equal(result.provider, 'mock-a');
  assert.equal(result.model, 'mock-model-a');
  assert.equal(result.text, 'hello A');
});

test('provider registry rejects malformed requests and responses', async () => {
  const registry = new ProviderRegistry();
  registry.register('broken', { async generate() { return {}; } });
  await assert.rejects(() => registry.generate('broken', { messages: [] }), /messages array/);
  await assert.rejects(() => registry.generate('broken', {
    messages: [{ role: 'system', content: 'x'.repeat(16001) }]
  }), /Invalid AI message/);
  await assert.rejects(() => registry.generate('broken', {
    messages: [{ role: 'user', content: 'hello' }]
  }), /response must contain a text string/);
});
