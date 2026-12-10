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
        usage: { prompt_tokens: 17, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 12 } }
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
  assert.equal(result.usage.cachedPromptTokens, 12);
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

test('Groq GPT-OSS uses completion-token limits and configurable high reasoning', async () => {
  let captured;
  const provider = createOpenAICompatibleProvider({
    baseUrl: 'https://api.groq.com/openai/v1', reasoningEffort: 'high',
    fetchImpl: async (_url, options) => {
      captured = JSON.parse(options.body);
      return new Response(JSON.stringify({ model: 'openai/gpt-oss-120b',
        choices: [{ message: { content: 'FILBOT_OK' } }] }), { status: 200 });
    }
  });
  const result = await provider.generate({
    model: 'openai/gpt-oss-120b',
    messages: [{ role: 'system', content: 'Plain text.' }, { role: 'user', content: 'Reply.' }],
    structured: false, maxOutputTokens: 128
  });
  assert.equal(captured.max_completion_tokens, 128);
  assert.equal(Object.hasOwn(captured, 'max_tokens'), false);
  assert.equal(captured.reasoning_effort, 'high');
  assert.equal(captured.include_reasoning, false);
  assert.equal(result.text, 'FILBOT_OK');
});

test('Groq HTTP errors expose only allowlisted metadata and never retain provider messages', async () => {
  const provider = createOpenAICompatibleProvider({
    baseUrl: 'https://api.groq.com/openai/v1',
    fetchImpl: async () => new Response(JSON.stringify({ error: {
      message: 'secret prompt and bearer token must not be logged',
      type: 'invalid_request_error', code: 'unsupported_value', param: 'reasoning_effort'
    } }), { status: 400, headers: { 'content-type': 'application/json', 'x-request-id': 'req_abc123' } })
  });
  await assert.rejects(provider.generate({
    model: 'openai/gpt-oss-120b',
    messages: [{ role: 'user', content: 'x' }], maxOutputTokens: 64
  }), error => error.status === 400 &&
    error.providerErrorType === 'invalid_request_error' &&
    error.providerErrorCode === 'unsupported_value' &&
    error.providerErrorParam === 'reasoning_effort' &&
    error.providerRequestId === 'req_abc123' &&
    !error.message.includes('secret prompt'));
});

test('OpenAI-compatible provider submits tools and returns bounded parsed tool calls', async () => {
  let captured;
  const provider = createOpenAICompatibleProvider({
    baseUrl: 'https://provider.example/v1',
    fetchImpl: async (_url, options) => {
      captured = JSON.parse(options.body);
      return new Response(JSON.stringify({
        model: 'model-a',
        choices: [{ message: {
          content: null,
          tool_calls: [{ id: 'call_1', type: 'function', function: {
            name: 'follow_me', arguments: '{}'
          } }]
        } }],
        usage: { prompt_tokens: 40, completion_tokens: 8 }
      }), { status: 200 });
    }
  });
  const result = await provider.generate({
    model: 'model-a',
    messages: [
      { role: 'system', content: 'Use tools when needed.' },
      { role: 'user', content: 'follow me' },
      { role: 'assistant', content: '', tool_calls: [{
        id: 'filbot-1-1', type: 'function',
        function: { name: 'follow_me', arguments: '{}' }
      }] },
      { role: 'tool', tool_call_id: 'filbot-1-1', name: 'follow_me', content: '{"status":"started"}' }
    ],
    tools: [{ type: 'function', function: { name: 'follow_me', parameters: { type: 'object', properties: {}, additionalProperties: false } } }],
    maxOutputTokens: 128,
    structured: false
  });
  assert.equal(captured.tools[0].function.name, 'follow_me');
  assert.equal(captured.messages[2].tool_calls[0].id, 'filbot-1-1');
  assert.deepEqual(captured.messages[3], {
    role: 'tool', content: '{"status":"started"}', tool_call_id: 'filbot-1-1'
  });
  assert.equal(Object.hasOwn(captured.messages[3], 'name'), false);
  assert.equal(captured.tool_choice, 'auto');
  assert.equal(Object.hasOwn(captured, 'response_format'), false);
  assert.equal(result.text, '');
  assert.deepEqual(result.toolCalls, [{ name: 'follow_me', arguments: {} }]);
  assert.equal(result.usage.promptTokens, 40);
});


test('Groq GPT-OSS disables parallel tool calls and separates tool calls from JSON response mode', async () => {
  let captured;
  const provider = createOpenAICompatibleProvider({
    baseUrl: 'https://api.groq.com/openai/v1',
    fetchImpl: async (_url, options) => {
      captured = JSON.parse(options.body);
      return new Response(JSON.stringify({
        model: 'openai/gpt-oss-120b',
        choices: [{ message: {
          content: null,
          tool_calls: [{ id: 'call_1', type: 'function', function: {
            name: 'request_capabilities', arguments: '{"capabilities":["inspect_world"],"reason":"Need live facts"}'
          } }]
        } }]
      }), { status: 200 });
    }
  });
  const result = await provider.generate({
    model: 'openai/gpt-oss-120b',
    messages: [{ role: 'system', content: 'Use only tools when needed.' }, { role: 'user', content: 'Where are you?' }],
    tools: [{ type: 'function', function: { name: 'request_capabilities',
      description: 'Select a capability.', parameters: { type: 'object', properties: {
        capabilities: { type: 'array', items: { type: 'string' } },
        reason: { type: 'string' }
      }, required: ['capabilities', 'reason'], additionalProperties: false } } }],
    structured: true,
    temperature: 0.65,
    maxOutputTokens: 128
  });
  assert.equal(captured.parallel_tool_calls, false);
  assert.equal(captured.tool_choice, 'auto');
  assert.equal(Object.hasOwn(captured, 'response_format'), false);
  assert.equal(result.toolCalls[0].name, 'request_capabilities');
});

test('Groq tool-use errors expose a safe failure class without retaining failed model output', async () => {
  const provider = createOpenAICompatibleProvider({
    baseUrl: 'https://api.groq.com/openai/v1',
    fetchImpl: async () => new Response(JSON.stringify({ error: {
      message: 'do not retain this raw provider message',
      type: 'invalid_request_error',
      code: 'tool_use_failed',
      failed_generation: { reason: 'Tool call arguments are not valid JSON', attempted_arguments: '{"private":"prompt"}' }
    } }), { status: 400, headers: { 'content-type': 'application/json' } })
  });
  await assert.rejects(provider.generate({
    model: 'openai/gpt-oss-120b',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [{ type: 'function', function: { name: 'hello_tool', parameters: { type: 'object', properties: {} } } }],
    maxOutputTokens: 64
  }), error => error.status === 400 &&
    error.providerErrorCode === 'tool_use_failed' &&
    error.providerToolFailureReason === 'invalid_arguments_json' &&
    !JSON.stringify(error).includes('private') &&
    !error.message.includes('raw provider message'));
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

test('classifies explicit provider requests-per-day quota errors without retaining provider text', async () => {
  const provider = createOpenAICompatibleProvider({
    baseUrl: 'https://api.groq.com/openai/v1',
    fetchImpl: async () => new Response(JSON.stringify({ error: {
      message: 'Rate limit reached for model on requests per day (RPD): Limit 1000, Used 1000, Requested 1.',
      type: 'rate_limit_error', code: 'rate_limit_exceeded'
    } }), { status: 429, headers: { 'content-type': 'application/json' } })
  });
  await assert.rejects(provider.generate({
    model: 'openai/gpt-oss-120b', messages: [{ role: 'user', content: 'hello' }], maxOutputTokens: 64
  }), error => error.status === 429 &&
    error.providerErrorCode === 'rate_limit_exceeded' &&
    error.providerQuotaScope === 'daily' &&
    !error.message.includes('Limit 1000'));
});
