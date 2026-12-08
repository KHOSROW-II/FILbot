'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createOllamaProvider } = require('../src/ai/providers/ollama');
const { ProviderRegistry } = require('../src/ai/provider-registry');
const { parseAgentConfig } = require('../src/agents/config');

test('Ollama is the default provider independently of offline default mode', () => {
  const offline = parseAgentConfig([], {});
  assert.equal(offline.mode, 'default'); assert.equal(offline.provider, 'ollama');
  assert.equal(offline.baseUrl, 'http://127.0.0.1:11434');
  const hybrid = parseAgentConfig(['--agent', 'hybrid', '--ai-model', 'local-model', '--ai-model-limits', '{"local-model":{"context":4096,"maxInput":3500,"maxOutput":512}}'], {});
  assert.equal(hybrid.provider, 'ollama');
  assert.throws(() => parseAgentConfig(['--agent', 'llm', '--ai-provider', 'openai-compatible', '--ai-model', 'x'], {}), /require/);
});

test('native Ollama model discovery, JSON chat, tool calls and diagnostics', async t => {
  let last;
  const server = http.createServer((req, res) => {
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'tiny:latest' }] }));
    let raw = ''; req.on('data', x => { raw += x; });
    req.on('end', () => { last = { path: req.url, body: JSON.parse(raw), auth: req.headers.authorization };
      res.end(JSON.stringify({ model: 'tiny:latest', message: { content: '{"version":1,"action":"continue"}',
        tool_calls: [{ function: { name: 'inspect_inventory', arguments: {} } }] }, prompt_eval_count: 9, eval_count: 3, total_duration: 100 })); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const adapter = createOllamaProvider({ baseUrl: `http://127.0.0.1:${server.address().port}` });
  assert.deepEqual(await adapter.listModels(), ['tiny:latest']);
  assert.deepEqual(await adapter.health(), { available: true });
  const registry = new ProviderRegistry().register('ollama', adapter);
  const result = await registry.generate('ollama', { model: 'tiny', messages: [{ role: 'user', content: '{}' }],
    tools: [{ type: 'function', function: { name: 'inspect_inventory', parameters: { type: 'object' } } }] });
  assert.equal(last.path, '/api/chat'); assert.equal(last.body.format, 'json');
  assert.equal(last.auth, undefined); assert.equal(last.body.stream, false);
  assert.equal(last.body.tools[0].function.name, 'inspect_inventory');
  assert.deepEqual(result.toolCalls, [{ name: 'inspect_inventory', arguments: {} }]);
  assert.equal(result.usage.promptTokens, 9);
  await adapter.generate({
    model: 'tiny:latest',
    messages: [
      { role: 'system', content: 'Use tools.' },
      { role: 'user', content: 'inspect inventory' },
      { role: 'assistant', content: '', tool_calls: [{
        id: 'filbot-1-1', type: 'function',
        function: { name: 'inspect_inventory', arguments: '{"slot":2}' }
      }] },
      { role: 'tool', tool_call_id: 'filbot-1-1', name: 'inspect_inventory', content: '{"status":"ok"}' }
    ],
    tools: [{ type: 'function', function: { name: 'inspect_inventory', parameters: { type: 'object' } } }],
    structured: false
  });
  assert.deepEqual(last.body.messages[2].tool_calls[0].function.arguments, { slot: 2 });
  assert.equal(last.body.messages[2].tool_calls[0].function.name, 'inspect_inventory');
  assert.deepEqual(last.body.messages[3], {
    role: 'tool', content: '{"status":"ok"}', tool_name: 'inspect_inventory'
  });

});

test('Ollama cancellation and timeout abort hanging requests', async () => {
  const fetchImpl = (_url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
  const adapter = createOllamaProvider({ fetchImpl, timeoutMs: 20 });
  await assert.rejects(adapter.listModels(), /aborted/);
  const controller = new AbortController();
  const pending = adapter.listModels({ signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, /aborted/);
});
