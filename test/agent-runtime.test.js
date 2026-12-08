'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { parseAgentConfig } = require('../src/agents/config');
const { createFollowAgent } = require('../src/agents/follow-agent');
const { ProviderRegistry } = require('../src/ai/provider-registry');
const { createOpenAICompatibleProvider } = require('../src/ai/providers/openai-compatible');

function setup(mode = 'default', adapter, requestManager = null) {
  const config = { mode, target: 'Alice', provider: 'mock-provider', model: 'test', baseUrl: 'http://localhost/v1', timeoutMs: 100, intervalMs: 1000 };
  const state = { ready: true, followTarget: null, manualMovement: false, follow: {} };
  const calls = [];
  const host = { observe: () => ({ ...state }), follow(target) { calls.push(['follow', target]); state.followTarget = target; },
    stop() { calls.push(['stop']); state.followTarget = null; }, repath() { calls.push(['repath']); return true; } };
  const registry = adapter && new ProviderRegistry().register('mock-provider', adapter);
  const agent = createFollowAgent({ host, registry, requestManager, config });
  return { agent, state, calls };
}

test('configuration precedence, goal validation, and secret handling', () => {
  const explicitLimits = JSON.stringify({ x: { context: 4096, maxInput: 3500, maxOutput: 512 } });
  const env = { FILBOT_AGENT: 'hybrid', FILBOT_AI_MODEL: 'env-model', FILBOT_AI_BASE_URL: 'http://localhost:8080/v1', KEY: 'secret' };
  const read = () => JSON.stringify({ mode: 'default', goal: 'follow:Bob', model: 'file-model', apiKeyEnv: 'KEY', modelLimits: { 'cli-model': { context: 4096, maxInput: 3500, maxOutput: 512 } } });
  const c = parseAgentConfig(['--agent-config', 'x', '--agent', 'llm', '--ai-model', 'cli-model'], env, read);
  assert.equal(c.mode, 'llm'); assert.equal(c.model, 'cli-model'); assert.equal(c.target, 'Bob');
  assert.equal(JSON.stringify(c).includes('secret'), false);
  assert.throws(() => parseAgentConfig(['--goal', 'break:world'], {}), /Goal/);
  assert.throws(() => parseAgentConfig(['--agent', 'llm'], {}), /require/);
  assert.throws(() => parseAgentConfig(['--agent', 'llm', '--ai-model', 'x', '--ai-model-limits', explicitLimits, '--ai-base-url', 'https://secret:pass@x/v1'], {}), /without credentials/);
  assert.throws(() => parseAgentConfig(['--agent', 'llm', '--ai-model', 'x', '--ai-model-limits', explicitLimits, '--ai-base-url', 'http://remote/v1', '--ai-api-key-env', 'KEY'], { KEY: 'abc' }), /HTTPS/);
  assert.throws(() => parseAgentConfig(['--ai-timeout', '0'], {}), /timeout/);
  assert.throws(() => parseAgentConfig(['--agent-config', 'x'], {}, () => '{"apiKey":"secret"}'), /Unknown/);
});

test('AI player chat is explicit, model-backed, and independently configurable from gameplay mode', () => {
  const aiChat = parseAgentConfig(['--chat-mode', 'ai', '--ai-model', 'local-chat', '--ai-model-limits', '{"local-chat":{"context":4096,"maxInput":3500,"maxOutput":512}}'], {});
  assert.equal(aiChat.mode, 'default');
  assert.equal(parseAgentConfig([], {}).goal, 'auto');
  assert.equal(parseAgentConfig([], {}).mode, 'default');
  assert.equal(aiChat.chatMode, 'ai');
  assert.equal(aiChat.model, 'local-chat');
  assert.equal(parseAgentConfig([], {}).chatMode, 'canned');
  assert.equal(parseAgentConfig([], {}).mirrorCreativeFlight, false);
  assert.equal(parseAgentConfig([], {}).chatInputCooldownMs, 5000);
  assert.equal(parseAgentConfig([], {}).chatMaxRequestsPerMinute, 20);
  assert.equal(parseAgentConfig([], {}).chatMaxConcurrentRequests, 4);
  assert.equal(parseAgentConfig(['--chat-mode', 'off'], {}).chatMode, 'off');
  assert.throws(() => parseAgentConfig(['--chat-mode', 'ai'], {}), /require/);
  assert.throws(() => parseAgentConfig(['--chat-mode', 'unrestricted'], {}), /Chat mode/);
  assert.equal(parseAgentConfig([], { FILBOT_CHAT_MODE: 'off' }).chatMode, 'off');
});

test('default agent follows an explicit goal without a provider and respects manual control', async () => {
  const { agent, state, calls } = setup();
  await agent.tick(); await agent.tick();
  assert.deepEqual(calls, [['follow', 'Alice']]);
  assert.equal(agent.snapshot().status, 'following');
  agent.pause(); assert.deepEqual(calls.at(-1), ['stop']);
  state.manualMovement = true;
  agent.resume(); await agent.tick();
  assert.equal(agent.snapshot().status, 'manual movement active');
  state.manualMovement = false; state.ready = false;
  await agent.tick(); assert.equal(agent.snapshot().status, 'waiting for game');
  agent.shutdown();
});

test('hybrid follows a validated model proposal and falls back when the provider fails', async () => {
  const valid = setup('hybrid', { async generate() { return { text: '{"version":1,"action":"continue"}' }; } });
  await valid.agent.tick();
  assert.deepEqual(valid.calls, [['follow', 'Alice']]);
  assert.equal(valid.agent.snapshot().lastResult.source, 'model');
  const broken = setup('hybrid', { async generate() { return { text: '{"version":1,"action":"destroy"}' }; } });
  await broken.agent.tick();
  assert.deepEqual(broken.calls, [['follow', 'Alice']]);
  assert.equal(broken.agent.snapshot().lastResult.source, 'fallback');
});

test('assisted mode requires approval and rechecks movement state', async () => {
  const { agent, state, calls } = setup('assisted', { async generate() { return { text: '{"version":1,"action":"continue"}' }; } });
  await agent.tick();
  assert.equal(agent.snapshot().pendingApproval, true); assert.equal(calls.length, 0);
  state.ready = false; assert.equal(agent.approve(), false); assert.equal(calls.length, 0);
  state.ready = true; await agent.tick(); assert.equal(agent.approve(), true);
  assert.deepEqual(calls, [['follow', 'Alice']]);
});

test('pause and mode changes cancel in-flight decisions without late execution', async () => {
  let resolve;
  const { agent, calls } = setup('llm', { generate() { return new Promise(done => { resolve = done; }); } });
  const pending = agent.tick();
  await new Promise(setImmediate);
  agent.pause(); resolve({ text: '{"version":1,"action":"continue"}' });
  await pending;
  assert.deepEqual(calls, []);
  agent.setMode('default'); agent.resume(); await agent.tick();
  assert.deepEqual(calls, [['follow', 'Alice']]);
  agent.shutdown();
});

test('OpenAI-compatible adapter sends chat request and parses usage through a local HTTP server', async t => {
  let captured;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => { captured = { path: req.url, auth: req.headers.authorization, body: JSON.parse(body) };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ model: 'local', choices: [{ message: { content: '{"version":1,"action":"continue"}' } }], usage: { prompt_tokens: 10, completion_tokens: 3 } })); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const registry = new ProviderRegistry();
  registry.register('openai-compatible', createOpenAICompatibleProvider({ baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'test-key' }));
  const result = await registry.generate('openai-compatible', { model: 'local', messages: [{ role: 'user', content: '{}' }], maxOutputTokens: 64 });
  assert.equal(captured.path, '/v1/chat/completions'); assert.equal(captured.auth, 'Bearer test-key');
  assert.equal(captured.body.model, 'local'); assert.equal(result.usage.promptTokens, 10);
  assert.match(result.text, /continue/);
});

test('model wait is asynchronous, and timeout falls back without blocking other timers', async () => {
  let timerRan = false;
  const { agent, calls } = setup('llm', { generate() { return new Promise(() => {}); } });
  const result = agent.tick();
  await new Promise(resolve => setTimeout(() => { timerRan = true; resolve(); }, 5));
  assert.equal(timerRan, true);
  assert.equal(calls.length, 0);
  await result;
  assert.deepEqual(calls, [['follow', 'Alice']]);
  assert.equal(agent.snapshot().lastResult.source, 'fallback');
});

test('LLM cannot select a different target or inject extra fields', async () => {
  const { agent, calls } = setup('llm', { async generate() {
    return { text: '{"version":1,"action":"continue","target":"Mallory"}' };
  } });
  await agent.tick();
  assert.deepEqual(calls, [['follow', 'Alice']]);
  assert.equal(agent.snapshot().lastResult.source, 'fallback');
});

test('launcher accepts agent flags and validates configuration before connecting', () => {
  const { spawnSync } = require('node:child_process');
  const { join } = require('node:path');
  const root = join(__dirname, '..');
  const help = spawnSync('bash', ['./start', '--help'], { cwd: root, encoding: 'utf8' });
  assert.equal(help.status, 0); assert.match(help.stdout, /--agent MODE/); assert.match(help.stdout, /--chat-mode MODE/); assert.match(help.stdout, /--ai-model-limits JSON/); assert.match(help.stdout, /--ai-budget-mode MODE/);
  const result = spawnSync('bash', ['./start', '--host', 'example.invalid', '--agent', 'llm'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, FILBOT_ALLOWED_SERVERS: 'example.invalid:25565',
      FILBOT_AI_BASE_URL: '', FILBOT_AI_MODEL: '' }
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /require --ai-model and --ai-base-url/);
});

test('manual follow is never stopped or replaced and agent-owned replans are rate-limited', async () => {
  const { agent, state, calls } = setup('llm', { async generate() { return { text: '{"version":1,"action":"repath"}' }; } });
  state.followTarget = 'Bob';
  await agent.tick(); agent.pause();
  assert.deepEqual(calls, []);
  state.followTarget = null; agent.resume(); await new Promise(setImmediate);
  await agent.tick(); await agent.tick();
  assert.equal(calls.filter(call => call[0] === 'follow').length, 1);
  assert.equal(calls.filter(call => call[0] === 'repath').length, 1);
  agent.shutdown();
});

test('HTTP errors do not expose response body or credentials and trigger offline fallback', async () => {
  const adapter = createOpenAICompatibleProvider({ baseUrl: 'https://provider.invalid/v1', apiKey: 'private-key',
    fetchImpl: async () => new Response('private response', { status: 429, headers: { 'retry-after': '1' } }) });
  await assert.rejects(() => adapter.generate({ model: 'x', messages: [], temperature: 0, maxOutputTokens: 64 }), error => {
    assert.equal(error.status, 429);
    assert.equal(error.retryAfterMs, 1000);
    assert.doesNotMatch(error.message, /private/);
    return true;
  });
  const { agent, calls } = setup('hybrid', adapter);
  await agent.tick();
  assert.deepEqual(calls, [['follow', 'Alice']]);
  assert.equal(agent.snapshot().lastResult.source, 'fallback');
});


test('AI usage limits accept explicit model metadata and reject malformed budgets', () => {
  const valid = parseAgentConfig(['--agent-config', 'config.json'], {}, () => JSON.stringify({
    modelLimits: { 'llama3:8b': { context: 8192, maxInput: 7000, maxOutput: 1024, margin: 128 } },
    aiBudgetMode: 'strict',
    aiBudgets: { global: { total: 50000 }, providers: { ollama: { input: 40000, output: 10000 } } },
    aiRateLimits: { global: { requestsPerMinute: 20 }, providers: { ollama: { tokensPerMinute: 100000 } } }
  }));
  assert.equal(valid.modelLimits['llama3:8b'].context, 8192);
  assert.equal(valid.aiBudgetMode, 'strict');
  assert.equal(valid.aiBudgets.global.total, 50000);
  assert.equal(valid.aiRateLimits.providers.ollama.tokensPerMinute, 100000);
  assert.throws(() => parseAgentConfig(['--agent-config', 'bad.json'], {}, () => JSON.stringify({
    aiBudgets: { global: { total: -1 } }
  })), /non-negative/);
  // Per-field maxima may sum to more than context; each request is checked against the combined context separately.
  assert.doesNotThrow(() => parseAgentConfig(['--agent-config', 'valid.json'], {}, () => JSON.stringify({
    modelLimits: { model: { context: 100, maxInput: 90, maxOutput: 90 } }
  })));
  assert.throws(() => parseAgentConfig(['--agent-config', 'bad.json'], {}, () => JSON.stringify({
    modelLimits: { model: { context: 100, maxInput: 101, maxOutput: 90 } }
  })), /Invalid context limit/);
  assert.throws(() => parseAgentConfig(['--agent-config', 'bad.json'], {}, () => JSON.stringify({
    aiRateLimits: { providers: null }
  })), /provider rate limits/);
});

test('AI model limits can be provided through the documented JSON CLI option', () => {
  const config = parseAgentConfig(['--ai-model-limits', '{"local-model":{"context":4096,"maxInput":3500,"maxOutput":512}}'], {});
  assert.equal(config.modelLimits['local-model'].maxOutput, 512);
});


test('follow-agent generation uses the central request manager instead of ProviderRegistry', async () => {
  let captured;
  const registry = { generate: async () => { throw new Error('direct registry must not be used'); } };
  const requestManager = { status: () => ({ paused: false }), hasModel: () => true, generate: async (provider, request, options) => {
    captured = { provider, request, options };
    return { text: '{"version":1,"action":"continue"}' };
  } };
  const { agent, calls } = setup('hybrid', registry, requestManager);
  await agent.tick();
  assert.equal(captured.provider, 'mock-provider');
  assert.equal(captured.options.category, 'agent_decision');
  assert.equal(captured.request.maxOutputTokens, 64);
  assert.deepEqual(calls, [['follow', 'Alice']]);
  agent.shutdown();
});


test('AI modes cannot start without explicit context limits for the exact model', () => {
  assert.throws(() => parseAgentConfig(['--agent', 'hybrid', '--ai-model', 'local-model'], {}), /explicit context/);
  assert.throws(() => parseAgentConfig(['--chat-mode', 'ai', '--ai-model', 'local-model'], {}), /explicit context/);
  assert.doesNotThrow(() => parseAgentConfig(['--agent', 'hybrid', '--ai-model', 'local-model',
    '--ai-model-limits', '{"local-model":{"context":4096,"maxInput":3500,"maxOutput":512}}'], {}));
});


test('strict AI budget configuration requires at least one numeric budget cap', () => {
  assert.throws(() => parseAgentConfig(['--agent-config', 'strict.json'], {}, () => JSON.stringify({
    aiBudgetMode: 'strict'
  })), /requires at least one explicit numeric cap/);
  assert.throws(() => parseAgentConfig(['--agent-config', 'strict.json'], {}, () => JSON.stringify({
    aiBudgetMode: 'strict', aiBudgets: { global: { total: null } }
  })), /requires at least one explicit numeric cap/);
  assert.doesNotThrow(() => parseAgentConfig(['--agent-config', 'strict.json'], {}, () => JSON.stringify({
    aiBudgetMode: 'strict', aiBudgets: { global: { total: 0 } }
  })));
});


test('follow agent never executes fallback after request manager becomes paused', async () => {
  let paused = false;
  const requestManager = {
    hasModel: () => true,
    status: () => ({ paused }),
    async generate() { paused = true; throw Object.assign(new Error('ledger degraded'), { code: 'AI_LEDGER_UNAVAILABLE' }); }
  };
  const registry = { generate: async () => { throw new Error('fallback must not use direct registry'); } };
  const { agent, calls } = setup('hybrid', registry, requestManager);
  await agent.tick();
  assert.equal(agent.snapshot().paused, true);
  assert.deepEqual(calls, []);
  agent.shutdown();
});


test('checked-in AI config example uses the active agent loader schema safely', () => {
  const examplePath = path.join(__dirname, '..', 'ai', 'config.example.json');
  const example = parseAgentConfig(['--agent-config', examplePath], {});
  assert.equal(example.mode, 'default');
  assert.equal(example.chatMode, 'canned');
  assert.equal(example.provider, 'ollama');
  assert.ok(Object.hasOwn(example.modelLimits, example.model));
  assert.equal(example.aiUsageDir, './data/ai-usage');
  const enabled = parseAgentConfig(['--agent-config', examplePath, '--chat-mode', 'ai'], {});
  assert.equal(enabled.chatMode, 'ai');
  assert.equal(enabled.model, 'YOUR_EXACT_MODEL_TAG');
});

test('rate-limit configuration uses CLI over environment over file and retains legacy provider scopes', () => {
  const read = () => JSON.stringify({ aiRateLimits: { global: { requestsPerMinute: 11 } } });
  const fileArgs = ['--agent-config', 'config.json'];
  const env = { FILBOT_AI_RATE_LIMITS: '{"global":{"tokensPerMinute":200}}' };
  assert.deepEqual(parseAgentConfig([], {}).aiRateLimits, {});
  assert.deepEqual(parseAgentConfig(fileArgs, {}, read).aiRateLimits, { global: { requestsPerMinute: 11 } });
  assert.deepEqual(parseAgentConfig(fileArgs, env, read).aiRateLimits, { global: { tokensPerMinute: 200 } });
  assert.deepEqual(parseAgentConfig([...fileArgs, '--ai-rate-limits', '{"global":{"requestsPerMinute":3},"providers":{"ollama":{"tokensPerMinute":50}}}'], env, read).aiRateLimits,
    { global: { requestsPerMinute: 3 }, providers: { ollama: { tokensPerMinute: 50 } } });
});

test('rate-limit CLI and environment reject malformed JSON and invalid scopes', () => {
  for (const bad of ['{', 'null', '[]', '"string"', '{"global":{"requestsPerMinute":0}}',
    '{"global":{"tokensPerMinute":-1}}', '{"global":{"tokensPerMinute":1.5}}',
    '{"global":{"unknown":1}}', '{"unexpected":{}}', '{"providers":{"bad key":{"requestsPerMinute":1}}}']) {
    assert.throws(() => parseAgentConfig(['--ai-rate-limits', bad], {}), /AI rate|provider rate/);
    assert.throws(() => parseAgentConfig([], { FILBOT_AI_RATE_LIMITS: bad }), /AI rate|provider rate/);
  }
  assert.throws(() => parseAgentConfig(['--agent-config', 'config.json'], {}, () => JSON.stringify({ aiRateLimits: '{"global":{}}' })), /AI rate/);
});

test('launcher accepts and validates the rate-limits option before connecting', () => {
  const { spawnSync } = require('node:child_process');
  const root = path.join(__dirname, '..');
  const help = spawnSync('bash', ['./start', '--help'], { cwd: root, encoding: 'utf8' });
  assert.equal(help.status, 0); assert.match(help.stdout, /--ai-rate-limits JSON/);
  const result = spawnSync('bash', ['./start', '--host', 'example.invalid', '--ai-rate-limits', '{bad'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, FILBOT_ALLOWED_SERVERS: 'example.invalid:25565' }
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr + result.stdout, /Invalid AI rate limits JSON/);
  assert.doesNotMatch(result.stderr + result.stdout, /Unknown option/);
});

test('parsed global CLI rate limits and exact-model caps govern the shared request manager across providers', async () => {
  const { createRequestManager } = require('../src/ai/request-manager');
  const { createTokenManager } = require('../src/ai/token-manager');
  const config = parseAgentConfig([
    '--ai-rate-limits', '{"global":{"requestsPerMinute":1}}',
    '--ai-model-limits', '{"exact-model":{"context":4096,"maxInput":3500,"maxOutput":10}}'
  ], {});
  let calls = 0;
  const manager = createRequestManager({
    invoke: async () => { calls++; return { text: 'ok', usage: { promptTokens: 1, completionTokens: 1 } }; },
    tokenManager: createTokenManager(), modelLimits: config.modelLimits, rateLimits: config.aiRateLimits,
    queueTimeoutMs: 30, executionTimeoutMs: 500, overallTimeoutMs: 500
  });
  const input = { model: 'exact-model', maxOutputTokens: 10,
    messages: [{ role: 'system', content: 'safety' }, { role: 'user', content: 'hello' }] };
  try {
    assert.throws(() => manager.submit('ollama', { ...input, model: 'other-model' }), { code: 'AI_MODEL_LIMITS_REQUIRED' });
    assert.throws(() => manager.submit('ollama', { ...input, maxOutputTokens: 11 }), { code: 'AI_OUTPUT_LIMIT' });
    await manager.generate('ollama', input);
    await assert.rejects(manager.generate('openai-compatible', input), { code: 'AI_QUEUE_TIMEOUT' });
    assert.equal(calls, 1);
  } finally { await manager.close(); }
});

test('incoming AI chat cooldown and global request limits are configurable and bounded', () => {
  const values = parseAgentConfig([
    '--chat-input-cooldown', '7000',
    '--chat-max-requests-per-minute', '35',
    '--chat-max-concurrent-requests', '6'
  ], {});
  assert.equal(values.chatInputCooldownMs, 7000);
  assert.equal(values.chatMaxRequestsPerMinute, 35);
  assert.equal(values.chatMaxConcurrentRequests, 6);
  const fromEnvironment = parseAgentConfig([], {
    FILBOT_CHAT_INPUT_COOLDOWN: '9000',
    FILBOT_CHAT_MAX_REQUESTS_PER_MINUTE: '50',
    FILBOT_CHAT_MAX_CONCURRENT_REQUESTS: '8'
  });
  assert.equal(fromEnvironment.chatInputCooldownMs, 9000);
  assert.equal(fromEnvironment.chatMaxRequestsPerMinute, 50);
  assert.equal(fromEnvironment.chatMaxConcurrentRequests, 8);
  assert.throws(() => parseAgentConfig(['--chat-input-cooldown', '500'], {}), /input cooldown/);
  assert.throws(() => parseAgentConfig(['--chat-max-requests-per-minute', '0'], {}), /requests per minute/);
  assert.throws(() => parseAgentConfig(['--chat-max-concurrent-requests', '17'], {}), /concurrent requests/);
});

test('Creative flight mirroring is opt-in and accepts a strict boolean environment setting', () => {
  assert.equal(parseAgentConfig([], {}).mirrorCreativeFlight, false);
  assert.equal(parseAgentConfig(['--allow-creative-follow-flight'], {}).mirrorCreativeFlight, true);
  assert.equal(parseAgentConfig([], { FILBOT_MIRROR_CREATIVE_FLIGHT: 'true' }).mirrorCreativeFlight, true);
  assert.equal(parseAgentConfig([], { FILBOT_MIRROR_CREATIVE_FLIGHT: '0' }).mirrorCreativeFlight, false);
  assert.throws(() => parseAgentConfig([], { FILBOT_MIRROR_CREATIVE_FLIGHT: 'sometimes' }), /must be true or false/);
  assert.throws(() => parseAgentConfig(['--agent-config', 'config.json'], {}, () =>
    Buffer.from(JSON.stringify({ mirrorCreativeFlight: 'true' }))), /must be a boolean/);
});
