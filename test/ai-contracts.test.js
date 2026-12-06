'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { validatePersonaProfile, compilePersonaPrompt } = require('../src/ai/persona-profile');
const { ProviderRegistry } = require('../src/ai/provider-registry');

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
