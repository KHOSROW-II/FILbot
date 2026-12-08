'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createOpenAICompatibleProvider, retryAfterMs } = require('../src/ai/providers/openai-compatible');
const { ProviderRegistry } = require('../src/ai/provider-registry');

test('OpenAI-compatible provider maps structured requests to JSON response format', async () => {
  let captured;
  const provider = createOpenAICompatibleProvider({
    baseUrl: 'https://provider.example/v1',
    apiKey: 'secret-key',
    fetchImpl: async (url, options) => {
      captured = { url, options, body: JSON.parse(options.body) };
      return new Response(JSON.stringify({
        model: 'model-a',
        choices: [{ message: { content: '{"version":1,"reply":"hello"}' } }],
        usage: { prompt_tokens: 17, completion_tokens: 4 }
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  const registry = new ProviderRegistry().register('openai-compatible', provider);
  const result = await registry.generate('openai-compatible', {
    model: 'model-a',
    messages: [{ role: 'system', content: 'Return JSON.' }, { role: 'user', content: 'hello' }],
    structured: true,
    temperature: 0,
    maxOutputTokens: 80
  });
  assert.equal(captured.url, 'https://provider.example/v1/chat/completions');
  assert.equal(captured.options.headers.authorization, 'Bearer secret-key');
  assert.deepEqual(captured.body.response_format, { type: 'json_object' });
  assert.equal(captured.body.stream, false);
  assert.equal(result.text, '{"version":1,"reply":"hello"}');
  assert.equal(result.usage.promptTokens, 17);
  assert.equal(result.usage.completionTokens, 4);
});

test('OpenAI-compatible provider omits JSON response format for plain-text maintenance requests', async () => {
  let captured;
  const provider = createOpenAICompatibleProvider({
    baseUrl: 'https://provider.example/v1',
    fetchImpl: async (_url, options) => {
      captured = JSON.parse(options.body);
      return new Response(JSON.stringify({
        model: 'model-a',
        choices: [{ message: { content: 'FILBOT_OK' } }]
      }), { status: 200 });
    }
  });
  const registry = new ProviderRegistry().register('openai-compatible', provider);
  const result = await registry.generate('openai-compatible', {
    model: 'model-a',
    messages: [{ role: 'system', content: 'Plain text.' }, { role: 'user', content: 'Reply.' }],
    structured: false,
    maxOutputTokens: 8
  });
  assert.equal(Object.hasOwn(captured, 'response_format'), false);
  assert.equal(result.text, 'FILBOT_OK');
});

test('OpenAI-compatible provider rejects tool requests rather than silently dropping them', async () => {
  let called = false;
  const provider = createOpenAICompatibleProvider({
    baseUrl: 'https://provider.example/v1',
    fetchImpl: async () => { called = true; throw new Error('must not fetch'); }
  });
  await assert.rejects(provider.generate({
    model: 'model-a',
    messages: [{ role: 'system', content: 'x' }, { role: 'user', content: 'y' }],
    tools: [{ type: 'function', function: { name: 'inspect', parameters: { type: 'object' } } }]
  }), { code: 'AI_PROVIDER_TOOLS_UNSUPPORTED' });
  assert.equal(called, false);
});

test('OpenAI-compatible provider exposes only bounded Retry-After metadata', async () => {
  const provider = createOpenAICompatibleProvider({
    baseUrl: 'https://provider.example/v1',
    fetchImpl: async () => new Response('private response body', {
      status: 429, headers: { 'retry-after': '0.5' }
    })
  });
  await assert.rejects(provider.generate({
    model: 'model-a',
    messages: [{ role: 'system', content: 'x' }, { role: 'user', content: 'y' }]
  }), error => error.status === 429 && error.retryAfterMs === 500 && !error.message.includes('private'));
  assert.equal(retryAfterMs('2'), 2000);
  assert.equal(retryAfterMs('invalid'), null);
});
