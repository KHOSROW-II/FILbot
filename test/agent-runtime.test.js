'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { parseAgentConfig } = require('../src/agents/config');
const { createFollowAgent } = require('../src/agents/follow-agent');
const { ProviderRegistry } = require('../src/ai/provider-registry');
const { createOpenAICompatibleProvider } = require('../src/ai/providers/openai-compatible');

function setup(mode = 'default', adapter) {
  const config = { mode, target: 'Alice', provider: 'mock-provider', model: 'test', baseUrl: 'http://localhost/v1', timeoutMs: 100, intervalMs: 1000 };
  const state = { ready: true, followTarget: null, manualMovement: false, follow: {} };
  const calls = [];
  const host = { observe: () => ({ ...state }), follow(target) { calls.push(['follow', target]); state.followTarget = target; },
    stop() { calls.push(['stop']); state.followTarget = null; }, repath() { calls.push(['repath']); return true; } };
  const registry = adapter && new ProviderRegistry().register('mock-provider', adapter);
  const agent = createFollowAgent({ host, registry, config });
  return { agent, state, calls };
}

test('configuration precedence, goal validation, and secret handling', () => {
  const env = { FILBOT_AGENT: 'hybrid', FILBOT_AI_MODEL: 'env-model', FILBOT_AI_BASE_URL: 'http://localhost:8080/v1', KEY: 'secret' };
  const read = () => JSON.stringify({ mode: 'default', goal: 'follow:Bob', model: 'file-model', apiKeyEnv: 'KEY' });
  const c = parseAgentConfig(['--agent-config', 'x', '--agent', 'llm', '--ai-model', 'cli-model'], env, read);
  assert.equal(c.mode, 'llm'); assert.equal(c.model, 'cli-model'); assert.equal(c.target, 'Bob');
  assert.equal(JSON.stringify(c).includes('secret'), false);
  assert.throws(() => parseAgentConfig(['--goal', 'break:world'], {}), /Goal/);
  assert.throws(() => parseAgentConfig(['--agent', 'llm'], {}), /require/);
  assert.throws(() => parseAgentConfig(['--agent', 'llm', '--ai-model', 'x', '--ai-base-url', 'https://secret:pass@x/v1'], {}), /without credentials/);
  assert.throws(() => parseAgentConfig(['--agent', 'llm', '--ai-model', 'x', '--ai-base-url', 'http://remote/v1', '--ai-api-key-env', 'KEY'], { KEY: 'abc' }), /HTTPS/);
  assert.throws(() => parseAgentConfig(['--ai-timeout', '0'], {}), /timeout/);
  assert.throws(() => parseAgentConfig(['--agent-config', 'x'], {}, () => '{"apiKey":"secret"}'), /Unknown/);
});

test('AI player chat is explicit, model-backed, and independently configurable from gameplay mode', () => {
  const aiChat = parseAgentConfig(['--chat-mode', 'ai', '--ai-model', 'local-chat'], {});
  assert.equal(aiChat.mode, 'default');
  assert.equal(aiChat.chatMode, 'ai');
  assert.equal(aiChat.model, 'local-chat');
  assert.equal(parseAgentConfig([], {}).chatMode, 'canned');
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
  assert.equal(help.status, 0); assert.match(help.stdout, /--agent MODE/); assert.match(help.stdout, /--chat-mode MODE/);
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
    fetchImpl: async () => new Response('private response', { status: 429 }) });
  await assert.rejects(() => adapter.generate({ model: 'x', messages: [], temperature: 0, maxOutputTokens: 64 }), error => {
    assert.equal(error.status, 429);
    assert.doesNotMatch(error.message, /private/);
    return true;
  });
  const { agent, calls } = setup('hybrid', adapter);
  await agent.tick();
  assert.deepEqual(calls, [['follow', 'Alice']]);
  assert.equal(agent.snapshot().lastResult.source, 'fallback');
});
