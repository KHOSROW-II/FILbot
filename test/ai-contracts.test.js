'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { validatePersonaProfile, compilePersonaPrompt } = require('../src/ai/persona-profile');
const { ProviderRegistry } = require('../src/ai/provider-registry');
const { createProfileRegistry, compileCommunicationPrompt, createProfileResponder } = require('../src/ai/profile-registry');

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
  assert.match(compiled.core, /Destructive, irreversible, security-sensitive, or high-impact changes/);
  assert.match(compiled.core, /Application authorization and server-side permissions are authoritative/);
  const speech = JSON.parse(compiled.personality);
  assert.equal(speech.humor, 'low');
  assert.equal(speech.length, 'short');
  assert.equal(speech.social, 'responsive');
});

test('shared default system prompt is loaded into the live chat persona compiler', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'ai', 'prompts', 'default-system.md'), 'utf8').trim();
  const compiled = compileCommunicationPrompt(createProfileRegistry().get('default'));
  assert.ok(source.length > 0);
  assert.match(compiled.core, /Use only capabilities supplied by the application/);
  assert.match(compiled.core, /Never reveal credentials/);
  assert.match(compiled.core, /Check the live capability list/);
  assert.match(compiled.core, /Do not substitute instructions for the player/);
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

test('provider registry preserves assistant tool calls and tool results for multi-round execution', async () => {
  let received;
  const registry = new ProviderRegistry();
  registry.register('tooling', { async generate(request) { received = request.messages; return { text: 'ok' }; } });
  await registry.generate('tooling', { messages: [
    { role: 'user', content: 'inspect' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'filbot-1-1', type: 'function', function: { name: 'inspect_world', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'filbot-1-1', name: 'inspect_world', content: '{"status":"ok"}' }
  ] });
  assert.equal(received[1].tool_calls[0].id, 'filbot-1-1');
  assert.equal(received[2].tool_call_id, 'filbot-1-1');
  assert.equal(received[2].name, 'inspect_world');
  await assert.rejects(() => registry.generate('tooling', { messages: [{ role: 'assistant', content: '', tool_calls: [{ id: 'bad-id', type: 'function', function: { name: 'inspect_world', arguments: '{}' } }] }] }), /Invalid assistant tool call/);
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


test('cool-girl profile speaks like a concise, relaxed teammate in both English and Persian', () => {
  const coolGirl = createProfileRegistry().get('cool-girl');
  const compiled = compileCommunicationPrompt(coolGirl);
  const speech = JSON.parse(compiled.personality);
  assert.equal(coolGirl.speech.responseLength, 'short');
  assert.equal(coolGirl.speech.language, 'inherit');
  assert.match(coolGirl.prompt.text, /natural, colloquial Persian/);
  assert.match(coolGirl.prompt.text, /one short sentence/);
  assert.match(coolGirl.prompt.text, /not a virtual assistant/);
  assert.match(compiled.core, /Persona: Cool Girl/);
  assert.match(compiled.core, /Be good company and a capable teammate/);
  assert.match(speech.instructions, /Be transparent when asked/);
  assert.match(JSON.stringify(speech.character.voiceExamples), /سلام، چه خبر/);
});


test('canned cool-girl responder follows Persian greetings and replies', () => {
  const profile = createProfileRegistry().get('cool-girl');
  const greetingResponder = createProfileResponder({ getProfile: () => profile, cooldownMs: 10000 });
  const replyResponder = createProfileResponder({ getProfile: () => profile, cooldownMs: 10000 });
  assert.equal(greetingResponder.respond({
    sender: 'Alice', botName: 'FILbot', message: 'سلام @FILbot', ready: true
  }), 'سلام، چه خبر؟ من FILbot، یه بات ماینکرفتی‌ام.');
  assert.equal(replyResponder.respond({
    sender: 'Bob', botName: 'FILbot', message: '@FILbot خوبی؟', ready: true
  }), 'خب، بگو ببینم چی شده؟');
});

test('canned responder retains explicit Persian preference across later English messages', () => {
  const profile = createProfileRegistry().get('cool-girl');
  let time = 0;
  const responder = createProfileResponder({ getProfile: () => profile, cooldownMs: 10000, now: () => (time += 30000) });
  assert.equal(responder.respond({
    sender: 'Alice', botName: 'FILbot', message: '@FILbot از این به بعد فارسی جواب بده', ready: true
  }), 'حتماً، فارسی حرف می‌زنم.');
  assert.equal(responder.respond({
    sender: 'Alice', botName: 'FILbot', message: '@FILbot how are you?', ready: true
  }), 'خب، بگو ببینم چی شده؟');
  assert.equal(responder.respond({
    sender: 'Alice', botName: 'FILbot', message: '@FILbot جواب بده همون زبانی که من حرف می‌زنم', ready: true
  }), 'باشه، از این به بعد با زبونی که خودت حرف بزنی جواب می‌دم.');
  assert.equal(responder.respond({
    sender: 'Alice', botName: 'FILbot', message: '@FILbot how are you?', ready: true
  }), profile.messages.response);
});
