'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createWebDashboard } = require('../src/web/dashboard');

async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-web-test-'));
  const directory = options.logDirectory || path.join(root, options.logDirectoryRelative || path.join('logs', 'structured'));
  await fs.mkdir(path.join(directory, 'ai', 'requests'), { recursive: true });
  await fs.writeFile(path.join(directory, 'session.jsonl'), '{"event":"test"}\n');
  await fs.writeFile(path.join(directory, 'ai', 'requests', 'requests.jsonl'), '{"timestamp":"2026-12-11T10:50:52.000Z","level":"ERROR","subsystem":"ai.requests","event":"AI_REQUEST_FAILED","context":{"reason":"AI_LEDGER_INVALID"}}\n');
  const commands = [];
  const toolCalls = [];
  const disabledTools = new Set();
  const toolAccessModes = new Map();
  const aiContextSettings = { conversationHistory: true, socialMemory: true, gameContext: true, capabilities: true, botAffect: true };
  const toolCatalogSource = options.getTools || (() => [
    { function: { name: 'inspect_world', description: 'Read the live world', parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } }, readOnly: true },
    { function: { name: 'look_at_me', description: 'Turn toward the Owner', parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } }, readOnly: false }
  ]);
  const toolCatalog = async botId => (await toolCatalogSource(botId) || []).map(item => {
    const definition = item && item.function ? item.function : item;
    const name = definition && definition.name;
    return {
      ...item,
      enabled: Boolean(name) && item.enabled !== false && !disabledTools.has(name),
      access: name && toolAccessModes.has(name) ? toolAccessModes.get(name)
        : item.access === 'owner_only' ? 'owner_only' : 'public'
    };
  });
  const dashboard = createWebDashboard({
    root, logDirectory: directory, host: options.host || '127.0.0.1', port: 0,
    password: options.password,
    accessConfig: options.accessConfig,
    env: options.env,
    maxLoginFailureRecords: options.maxLoginFailureRecords,
    loginClientKey: options.loginClientKey,
    backupTimeoutMs: options.backupTimeoutMs,
    backupMaxBytes: options.backupMaxBytes,
    backupMaxEntries: options.backupMaxEntries,
    spawnBackup: options.spawnBackup,
    ownerAuth: { snapshot: () => ({ code: '123456' }) },
    botFleet: options.botFleet,
    proxyPool: options.proxyPool,
    getLogDirectory: options.getLogDirectory ? botId => options.getLogDirectory(botId, root) : undefined,
    getStorageStatus: options.getStorageStatus,
    getStatus: botId => options.getStatus ? options.getStatus(botId) : ({ connected: true, username: 'testbot' }),
    getAiContextSettings: botId => options.getAiContextSettings ? options.getAiContextSettings(botId) : ({ ...aiContextSettings, playerProfile: false }),
    onAiContextSettingChange: async ({ key, enabled }, botId) => {
      if (options.onAiContextSettingChange) return options.onAiContextSettingChange({ key, enabled }, botId);
      if (!Object.hasOwn(aiContextSettings, key)) throw new Error('Unknown setting');
      aiContextSettings[key] = enabled;
      return { ...aiContextSettings, playerProfile: false };
    },
    getConsole: options.getConsole || (() => ({ chat: ['[12:00:00] hello'], logs: ['[12:00:01] [INFO] ready'] })),
    onCustomPacket: options.onCustomPacket,
    getPacketStatus: options.getPacketStatus,
    onPacketPoolAction: options.onPacketPoolAction,
    getPacketPoolStatus: options.getPacketPoolStatus,
    getCommands: options.getCommands || (() => [{ command: 'help', description: 'Show help', insert: 'help' }, { command: '.exit', description: 'Disconnect', insert: '.exit' }]),
    getTools: botId => toolCatalog(botId),
    getDeveloperTools: options.getDeveloperTools || (() => [
      { id: 'check-data-policy', title: 'Data policy check', script: 'check-data-policy.js', category: 'Configuration',
        description: 'Check deployment acknowledgement.', enabled: true, fields: [] },
      { id: 'run-tests', title: 'Run all tests', script: 'run-tests.js', category: 'Development',
        description: 'Disabled in production.', enabled: false, disabledReason: 'Run in CI.', fields: [] }
    ]),
    getDeveloperToolContext: options.getDeveloperToolContext || (async () => ({
      server: { host: 'test.example', port: 25565 }, profilePlayers: ['alice'],
      profileStorage: { enabled: true, keyConfiguration: 'complete' }
    })),
    onDeveloperTool: async (input, botId) => {
      if (options.onDeveloperTool) return options.onDeveloperTool(input, botId);
      return { exitCode: 0, stdout: 'ok', received: input };
    },
    onTool: async (input, botId) => { toolCalls.push(input); return options.onTool ? options.onTool(input, botId) : { status: 'ok', name: input.name, arguments: input.arguments }; },
    onToolToggle: async ({ name, enabled }, botId) => {
      if (options.onToolToggle) return options.onToolToggle({ name, enabled }, botId);
      if (!(await toolCatalog(botId)).some(item => (item.function ? item.function.name : item.name) === name)) return false;
      if (enabled) disabledTools.delete(name); else disabledTools.add(name);
      return true;
    },
    onToolToggleAll: async (enabled, botId) => {
      if (options.onToolToggleAll) return options.onToolToggleAll(enabled, botId);
      for (const item of await toolCatalogSource(botId) || []) {
        const definition = item && item.function ? item.function : item;
        if (definition && definition.name) {
          if (enabled) disabledTools.delete(definition.name); else disabledTools.add(definition.name);
        }
      }
      return true;
    },
    onToolAccessChange: async ({ name, access }, botId) => {
      if (options.onToolAccessChange) return options.onToolAccessChange({ name, access }, botId);
      if (!(await toolCatalog(botId)).some(item => (item.function ? item.function.name : item.name) === name)) return false;
      toolAccessModes.set(name, access);
      return true;
    },
    onCommand: async (command, botId) => { commands.push(command); if (options.onCommand) await options.onCommand(command, botId); },
    onPlayerAnalyzerFocus: async enabled => options.onPlayerAnalyzerFocus
      ? options.onPlayerAnalyzerFocus(enabled) : { enabled }
  });
  const address = await dashboard.start();
  t.after(async () => {
    await dashboard.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  return { dashboard, base: 'http://127.0.0.1:' + address.port, root, commands, toolCalls };
}

test('dashboard requires the per-run code and exposes status only after login', async t => {
  const { base, commands } = await fixture(t);
  const locked = await fetch(base + '/api/status');
  assert.equal(locked.status, 401);
  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const status = await fetch(base + '/api/status', { headers: { cookie } });
  assert.equal(status.status, 200);
  assert.deepEqual(await status.json(), {
    connected: true, username: 'testbot', ambient: null
  });
  const logFiles = await fetch(base + '/api/log-files', { headers: { cookie } });
  assert.equal(logFiles.status, 200);
  const listedLogs = await logFiles.json();
  assert.ok(listedLogs.files.some(file => file.path === 'ai/requests/requests.jsonl'));
  const selectedLog = await fetch(base + '/api/log-file?file=' + encodeURIComponent('ai/requests/requests.jsonl'), { headers: { cookie } });
  assert.equal(selectedLog.status, 200);
  const selectedLogBody = await selectedLog.json();
  assert.equal(selectedLogBody.file, 'ai/requests/requests.jsonl');
  assert.match(selectedLogBody.lines.join('\n'), /AI_LEDGER_INVALID/);
  const rejectedLog = await fetch(base + '/api/log-file?file=' + encodeURIComponent('../.env'), { headers: { cookie } });
  assert.equal(rejectedLog.status, 404);
  const files = await fetch(base + '/api/files', { headers: { cookie } });
  assert.equal(files.status, 200);
  assert.ok((await files.json()).files.some(file => file.path === 'logs/structured/session.jsonl'));
  const download = await fetch(base + '/api/download?file=' + encodeURIComponent('logs/structured/session.jsonl'), { headers: { cookie } });
  assert.equal(download.status, 200);
  assert.match(await download.text(), /"event":"test"/);
  const traversal = await fetch(base + '/api/download?file=' + encodeURIComponent('../.env'), { headers: { cookie } });
  assert.equal(traversal.status, 404);
  const commandList = await fetch(base + '/api/commands', { headers: { cookie } });
  assert.equal(commandList.status, 200);
  assert.deepEqual((await commandList.json()).commands, [
    { command: 'help', description: 'Show help', insert: 'help' },
    { command: '.exit', description: 'Disconnect', insert: '.exit' }
  ]);
  const consoleResponse = await fetch(base + '/api/console', { headers: { cookie } });
  assert.equal(consoleResponse.status, 200);
  assert.deepEqual(await consoleResponse.json(), { chat: ['[12:00:00] hello'], logs: ['[12:00:01] [INFO] ready'] });
  const commandResponse = await fetch(base + '/api/command', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ command: 'agent status' })
  });
  assert.equal(commandResponse.status, 202);
  assert.deepEqual(commands, ['agent status']);
  for (const command of ['show-code', 'regenerate-code', '.exit']) {
    const response = await fetch(base + '/api/command', {
      method: 'POST', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ command })
    });
    assert.equal(response.status, 202);
  }
  assert.deepEqual(commands, ['agent status', 'show-code', 'regenerate-code', '.exit']);
});

test('AI context controls are authenticated, persistent through callbacks and cannot enable player profiles', async t => {
  const { base } = await fixture(t);
  const denied = await fetch(base + '/api/ai-context');
  assert.equal(denied.status, 401);

  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];

  let settings = await (await fetch(base + '/api/ai-context', { headers: { cookie } })).json();
  assert.equal(settings.settings.playerProfile, false);
  assert.equal(settings.settings.conversationHistory, true);

  const disabled = await fetch(base + '/api/ai-context', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ key: 'conversationHistory', enabled: false })
  });
  assert.equal(disabled.status, 200);
  settings = await disabled.json();
  assert.equal(settings.settings.conversationHistory, false);
  assert.equal(settings.settings.playerProfile, false);

  const forbidden = await fetch(base + '/api/ai-context', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ key: 'playerProfile', enabled: true })
  });
  assert.equal(forbidden.status, 400);

  const invalid = await fetch(base + '/api/ai-context', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ key: 'gameContext', enabled: 'off' })
  });
  assert.equal(invalid.status, 400);
});

test('dashboard exposes a protected tool catalogue and executes known tools', async t => {
  const { base, toolCalls } = await fixture(t);
  const denied = await fetch(base + '/api/tools');
  assert.equal(denied.status, 401);

  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const catalogue = await fetch(base + '/api/tools', { headers: { cookie } });
  assert.equal(catalogue.status, 200);
  assert.deepEqual((await catalogue.json()).tools.map(tool => [tool.name, tool.readOnly, tool.enabled]), [
    ['inspect_world', true, true], ['look_at_me', false, true]
  ]);

  const executed = await fetch(base + '/api/tools/execute', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ name: 'inspect_world', arguments: {} })
  });
  assert.equal(executed.status, 200);
  assert.deepEqual((await executed.json()).result, { status: 'ok', name: 'inspect_world', arguments: {} });
  assert.deepEqual(toolCalls, [{ name: 'inspect_world', arguments: {} }]);

  const unknown = await fetch(base + '/api/tools/execute', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ name: 'not_a_tool', arguments: {} })
  });
  assert.equal(unknown.status, 404);

  const invalid = await fetch(base + '/api/tools/execute', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ name: 'inspect_world', arguments: [] })
  });
  assert.equal(invalid.status, 400);
});

test('dashboard tool controls are authenticated, per-tool, bulk, and enforced at execution', async t => {
  const { base, toolCalls } = await fixture(t);
  const denied = await fetch(base + '/api/tools/toggle', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'build_blocks', enabled: false })
  });
  assert.equal(denied.status, 401);

  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const toggle = async (name, enabled) => fetch(base + '/api/tools/toggle', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ name, enabled })
  });

  const off = await toggle('look_at_me', false);
  assert.equal(off.status, 200);
  let catalogue = await (await fetch(base + '/api/tools', { headers: { cookie } })).json();
  assert.deepEqual(catalogue.tools.map(tool => [tool.name, tool.enabled]), [
    ['inspect_world', true], ['look_at_me', false]
  ]);

  const blocked = await fetch(base + '/api/tools/execute', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ name: 'look_at_me', arguments: {} })
  });
  assert.equal(blocked.status, 409);
  assert.deepEqual(toolCalls, []);

  const on = await toggle('look_at_me', true);
  assert.equal(on.status, 200);
  const enabled = await fetch(base + '/api/tools/execute', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ name: 'look_at_me', arguments: {} })
  });
  assert.equal(enabled.status, 200);
  assert.deepEqual(toolCalls, [{ name: 'look_at_me', arguments: {} }]);

  const invalid = await toggle('unknown_tool', false);
  assert.equal(invalid.status, 404);
  const malformed = await fetch(base + '/api/tools/toggle', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ name: 'inspect_world', enabled: 'false' })
  });
  assert.equal(malformed.status, 400);

  const allOff = await fetch(base + '/api/tools/toggle-all', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ enabled: false })
  });
  assert.equal(allOff.status, 200);
  catalogue = await (await fetch(base + '/api/tools', { headers: { cookie } })).json();
  assert.equal(catalogue.tools.every(tool => !tool.enabled), true);
  const allOn = await fetch(base + '/api/tools/toggle-all', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ enabled: true })
  });
  assert.equal(allOn.status, 200);
});

test('dashboard exposes a protected code-tools catalogue and executes only enabled utilities', async t => {
  const { base } = await fixture(t);
  const denied = await fetch(base + '/api/developer-tools');
  assert.equal(denied.status, 401);

  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const catalogue = await fetch(base + '/api/developer-tools', { headers: { cookie } });
  assert.equal(catalogue.status, 200);
  const body = await catalogue.json();
  assert.deepEqual(body.tools.map(tool => [tool.id, tool.enabled]), [
    ['check-data-policy', true], ['run-tests', false]
  ]);
  assert.deepEqual(body.context.profilePlayers, ['alice']);
  assert.deepEqual(body.context.server, { host: 'test.example', port: 25565 });

  const executed = await fetch(base + '/api/developer-tools/execute', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ name: 'check-data-policy', arguments: {} })
  });
  assert.equal(executed.status, 200);
  const result = await executed.json();
  assert.equal(result.result.exitCode, 0);
  assert.deepEqual(result.result.received, { name: 'check-data-policy', arguments: {} });

  const disabled = await fetch(base + '/api/developer-tools/execute', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ name: 'run-tests', arguments: {} })
  });
  assert.equal(disabled.status, 404);

  const unknown = await fetch(base + '/api/developer-tools/execute', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ name: '../start', arguments: {} })
  });
  assert.equal(unknown.status, 400);
});

test('dashboard locks the client after five invalid access codes', async t => {
  const { base } = await fixture(t);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await fetch(base + '/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: '000000' })
    });
    assert.equal(response.status, 401);
  }
  const blocked = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  assert.equal(blocked.status, 429);
});


test('configured panel password replaces the per-run Owner code', async t => {
  const password = 'a-long-test-password-2026';
  const { base } = await fixture(t, { password });
  const oldCode = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  assert.equal(oldCode.status, 401);
  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: password })
  });
  assert.equal(login.status, 200);
});


test('Proxy Pool dashboard APIs expose status and operator controls to authenticated sessions', async t => {
  const calls = [];
  let snapshot = {
    settings: { target: { host: 'mc.example.net', port: 25565, version: '1.20.4' }, maxPingMs: 100 },
    sources: [],
    proxies: [],
    activeQueue: [],
    reserveQueue: [],
    quarantinedQueue: [],
    groups: [],
    running: false,
    autoSetup: { enabled: false },
    buttons: { pull: 'idle', test: 'idle', start: 'idle' },
    counts: { total: 0, active: 0, reserve: 0, quarantined: 0, assignedGroups: 0 },
    lastError: null
  };
  const proxyPool = {
    status: () => snapshot,
    updateSettings: input => { calls.push(['config', input]); snapshot = { ...snapshot, sources: input.sources }; return snapshot; },
    pull: async () => { calls.push(['pull']); return { found: 4 }; },
    test: async () => { calls.push(['test']); return { tested: 4, accepted: 3, rejected: 1 }; },
    setAutoSetup: enabled => { calls.push(['auto', enabled]); snapshot = { ...snapshot, autoSetup: { enabled } }; return snapshot; },
    start: async () => { calls.push(['start']); snapshot = { ...snapshot, running: true }; return snapshot; },
    stop: async () => { calls.push(['stop']); snapshot = { ...snapshot, running: false }; return snapshot; }
  };
  const password = 'proxy-pool-dashboard-test-password';
  const { base } = await fixture(t, { proxyPool, password });
  const login = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: password })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const headers = { cookie, 'content-type': 'application/json' };

  const status = await fetch(base + '/api/proxy-pool/status', { headers });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).status.settings.maxPingMs, 100);

  const config = await fetch(base + '/api/proxy-pool/config', {
    method: 'POST', headers,
    body: JSON.stringify({
      sources: ['https://raw.githubusercontent.com/example/proxies/main/list.txt'],
      target: { host: 'mc.example.net', port: 25565, version: '1.20.4' },
      maxPingMs: 100, workers: 4, intervalMs: 5000, failureLimit: 3, timeoutMs: 7000
    })
  });
  assert.equal(config.status, 200);
  assert.equal((await config.json()).status.sources.length, 1);

  for (const [action, expectedStatus] of [['pull', 200], ['test', 200], ['auto-setup', 200], ['start', 200], ['stop', 200]]) {
    const body = action === 'auto-setup' ? { enabled: true } : {};
    const response = await fetch(base + '/api/proxy-pool/' + action, {
      method: 'POST', headers, body: JSON.stringify(body)
    });
    assert.equal(response.status, expectedStatus, action);
    await response.json();
  }
  assert.deepEqual(calls.map(call => call[0]), ['config', 'pull', 'test', 'auto', 'start', 'stop']);
  assert.equal(calls.find(call => call[0] === 'auto')[1], true);
});

test('public dashboard binding requires a long explicit password', async () => {
  const ownerAuth = { snapshot: () => ({ code: '123456' }) };
  assert.throws(() => createWebDashboard({ ownerAuth, host: '0.0.0.0', port: 0 }), /FILBOT_WEB_DASHBOARD_PASSWORD/);
  assert.throws(() => createWebDashboard({ ownerAuth, host: '0.0.0.0', port: 0, password: 'short' }), /16–1024 bytes/);
  assert.doesNotThrow(() => createWebDashboard({ ownerAuth, host: '0.0.0.0', port: 0, password: 'a-valid-test-password-2026' }));
});


test('dashboard defaults to Overview and retains the chat and events console', async t => {
  const { base } = await fixture(t);
  const response = await fetch(base + '/');
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.doesNotMatch(html, /id="botProxyWorker1"|id="botProxyWorker2"/,
    'proxy endpoints are not editable in Bot Editor');
  assert.match(html, /Proxy Pool automatically assigns two distinct healthy proxies/);
  assert.match(html, /id="overview" class="view"/);
  assert.match(html, /<button class="active" data-view="overview"/);
  assert.match(html, /id="console" class="view console-view hidden"/);
  assert.match(html, /id="consoleChat" class="feed"/);
  assert.match(html, /id="consoleLogs" class="feed"/);
  assert.match(html, /function parseAnsiSgrSegments/);
  assert.match(html, /function appendAnsiText/);
  assert.match(html, /id="fleetConnected"/);
  assert.match(html, /id="fleetConnecting"/);
  assert.match(html, /id="fleetOffline"/);
  assert.match(html, /id="overviewBotList"/);
  assert.match(html, /id="sLastReason"/);
  assert.match(html, /id="sNextRetry"/);
  assert.match(html, /overview-bot-card/);
  assert.match(html, /data-view="proxy-pool"/);
  assert.match(html, /id="proxy-pool" class="view hidden"/);
  assert.match(html, /id="proxyPoolForm"/);
  assert.match(html, /id="proxyPoolMaxPing" type="number" min="1" max="150" value="150"/);
  assert.match(html, /id="proxyPoolTimeout" type="number" min="500"/);
  assert.match(html, /Connection timeout only; this is not the ping limit/);
  assert.match(html, /id="proxyPoolPull"/);
  assert.match(html, /id="proxyPoolTest"/);
  assert.match(html, /id="proxyPoolAuto"/);
  assert.match(html, /id="proxyPoolStart"/);
  assert.match(html, /id="proxyPoolStop"/);
  assert.match(html, /function renderProxyPool/);
  assert.match(html, /botStatusBlink/);
  assert.match(html, /WAITING TO RETRY/);
  assert.match(html, /state==="waiting"/);
  assert.match(html, /overview-state-pill\.waiting \.dot/);
  assert.doesNotMatch(html, /Ambient movement/);
  const scriptStart = html.indexOf('<script>');
  const scriptEnd = html.indexOf('</script>', scriptStart);
  assert.ok(scriptStart >= 0 && scriptEnd > scriptStart, 'dashboard browser script must be present');
  const browserScript = html.slice(scriptStart + 8, scriptEnd);
  assert.doesNotThrow(() => new vm.Script(browserScript), 'dashboard browser script must parse');
  const ansiParserSource = browserScript.match(/function parseAnsiSgrSegments\(value\)\{[\\s\\S]*?\\n\}/u);
  assert.ok(ansiParserSource, 'ANSI SGR parser must be available to the chat renderer');
  const parseAnsiSgrSegments = vm.runInNewContext('(' + ansiParserSource[0] + ')');
  const rgbSegments = parseAnsiSgrSegments('\\u001b[38;2;255;16;16mR\\u001b[0mplain');
  assert.equal(rgbSegments[0].text, 'R');
  assert.equal(rgbSegments[0].style.color, '#ff1010');
  assert.equal(rgbSegments[1].text, 'plain');
  assert.equal(rgbSegments[1].style.color, undefined);
  const paletteSegments = parseAnsiSgrSegments('[93mY[0m');
  assert.equal(paletteSegments[0].style.color, '#ffff55');
  const formatSegments = parseAnsiSgrSegments('\\u001b[1;3;4;9mstyled');
  assert.equal(formatSegments[0].style.fontWeight, '700');
  assert.equal(formatSegments[0].style.fontStyle, 'italic');
  assert.equal(formatSegments[0].style.textDecoration, 'underline line-through');
  const safeSegments = parseAnsiSgrSegments('<img src=x onerror=alert(1)>');
  assert.equal(safeSegments[0].text, '<img src=x onerror=alert(1)>');
  assert.match(html, /id="copyChatFeed"/);
  assert.match(html, /id="copyEventFeed"/);
  assert.match(html, /function copyConsoleFeed/);
  assert.match(html, /data-view="logs"/);
  const sectionViews = ["overview", "bots", "logs", "packets", "proxy-pool", "files"];
  for (const section of sectionViews) {
    const button = html.match(new RegExp(`<button[^>]*data-view="${section}"[^>]*>([\\s\\S]*?)<\\/button>`));
    assert.ok(button, `navigation entry ${section} must exist`);
    assert.match(button[1], /<svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">/);
  }
  const sidebarStart = html.indexOf('<aside class="side">');
  const sidebarEnd = html.indexOf("</aside>", sidebarStart);
  const sidebar = html.slice(sidebarStart, sidebarEnd);
  assert.equal((sidebar.match(/<svg class="nav-icon"/g) || []).length, 7,
    "each sidebar destination and lock action must use an SVG icon");
  assert.match(html, /<button id="logout"[^>]*><span class="ico"><svg class="nav-icon"/);
  assert.doesNotMatch(html, /<span class="ico">[◫⌘≋⚒◉⌁⚙▤⤓▣]/u,
    "sidebar navigation must not use text glyphs or emoji as icons");
  assert.match(html, /data-view="console"/);
  assert.match(html, /data-view="tools"/);
  assert.match(html, /data-view="dashboard-settings"/);
  assert.doesNotMatch(html, /data-view="backups"/);
  assert.match(html, /data-backup-scope value="bots"/);
  assert.match(html, /id="storageHealthState"/);
  assert.match(html, /data-view="ai-context"/);
  assert.match(html, /id="ai-context" class="view hidden"/);
  assert.doesNotMatch(html, /Player-profile contents are never attached to ordinary chat requests/);
  assert.match(html, /data-view="developer-tools"/);
  assert.match(html, /id="developer-tools" class="view hidden"/);
  assert.match(html, /id="developerToolCatalogView"/);
  assert.match(html, /id="developerToolDetailView"/);
  assert.match(html, /id="developerToolForm"/);
  assert.match(html, /#developer-tools\//);
  assert.match(html, /developerToolDownload/);
  assert.match(html, /id="tools" class="view hidden"/);
  assert.match(html, /id="toolCatalogView"/);
  assert.match(html, /id="toolDetailView"/);
  assert.match(html, /id="toolForm"/);
  assert.match(html, /id="toolEnableAll"/);
  assert.match(html, /id="toolDisableAll"/);
  assert.doesNotMatch(html, /Enable or disable individual Mineflayer capabilities/);
  assert.match(html, /#tools\//);
  assert.match(html, /id="logFileSelect"/);
  assert.match(html, /id="logContent"/);
  assert.match(html, /copyLogRecord/);
  assert.match(html, /id="toggleCommandDirectory"/);
  assert.match(html, /id="commandDirectory"/);
  assert.match(html, /data-event-filter="all"/);
  assert.match(html, /data-event-filter="warn"/);
  assert.match(html, /data-event-filter="error"/);
  assert.match(html, /<button id="refresh"[^>]*class="icon"/);
  assert.equal((html.match(/id="refresh"/g) || []).length, 1, "there should be one compact refresh control");
  assert.match(html, /id="consoleForm" class="console-form"/);
  assert.doesNotMatch(html, /<pre id="packetStatus"/);
});


test('dashboard follows the configured structured log directory under runtime data', async t => {
  const { base } = await fixture(t, { logDirectoryRelative: path.join('data', 'logs', 'structured') });
  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const logFiles = await fetch(base + '/api/log-files', { headers: { cookie } });
  assert.equal(logFiles.status, 200);
  assert.ok((await logFiles.json()).files.some(file => file.path === 'ai/requests/requests.jsonl'));
  const files = await fetch(base + '/api/files', { headers: { cookie } });
  assert.equal(files.status, 200);
  assert.ok((await files.json()).files.some(file => file.path === 'data/logs/structured/session.jsonl'));
  const download = await fetch(base + '/api/download?file=' + encodeURIComponent('data/logs/structured/session.jsonl'), { headers: { cookie } });
  assert.equal(download.status, 200);
});


test('dashboard exposes per-tool access mode and validates authenticated changes', async t => {
  const accessChanges = [];
  const { base } = await fixture(t, {
    getTools: () => [
      { function: { name: 'inspect_world', description: 'Read the live world', parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } }, readOnly: true, enabled: true, access: 'public' },
      { function: { name: 'run_server_command', description: 'Run a server command', parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } }, readOnly: false, enabled: true, access: 'owner_only' }
    ],
    onToolAccessChange: async input => { accessChanges.push(input); return true; }
  });
  const login = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];

  const listed = await fetch(base + '/api/tools', { headers: { cookie } });
  assert.equal(listed.status, 200);
  const tools = (await listed.json()).tools;
  assert.equal(tools.find(tool => tool.name === 'inspect_world').access, 'public');
  assert.equal(tools.find(tool => tool.name === 'run_server_command').access, 'owner_only');

  const invalid = await fetch(base + '/api/tools/access', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'run_server_command', access: 'everyone' })
  });
  assert.equal(invalid.status, 400);

  const changed = await fetch(base + '/api/tools/access', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'run_server_command', access: 'public' })
  });
  assert.equal(changed.status, 200);
  assert.deepEqual(await changed.json(), { ok: true, name: 'run_server_command', access: 'public' });
  assert.deepEqual(accessChanges, [{ name: 'run_server_command', access: 'public' }]);

  const unknown = await fetch(base + '/api/tools/access', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'not_a_tool', access: 'public' })
  });
  assert.equal(unknown.status, 404);
});


test('dashboard exposes an authenticated direct Player Analyzer Full Focus control', async t => {
  const values = [];
  const { base } = await fixture(t, {
    onPlayerAnalyzerFocus: async enabled => { values.push(enabled); return { enabled }; }
  });
  const denied = await fetch(base + '/api/player-analyzer-focus', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true })
  });
  assert.equal(denied.status, 401);

  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const enabled = await fetch(base + '/api/player-analyzer-focus', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ enabled: true })
  });
  assert.equal(enabled.status, 200);
  assert.deepEqual(await enabled.json(), { ok: true, enabled: true });

  const disabled = await fetch(base + '/api/player-analyzer-focus', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ enabled: false })
  });
  assert.equal(disabled.status, 200);
  assert.deepEqual(await disabled.json(), { ok: true, enabled: false });
  assert.deepEqual(values, [true, false]);

  const invalid = await fetch(base + '/api/player-analyzer-focus', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ enabled: 'on' })
  });
  assert.equal(invalid.status, 400);
  assert.deepEqual(values, [true, false]);
});


test('dashboard routes authenticated bot-session and packet actions to the selected session', async t => {
  const calls = [];
  const child = {
    id: 'bot-0123456789ab', primary: false, username: 'BotTwo',
    server: 'mc.example.net:25565', connected: true, state: 'connected',
    status: { connected: true, username: 'BotTwo', server: 'mc.example.net:25565' }
  };
  const botFleet = {
    list(primaryStatus) {
      return [
        { id: 'primary', primary: true, username: primaryStatus.username || 'Main', server: 'main:25565', connected: true },
        child
      ];
    },
    addBot(input) {
      calls.push(['add', input.username]);
      return child;
    },
    async removeBot(id) {
      calls.push(['remove', id]);
      return { ok: true, id };
    },
    getStatus(id, primaryStatus) {
      return id === 'primary' ? primaryStatus : { ...child.status, id, primary: false };
    },
    getConsole(id, primaryConsole) {
      return id === 'primary' ? primaryConsole : { chat: ['[12:00:00] child chat'], logs: ['[12:00:01] [INFO] child ready'] };
    }
  };
  const onCommand = async (command, id) => calls.push(['command', id, command]);
  const onCustomPacket = async (action, payload, id) => {
    calls.push(['packet', id, action, payload.name || null]);
    return { sent: action === 'send' };
  };
  const getPacketStatus = async id => ({ running: false, id });
  const { base } = await fixture(t, {
    botFleet, onCommand, onCustomPacket, getPacketStatus,
    getStatus: id => id === 'primary'
      ? { connected: true, username: 'MainBot' }
      : { connected: true, username: 'BotTwo', id, primary: false },
    getConsole: id => id === 'primary'
      ? { chat: ['primary chat'], logs: ['primary log'] }
      : { chat: ['child chat'], logs: ['child log'] }
  });
  const unauthenticated = await fetch(base + '/api/bots');
  assert.equal(unauthenticated.status, 401);
  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const headers = { cookie, 'content-type': 'application/json', 'x-filbot-active-bot': child.id };

  const listed = await fetch(base + '/api/bots', { headers: { cookie } });
  assert.equal(listed.status, 200);
  const listedPayload = await listed.json();
  assert.deepEqual(listedPayload.bots.map(bot => bot.id), ['primary', child.id]);
  assert.equal(listedPayload.counts.total, 2);
  assert.match(listedPayload.rendered.workspaceHtml, /BotTwo/);
  assert.match(listedPayload.rendered.overviewHtml, /BotTwo/);

  const created = await fetch(base + '/api/bots', {
    method: 'POST', headers,
    body: JSON.stringify({ host: 'mc.example.net', port: 25565, username: 'BotTwo' })
  });
  assert.equal(created.status, 201);
  assert.equal((await created.json()).bot.id, child.id);
  assert.deepEqual(calls.shift(), ['add', 'BotTwo']);

  const workspaceFiles = await fetch(base + '/api/files', { headers: { cookie, 'x-filbot-active-bot': child.id } });
  assert.equal(workspaceFiles.status, 200, 'workspace files are shared data, not restricted to the primary bot');
  const storageStatus = await fetch(base + '/api/storage/status', { headers: { cookie, 'x-filbot-active-bot': child.id } });
  assert.equal(storageStatus.status, 200);

  const childStatus = await fetch(base + '/api/status', { headers: { cookie, 'x-filbot-active-bot': child.id } });
  assert.equal(childStatus.status, 200);
  assert.equal((await childStatus.json()).username, 'BotTwo');
  const childConsole = await fetch(base + '/api/console', { headers: { cookie, 'x-filbot-active-bot': child.id } });
  assert.deepEqual(await childConsole.json(), { chat: ['child chat'], logs: ['child log'] });

  const command = await fetch(base + '/api/command', {
    method: 'POST', headers,
    body: JSON.stringify({ command: 'agent status' })
  });
  assert.equal(command.status, 202);
  assert.deepEqual(calls.shift(), ['command', child.id, 'agent status']);

  const packet = await fetch(base + '/api/packet/send', {
    method: 'POST', headers,
    body: JSON.stringify({ name: 'custom_payload', payload: { channel: 'test:ping' }, bytesPerSecond: 1024, packetsPerSecond: 1 })
  });
  assert.equal(packet.status, 200);
  assert.equal((await packet.json()).status.id, child.id);
  assert.deepEqual(calls.shift(), ['packet', child.id, 'send', 'custom_payload']);

  const largePacket = await fetch(base + '/api/packet/send', {
    method: 'POST', headers,
    body: JSON.stringify({
      name: 'custom_payload',
      payload: { data: 'x'.repeat(12_000) },
      bytesPerSecond: 2_000_000,
      packetsPerSecond: 20
    })
  });
  assert.equal(largePacket.status, 200,
    'the packet API should accept payload bodies larger than the former 8 KiB request limit');
  assert.deepEqual(calls.shift(), ['packet', child.id, 'send', 'custom_payload']);

  const resumableStream = await fetch(base + '/api/packet/start', {
    method: 'POST', headers,
    body: JSON.stringify({
      name: 'custom_payload',
      payload: { channel: 'test:resume' },
      bytesPerSecond: 1024,
      packetsPerSecond: 1,
      durationMs: 5000,
      maxTotalPackets: 5,
      maxTotalBytes: 65536,
      resumeOnReconnect: true
    })
  });
  assert.equal(resumableStream.status, 200);
  assert.deepEqual(calls.shift(), ['packet', child.id, 'start', 'custom_payload']);

  const packetStatus = await fetch(base + '/api/packet/status', {
    headers: { cookie, 'x-filbot-active-bot': child.id }
  });
  assert.deepEqual(await packetStatus.json(), { status: { running: false, id: child.id } });

  const removed = await fetch(base + '/api/bots/' + child.id, { method: 'DELETE', headers: { cookie } });
  assert.equal(removed.status, 200);
  assert.deepEqual(calls.shift(), ['remove', child.id]);

  const invalidSession = await fetch(base + '/api/status', {
    headers: { cookie, 'x-filbot-active-bot': 'not-valid' }
  });
  assert.equal(invalidSession.status, 400);
});

test('dashboard renders the minimal KOXXH login, Overview-first shell and compact Packet Lab', async t => {
  const { base } = await fixture(t);
  const response = await fetch(base + '/');
  const html = await response.text();
  assert.match(html, /id="botWorkspaceList"/);
  assert.match(html, /data-view="bots"/);
  assert.match(html, /src="\/assets\/filbot-mascot\.webp"/);
  assert.match(html, /rel="icon" type="image\/webp" href="\/assets\/filbot-mascot\.webp"/);
  assert.match(html, /id="addBotButton"/);
  assert.match(html, /id="botForm" class="hidden"/);
  assert.match(html, /id="botForm" class="hidden" novalidate/,
    'the submit handler must receive clicks even when required fields are empty');
  assert.match(html, /Server host and Minecraft username are required/);
  assert.match(html, /function validateBotFormData/);
  assert.match(html, /Sending create request/);
  assert.match(html, /controller\.abort\(\),20000/);
  assert.match(html, /Check the Bot sessions list before retrying/);
  assert.match(html, /#botDialog button\.primary:hover[^}]*background:#b4ed57/);
  assert.match(html, /border-radius:5px!important;background:#080b10!important/);
  assert.match(html, /id="botDrawerEdit"/);
  assert.ok(html.includes("function parseBotServerEndpoint"), "bot editor must parse host and port separately");
  assert.ok(html.includes('parseBotServerEndpoint(config.host||bot.server'), "editor must normalize saved host values");
  assert.ok(html.includes('button.classList.remove("is-loading")'), "opening bot edit mode must clear stale loading state");
  assert.ok(html.includes("Bot management v2"), "bot management must use the dedicated operational workspace design");
  assert.ok(html.includes('data-view="console"><svg'), "console navigation must use an appropriate SVG icon");
  assert.ok(html.includes('data-view="packets"><svg'), "packet navigation must use an appropriate SVG icon");
  assert.ok(html.includes('id="botDrawerEdit" class="secondary"><svg'), "edit action must use an SVG icon");
  assert.match(html, /id="botDrawerOkay"/);
  assert.match(html, /id="botProfile"/);
  assert.match(html, /id="botChatMode"/);
  assert.match(html, /id="botAiModel"/);
  assert.match(html, /id="botAllowWorldChanges"/);
  assert.match(html, /Create bot & connect/);
  assert.match(html, /Save changes & restart/);
  assert.match(html, /id="botAgentFlags"/);
  assert.match(html, /bot-drawer-summary/);
  assert.match(html, /bot-drawer-nav-buttons/);
  assert.match(html, /Powered By KOXXH/);
  assert.match(html, /temporary minor project/);
  assert.match(html, /small, temporary project and will be removed from the team/);
  assert.match(html, /id="dashboard-bootstrap"/);
  assert.match(html, /background:#050607!important/);
  assert.match(html, /section-lock-overlay\{[^}]*backdrop-filter:none/);
  assert.match(html, /#botDialog\{[^}]*backdrop-filter:none/);
  assert.doesNotMatch(html, /backdrop-filter:blur\(/,
    'lock and drawer surfaces must not use a backdrop blur');
  assert.match(html, /mix-blend-mode:normal/);
  assert.doesNotMatch(html, /(?:linear|radial)-gradient\(/, 'the panel should use flat, unified surfaces');
  assert.doesNotMatch(html, /await applyBotDefaults/);
  assert.match(html, /Date\.now\(\)-botListLastRefresh>=5000/);
  assert.doesNotMatch(html, /PRIVATE OPERATOR ACCESS/);
  assert.doesNotMatch(html, /One console\.<br>/);
  assert.doesNotMatch(html, /class="login-aside"/);
  const loginForm = html.match(/<form id="loginForm"[^>]*>([\s\S]*?)<\/form>/u)?.[1];
  assert.ok(loginForm);
  assert.equal([...loginForm.matchAll(/<input\b/gu)].length, 1, "login should contain only one password input");
  assert.match(html, /<button class="active" data-view="overview"/);
  assert.ok(html.indexOf('data-view="overview"') < html.indexOf('data-view="console"'));
  assert.match(html, /id="botDialog" class="modal hidden"/);
  assert.match(html, /class="modal-card bot-drawer"/);
  assert.match(html, /data-view="tools"/);
  assert.match(html, /data-view="developer-tools"/);
  assert.match(html, /data-view="packets"/);
  assert.match(html, /id="packetName"/);
  assert.match(html, /id="packetPayload" maxlength="5000"/);
  assert.match(html, /id="packetPayloadCounter"/);
  assert.match(html, /id="packetBytesPerSecond"/);
  assert.match(html, /id="packetPacketsPerSecond"/);
  assert.match(html, /id="packetFlow"/);
  assert.match(html, /id="packetStreamBadge"/);
  assert.match(html, /packet-state-pill\.running/);
  assert.match(html, /STREAM RUNNING/);
  assert.match(html, /Minecraft connection: READY/);
  assert.match(html, /id="packetLogContent"/);
  assert.match(html, /id="packetLogFilter"/);
  assert.match(html, /id="packetLogSearch"/);
  assert.match(html, /id="packetLogCopy"/);
  assert.match(html, /Packet activity log/);
  assert.match(html, /Recent attempts · validation, protocol serialization and TCP transport events/);
  assert.match(html, /Rejected preflight requests are included/);
  assert.match(html, /id="packetReconnectMode"/);
  assert.match(html, /Pause and resume after reconnect/);
  assert.match(html, /Target rate limits and stream budgets are enforced automatically/);
  assert.doesNotMatch(html, /Targets listed exactly in FILBOT_PACKET_LAB_TRUSTED_IPS/);
  assert.match(html, /max="20000000" step="1" value="1024"/);
  assert.match(html, /id="packetPacketsPerSecond" type="number" min="1" max="1000"/);
  assert.match(html, /id="packetDurationMs"/);
  assert.match(html, /id="packetMaxTotalPackets"/);
  assert.match(html, /id="packetMaxTotalBytes"/);
  assert.match(html, /id="packetJsonFile" type="file"/);
  assert.match(html, /id="packetUploadJson"/);
  assert.match(html, /id="packetClearJson"/);
  assert.match(html, /new TextDecoder\("utf-8",\{fatal:true\}\)/);
  assert.match(html, /PACKET_JSON_UPLOAD_MAX_BYTES=26\*1024\*1024/);
  assert.match(html, /id="packetGeneratorMode"/);
  assert.match(html, /id="packetGeneratorSize"/);
  assert.match(html, /id="packetGeneratorEncoding"/);
  assert.match(html, /id="packetShellScript"/);
  assert.match(html, /runPacketShellScript/);
  assert.match(html, /Shell operators, command substitution and external commands are disabled/);
  assert.doesNotMatch(html, /packetPreset|Test profile|Generate JSON template/);
  assert.match(html, /id="settingsAiModel"/);
  assert.match(html, /id="settingsAllowWorldChanges"/);
  const inlineScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gu)][0]?.[1];
  assert.ok(inlineScript, 'dashboard should include its interactive script');
  assert.doesNotThrow(() => new vm.Script(inlineScript), 'inline dashboard JavaScript should parse');
  assert.doesNotMatch(html, /<pre id="packetStatus"/);
});
test('Packet Lab validates uploaded JSON bytes and runs only the restricted shell-like generator', async t => {
  const { base } = await fixture(t);
  const html = await (await fetch(base + '/')).text();
  const inlineScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gu)][0]?.[1];
  assert.ok(inlineScript);
  const start = inlineScript.indexOf('const PACKET_GENERATOR_MAX_BYTES');
  const end = inlineScript.indexOf('function renderPacketFlow(status)', start);
  assert.ok(start >= 0 && end > start);

  class MockElement {
    constructor(id) {
      this.id = id;
      this.value = id === 'packetGeneratorMode' ? 'schema' : '';
      this.textContent = '';
      this.placeholder = '';
      this.disabled = false;
      this.files = [];
      this.handlers = {};
      this.classList = { toggle() {} };
    }
    addEventListener(name, callback) { this.handlers[name] = callback; }
    dispatchEvent(event) { this.handlers[event.type]?.(event); return true; }
    click() {}
    closest() { return { classList: { toggle() {} } }; }
  }
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, new MockElement(id));
    return elements.get(id);
  };
  class MockEvent { constructor(type) { this.type = type; } }
  const context = {
    $, toast() {}, packetCatalogEntries: [], packetLoadedPayload: null, packetLoadedFileName: '',
    TextEncoder: require('node:util').TextEncoder,
    TextDecoder: require('node:util').TextDecoder,
    Event: MockEvent,
    atob: value => Buffer.from(value, 'base64').toString('binary'),
    btoa: value => Buffer.from(value, 'binary').toString('base64')
  };
  vm.createContext(context);
  const generatorSource = inlineScript.slice(start, end) + `
    globalThis.packetLabTools = { runPacketShellScript, loadPacketJsonFile, inspectPacketUploadJson, packetJsonPreview, setPacketPayloadObject };
  `;
  vm.runInContext(generatorSource, context);
  const tools = context.packetLabTools;

  const repeated = tools.runPacketShellScript('SIZE=12\nFILL=xy\nrepeat "$SIZE" "$FILL"');
  assert.equal(repeated.text, 'xy'.repeat(12));
  assert.equal(repeated.bytes, 24);
  assert.equal(tools.runPacketShellScript('printf "%s-%d-%X" hello 42 255').text, 'hello-42-FF');
  assert.throws(() => tools.runPacketShellScript('cat /etc/passwd'), /Unsupported shell-like command/u);
  assert.throws(() => tools.runPacketShellScript('emit safe | cat'), /Shell operators/u);
  assert.throws(() => tools.runPacketShellScript('repeat 20000001 A'), /repeat count/u);

  const valid = Buffer.from('{"channel":"test:upload","data":"hello"}', 'utf8');
  await tools.loadPacketJsonFile({
    name: 'packet.json', size: valid.length,
    arrayBuffer: async () => Uint8Array.from(valid).buffer
  });
  assert.match($('packetPayload').value, /test:upload/u);
  assert.equal($('packetPayload').readOnly, false);

  const previewValue = 'p'.repeat(6000);
  const previewFile = Buffer.from(JSON.stringify({ data: previewValue }), 'utf8');
  await tools.loadPacketJsonFile({
    name: 'preview.json', size: previewFile.length,
    arrayBuffer: async () => Uint8Array.from(previewFile).buffer
  });
  assert.equal($('packetPayload').value.length, 5000);
  assert.equal($('packetPayload').readOnly, true);
  assert.match($('packetPayloadCounter').textContent, /first 5,000 characters shown/u);
  assert.equal(vm.runInContext('packetLoadedPayload.data.length', context), previewValue.length);

  const largeValue = 'x'.repeat(256 * 1024 + 128);
  const large = Buffer.from(JSON.stringify({ data: largeValue }), 'utf8');
  await tools.loadPacketJsonFile({
    name: 'large.json', size: large.length,
    arrayBuffer: async () => Uint8Array.from(large).buffer
  });
  assert.equal($('packetPayload').value.length, 5000);
  assert.equal($('packetPayload').readOnly, true);
  assert.equal(vm.runInContext('packetLoadedPayload.data.length', context), largeValue.length);

  const generated = { data: 'g'.repeat(9000) };
  tools.setPacketPayloadObject(generated, 'Generated payload', 9000);
  assert.equal($('packetPayload').value.length, 5000);
  assert.equal($('packetPayload').readOnly, true);
  assert.equal(vm.runInContext('packetLoadedPayload.data.length', context), 9000);
  assert.equal(tools.packetJsonPreview({ message: 'say "hi"\\nnow' }).text, '{"message":"say \\"hi\\"\\\\nnow"}');

  await assert.rejects(
    () => tools.loadPacketJsonFile({ name: 'binary.json', size: 1, arrayBuffer: async () => Uint8Array.of(0xff).buffer }),
    /valid UTF-8/u
  );
  const invalid = Buffer.from('{"data":', 'utf8');
  await assert.rejects(
    () => tools.loadPacketJsonFile({ name: 'broken.json', size: invalid.length, arrayBuffer: async () => Uint8Array.from(invalid).buffer }),
    /Invalid JSON syntax/u
  );
  await assert.rejects(
    () => tools.loadPacketJsonFile({ name: 'array.json', size: 2, arrayBuffer: async () => Uint8Array.from(Buffer.from('[]')).buffer }),
    /first token is not/u
  );
});

test('login screen embeds the KOXXH logo and identifies the configured credential mode', async t => {
  const { base } = await fixture(t, { password: 'a-secure-dashboard-password' });
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  const html = await page.text();
  const loginFlexRule = html.indexOf(".login-screen{display:flex!important");
  const loginHiddenOverride = html.indexOf(".login-screen.hidden{display:none!important");
  assert.ok(loginFlexRule >= 0 && loginHiddenOverride > loginFlexRule,
    "The login screen must become display:none when showApp adds the hidden class");
  assert.match(html, /class="login-logo" src="\/assets\/koxxh-logo\.webp" alt="KOXXH logo"/u);

  const mode = await fetch(base + '/api/login/mode');
  assert.equal(mode.status, 200);
  assert.deepEqual(await mode.json(), { mode: 'dashboard_password' });

  const invalid = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  assert.equal(invalid.status, 401);
  assert.match((await invalid.json()).error, /Invalid dashboard password/u);
});


test('dashboard sessions are instance-bound and Logout revokes the cookie immediately', async t => {
  const password = 'shared-dashboard-password-2026';
  const first = await fixture(t, { password });
  const second = await fixture(t, { password });
  const login = await fetch(first.base + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: password })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];

  const localSession = await fetch(first.base + '/api/session', { headers: { cookie } });
  assert.equal(localSession.status, 200);
  const remoteSession = await fetch(second.base + '/api/session', { headers: { cookie } });
  assert.equal(remoteSession.status, 401);

  const logout = await fetch(first.base + '/api/logout', {
    method: 'POST', headers: { cookie }
  });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/u);
  const revoked = await fetch(first.base + '/api/session', { headers: { cookie } });
  assert.equal(revoked.status, 401);
});

test('login mode falls back to the temporary Owner code only when no dashboard password is configured', async t => {
  const { base } = await fixture(t);
  const mode = await fetch(base + '/api/login/mode');
  assert.equal(mode.status, 200);
  assert.deepEqual(await mode.json(), { mode: 'temporary_owner_code' });
});

test('dashboard serves the original KOXXH artwork as a same-origin WebP image', async t => {
  const { base } = await fixture(t);
  const response = await fetch(base + '/assets/koxxh-logo.webp');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /image\/webp/u);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.ok(bytes.length > 1000);
  assert.equal(bytes.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(bytes.subarray(8, 12).toString('ascii'), 'WEBP');

  const mascotResponse = await fetch(base + '/assets/filbot-mascot.webp');
  assert.equal(mascotResponse.status, 200);
  assert.match(mascotResponse.headers.get('content-type'), /image\/webp/u);
  const mascotBytes = Buffer.from(await mascotResponse.arrayBuffer());
  assert.ok(mascotBytes.length > 1000);
  assert.equal(mascotBytes.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(mascotBytes.subarray(8, 12).toString('ascii'), 'WEBP');
  assert.notDeepEqual(mascotBytes, bytes, 'the FILbot mascot and KOXXH login artwork must remain separate assets');
  for (const legacyPath of ['/assets/koxxh-logo.png', '/assets/koxxh-logo.svg']) {
    const legacy = await fetch(base + legacyPath, { redirect: 'manual' });
    assert.equal(legacy.status, 302);
    assert.equal(legacy.headers.get('location'), '/assets/koxxh-logo.webp');
  }
});

test('dashboard routes Tools, Code Tools and AI context to the selected bot session', async t => {
  const calls = [];
  const { base } = await fixture(t, {
    getTools: async botId => {
      calls.push(['tools:list', botId]);
      return [{ function: { name: 'inspect_world', description: 'Read world', parameters: { type: 'object', properties: {}, required: [] } }, readOnly: true }];
    },
    onTool: async (input, botId) => {
      calls.push(['tools:execute', botId, input.name]);
      return { status: 'ok' };
    },
    onToolToggle: async (input, botId) => {
      calls.push(['tools:toggle', botId, input.name, input.enabled]);
      return true;
    },
    getDeveloperTools: botId => {
      calls.push(['developer-tools:list', botId]);
      return [{ id: 'check-data-policy', title: 'Policy check', enabled: true, fields: [] }];
    },
    getDeveloperToolContext: async botId => {
      calls.push(['developer-tools:context', botId]);
      return { server: { host: 'bot.example', port: 25565 }, profilePlayers: [], profileStorage: { enabled: false } };
    },
    onDeveloperTool: async (input, botId) => {
      calls.push(['developer-tools:execute', botId, input.name]);
      return { exitCode: 0 };
    },
    getAiContextSettings: botId => {
      calls.push(['ai-context:get', botId]);
      return { conversationHistory: true, socialMemory: true, gameContext: true, capabilities: true, botAffect: true };
    },
    onAiContextSettingChange: async (input, botId) => {
      calls.push(['ai-context:set', botId, input.key, input.enabled]);
      return true;
    }
  });

  const login = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const headers = { cookie, 'x-filbot-active-bot': 'bot-0123456789ab', 'content-type': 'application/json' };

  const tools = await fetch(base + '/api/tools', { headers });
  assert.equal(tools.status, 200);
  assert.equal((await tools.json()).tools[0].name, 'inspect_world');

  const toggle = await fetch(base + '/api/tools/toggle', {
    method: 'POST', headers, body: JSON.stringify({ name: 'inspect_world', enabled: false })
  });
  assert.equal(toggle.status, 200);

  const runTool = await fetch(base + '/api/tools/execute', {
    method: 'POST', headers, body: JSON.stringify({ name: 'inspect_world', arguments: {} })
  });
  assert.equal(runTool.status, 200);

  const developerTools = await fetch(base + '/api/developer-tools', { headers });
  assert.equal(developerTools.status, 200);
  assert.equal((await developerTools.json()).tools[0].id, 'check-data-policy');

  const runDeveloperTool = await fetch(base + '/api/developer-tools/execute', {
    method: 'POST', headers, body: JSON.stringify({ name: 'check-data-policy', arguments: {} })
  });
  assert.equal(runDeveloperTool.status, 200);

  const aiContext = await fetch(base + '/api/ai-context', { headers });
  assert.equal(aiContext.status, 200);
  assert.equal((await aiContext.json()).settings.conversationHistory, true);

  const updateContext = await fetch(base + '/api/ai-context', {
    method: 'POST', headers, body: JSON.stringify({ key: 'conversationHistory', enabled: false })
  });
  assert.equal(updateContext.status, 200);
  assert.equal((await updateContext.json()).settings.conversationHistory, true);

  for (const action of ['tools:list', 'tools:execute', 'tools:toggle', 'developer-tools:list', 'developer-tools:context', 'developer-tools:execute', 'ai-context:get', 'ai-context:set']) {
    assert.ok(calls.some(call => call[0] === action && call[1] === 'bot-0123456789ab'), action);
  }
});


test('dashboard login exposes safe authentication stage diagnostics without secrets', async t => {
  const password = 'diagnostic-dashboard-password';
  const { base } = await fixture(t, { password });
  const rejected = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: 'not-the-password' })
  });
  assert.equal(rejected.status, 401);
  assert.equal(rejected.headers.get('x-filbot-auth-result'), 'rejected');

  const login = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'x-forwarded-proto': 'https', 'content-type': 'application/json' },
    body: JSON.stringify({ credential: password })
  });
  assert.equal(login.status, 200);
  assert.equal(login.headers.get('x-filbot-auth-result'), 'accepted');
  assert.match(login.headers.get('set-cookie'), /; Secure(?:;|$)/u);
  const cookie = login.headers.get('set-cookie').split(';')[0];

  const session = await fetch(base + '/api/session', { headers: { cookie } });
  assert.equal(session.status, 200);
  assert.equal(session.headers.get('x-filbot-auth-result'), 'valid');

  const missing = await fetch(base + '/api/session');
  assert.equal(missing.status, 401);
  assert.equal(missing.headers.get('x-filbot-auth-result'), 'missing_cookie');
});

test('dashboard rejects cross-origin state-changing requests before authentication', async t => {
  const { base } = await fixture(t);
  const response = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { origin: 'https://attacker.example', 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  assert.equal(response.status, 403);
  assert.match((await response.json()).error, /Cross-origin/);
});

test('dashboard marks session cookies Secure behind an HTTPS reverse proxy', async t => {
  const { base } = await fixture(t);
  const response = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'x-forwarded-proto': 'https', 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('set-cookie'), /; Secure(?:;|$)/);
});



test('dashboard login failure tracking is capped and evicts old client records', async t => {
  const { base } = await fixture(t, {
    maxLoginFailureRecords: 3,
    loginClientKey: req => req.headers['x-test-client']
  });
  for (const client of ['client-a', 'client-b', 'client-c', 'client-d']) {
    const response = await fetch(base + '/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-client': client },
      body: JSON.stringify({ credential: 'wrong' })
    });
    assert.equal(response.status, 401);
  }
  const evicted = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-test-client': 'client-a' },
    body: JSON.stringify({ credential: '123456' })
  });
  assert.equal(evicted.status, 200, 'the oldest client record must be evicted instead of growing the Map indefinitely');
});


test('dashboard backup is authenticated, bounded, and rejects concurrent archive jobs', async t => {
  let spawnCount = 0;
  const { base, root } = await fixture(t, {
    spawnBackup: (_command, args) => {
      spawnCount += 1;
      const child = new (require('node:events').EventEmitter)();
      child.stderr = new (require('node:stream').PassThrough)();
      child.exitCode = null;
      child.kill = () => {
        if (child.exitCode !== null) return false;
        child.exitCode = 1;
        setImmediate(() => child.emit('close', 1, 'SIGTERM'));
        return true;
      };
      setTimeout(async () => {
        await fs.writeFile(args[1], Buffer.from('fake-gzip-archive'));
        child.exitCode = 0;
        child.emit('close', 0, null);
      }, 150);
      return child;
    }
  });
  const denied = await fetch(base + '/api/backup');
  assert.equal(denied.status, 401);
  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const headers = { cookie };
  const first = fetch(base + '/api/backup', { headers });
  await new Promise(resolve => setTimeout(resolve, 30));
  const second = await fetch(base + '/api/backup', { headers });
  assert.equal(second.status, 429);
  const result = await first;
  assert.equal(result.status, 200);
  assert.equal(await result.text(), 'fake-gzip-archive');
  assert.equal(spawnCount, 1);
  assert.ok(await fs.stat(path.join(root, 'logs', 'structured', 'session.jsonl')));
});


test('dashboard backup enforces the raw data size budget before starting tar', async t => {
  let spawnCount = 0;
  const { base, root } = await fixture(t, {
    backupMaxBytes: 1024 * 1024,
    spawnBackup: () => { spawnCount += 1; throw new Error('tar must not start for oversized input'); }
  });
  await fs.writeFile(path.join(root, 'logs', 'structured', 'oversized.bin'), Buffer.alloc(1024 * 1024 + 1));
  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const response = await fetch(base + '/api/backup', { headers: { cookie } });
  assert.equal(response.status, 413);
  assert.equal(spawnCount, 0);
});


test('dashboard backup terminates a stuck archive process on timeout', async t => {
  const signals = [];
  const { base } = await fixture(t, {
    backupTimeoutMs: 1000,
    spawnBackup: () => {
      const child = new (require('node:events').EventEmitter)();
      child.stderr = new (require('node:stream').PassThrough)();
      child.exitCode = null;
      child.kill = signal => {
        signals.push(signal);
        if (signal === 'SIGKILL' && child.exitCode === null) {
          child.exitCode = 1;
          setImmediate(() => child.emit('close', 1, signal));
        }
        return true;
      };
      return child;
    }
  });
  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const response = await fetch(base + '/api/backup', { headers: { cookie } });
  assert.equal(response.status, 504);
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
});



test('dashboard backup excludes symlinks and hard links outside approved data roots', async t => {
  let manifest = null;
  let tarArgs = null;
  const { base, root } = await fixture(t, {
    backupMaxBytes: 1024 * 1024,
    spawnBackup: (_command, args) => {
      tarArgs = args;
      const listPath = args[args.indexOf('--files-from') + 1];
      manifest = require('node:fs').readFileSync(listPath);
      const child = new (require('node:events').EventEmitter)();
      child.stderr = new (require('node:stream').PassThrough)();
      child.exitCode = null;
      child.kill = () => {
        if (child.exitCode !== null) return false;
        child.exitCode = 1;
        setImmediate(() => child.emit('close', 1, 'SIGTERM'));
        return true;
      };
      setTimeout(async () => {
        await fs.writeFile(args[1], Buffer.from('fake-gzip-archive'));
        child.exitCode = 0;
        child.emit('close', 0, null);
      }, 10);
      return child;
    }
  });
  const external = path.join(root, 'outside-approved-root.bin');
  const hardLinked = path.join(root, 'logs', 'structured', 'linked-outside.bin');
  const symbolic = path.join(root, 'logs', 'structured', 'linked-symlink.bin');
  await fs.writeFile(external, Buffer.alloc(1024 * 1024 + 128, 0x41));
  await fs.link(external, hardLinked);
  await fs.symlink(external, symbolic);
  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const response = await fetch(base + '/api/backup', { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.deepEqual(tarArgs.slice(2, 5), ['--null', '--no-recursion', '--files-from']);
  const names = manifest.toString('utf8').split('\0').filter(Boolean);
  assert.ok(names.includes('logs/structured/session.jsonl'));
  assert.ok(!names.includes('logs/structured/linked-outside.bin'));
  assert.ok(!names.includes('logs/structured/linked-symlink.bin'));
  assert.ok(!names.includes('outside-approved-root.bin'));
});


test('console API returns the latest 700 chat messages and events for independent copying', async t => {
  const lines = Array.from({ length: 740 }, (_, index) => '[12:00:00] line-' + index);
  const { base } = await fixture(t, { getConsole: () => ({ chat: lines, logs: lines }) });
  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const response = await fetch(base + '/api/console', { headers: { cookie } });
  assert.equal(response.status, 200);
  const result = await response.json();
  for (const channel of ['chat', 'logs']) {
    assert.equal(result[channel].length, 700);
    assert.equal(result[channel][0], '[12:00:00] line-40');
    assert.equal(result[channel].at(-1), '[12:00:00] line-739');
  }
});


test('Packet Worker Pool API is authenticated and dispatches start and emergency stop', async t => {
  const calls = [];
  let status = { enabled: true, state: 'idle', running: false, workers: [], sentPackets: 0, sentBytes: 0 };
  const { base } = await fixture(t, {
    onPacketPoolAction: async (action, payload) => {
      calls.push({ action, payload });
      status = action === 'start'
        ? { enabled: true, state: 'running', running: true, workerCount: 2, activeWorkers: 2, workers: [] }
        : { enabled: true, state: 'stopped', running: false, workerCount: 2, activeWorkers: 0, workers: [] };
      return { stopped: action === 'stop', accepted: action === 'start' };
    },
    getPacketPoolStatus: async () => status
  });

  const denied = await fetch(base + '/api/packet/pool/status');
  assert.equal(denied.status, 401);

  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];

  const initial = await fetch(base + '/api/packet/pool/status', { headers: { cookie } });
  assert.equal(initial.status, 200);
  assert.equal((await initial.json()).status.state, 'idle');

  const startPayload = {
    workerIds: ['bot-000000000001', 'bot-000000000002'],
    stage: 'play',
    name: 'custom_payload',
    payload: { channel: 'test:pool' },
    bytesPerSecond: 1024,
    packetsPerSecond: 10,
    durationMs: 5000,
    maxTotalPackets: 50,
    maxTotalBytes: 4096
  };
  const started = await fetch(base + '/api/packet/pool/start', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(startPayload)
  });
  assert.equal(started.status, 200);
  assert.equal((await started.json()).status.state, 'running');
  assert.deepEqual(calls[0], { action: 'start', payload: startPayload });

  const stopped = await fetch(base + '/api/packet/pool/stop', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: '{}'
  });
  assert.equal(stopped.status, 200);
  assert.equal((await stopped.json()).status.state, 'stopped');
  assert.deepEqual(calls.map(call => call.action), ['start', 'stop']);
});


test('secondary Visitor account can read dashboard data but cannot perform actions or create a backup', async t => {
  const accessConfig = require('../src/web/dashboard-access').parseDashboardAccessConfig({
    FILBOT_WEB_DASHBOARD_SECONDARY_PASSWORD: 'secondary-viewer-account-password',
    FILBOT_WEB_DASHBOARD_SECONDARY_VISITOR: 'true'
  });
  const { base, commands } = await fixture(t, { accessConfig });
  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: 'secondary-viewer-account-password' })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const session = await (await fetch(base + '/api/session', { headers: { cookie } })).json();
  assert.equal(session.account, 'secondary');
  assert.equal(session.visitor, true);

  const status = await fetch(base + '/api/status', { headers: { cookie } });
  assert.equal(status.status, 200);

  const command = await fetch(base + '/api/command', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ command: 'help' })
  });
  assert.equal(command.status, 403);
  assert.equal((await command.json()).code, 'VISITOR_READ_ONLY');
  assert.deepEqual(commands, []);

  const backup = await fetch(base + '/api/backup', { headers: { cookie } });
  assert.equal(backup.status, 403);
  assert.equal((await backup.json()).code, 'VISITOR_READ_ONLY');

  const page = await fetch(base + '/');
  const html = await page.text();
  assert.match(html, /visitor-mode/);
  assert.match(html, /⊘/);

  const logout = await fetch(base + '/api/logout', { method: 'POST', headers: { cookie } });
  assert.equal(logout.status, 200);
  assert.equal((await fetch(base + '/api/session', { headers: { cookie } })).status, 401);
});

test('secondary account section restrictions are enforced for reads and return configured messages', async t => {
  const accessConfig = require('../src/web/dashboard-access').parseDashboardAccessConfig({
    FILBOT_WEB_DASHBOARD_SECONDARY_PASSWORD: 'secondary-operator-account-password',
    FILBOT_WEB_DASHBOARD_SECONDARY_DISABLED_SECTIONS: 'bot-sessions,packets,tools',
    FILBOT_WEB_DASHBOARD_SECONDARY_SECTION_MESSAGE: 'This section is not enabled for this account.',
    FILBOT_WEB_DASHBOARD_SECONDARY_SECTION_MESSAGES: '{"packets":"Packet Lab is disabled for this account."}'
  });
  const { base, commands } = await fixture(t, { accessConfig });
  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: 'secondary-operator-account-password' })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];

  const packets = await fetch(base + '/api/packet/status', { headers: { cookie } });
  assert.equal(packets.status, 403);
  const packetError = await packets.json();
  assert.equal(packetError.code, 'SECTION_DISABLED');
  assert.equal(packetError.section, 'packets');
  assert.equal(packetError.error, 'Packet Lab is disabled for this account.');

  const packetPoolStatus = await fetch(base + '/api/packet/pool/status', { headers: { cookie } });
  assert.equal(packetPoolStatus.status, 403);
  assert.equal((await packetPoolStatus.json()).section, 'packets');

  const packetPoolStart = await fetch(base + '/api/packet/pool/start', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: '{}'
  });
  assert.equal(packetPoolStart.status, 403);
  assert.equal((await packetPoolStart.json()).code, 'SECTION_DISABLED');

  const tools = await fetch(base + '/api/tools', { headers: { cookie } });
  assert.equal(tools.status, 403);
  assert.equal((await tools.json()).error, 'This section is not enabled for this account.');

  const hiddenBotStatus = await fetch(base + '/api/status', {
    headers: { cookie, 'x-filbot-active-bot': 'bot-aaaaaaaaaaaa' }
  });
  assert.equal(hiddenBotStatus.status, 403);
  assert.equal((await hiddenBotStatus.json()).section, 'bots');

  const overview = await fetch(base + '/api/status', { headers: { cookie } });
  assert.equal(overview.status, 200);

  const command = await fetch(base + '/api/command', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ command: 'help' })
  });
  assert.equal(command.status, 202);
  assert.deepEqual(commands, ['help']);
});

test('secondary dashboard password must not duplicate the primary credential', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-web-auth-duplicate-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  assert.throws(() => createWebDashboard({
    root, host: '127.0.0.1', port: 0,
    password: 'shared-dashboard-account-password',
    accessConfig: require('../src/web/dashboard-access').parseDashboardAccessConfig({
      FILBOT_WEB_DASHBOARD_SECONDARY_PASSWORD: 'shared-dashboard-account-password'
    }),
    ownerAuth: { snapshot: () => ({ code: '123456' }) }
  }), /different from the primary credential/);
});



test('structured logs and safe file browsing follow the selected Bot workspace', async t => {
  const childId = 'bot-0123456789ab';
  const { base, root } = await fixture(t, {
    getLogDirectory: (botId, fixtureRoot) => path.join(fixtureRoot, 'data', 'fleet', 'bot-data', 'logs', 'structured')
  });
  const botLogDirectory = path.join(root, 'data', 'fleet', 'bot-data', 'logs', 'structured');
  await fs.mkdir(botLogDirectory, { recursive: true });
  await fs.writeFile(path.join(botLogDirectory, 'bot-session.jsonl'), '{"event":"bot-only"}\\n');
  await fs.mkdir(path.join(root, 'data', 'fleet', 'bot-data'), { recursive: true });
  await fs.writeFile(path.join(root, 'data', 'fleet', 'bot-data', 'tool-controls.json'), '{"schemaVersion":1}');
  await fs.writeFile(path.join(root, 'data', 'fleet', 'bot-data', 'auth-data.json'), '{"password":"must-not-appear"}');

  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const headers = { cookie, 'x-filbot-active-bot': childId };

  const logFiles = await fetch(base + '/api/log-files', { headers });
  assert.equal(logFiles.status, 200);
  assert.deepEqual((await logFiles.json()).files.map(file => file.path), ['bot-session.jsonl']);

  const selectedLog = await fetch(base + '/api/log-file?file=bot-session.jsonl', { headers });
  assert.equal(selectedLog.status, 200);
  assert.match((await selectedLog.json()).lines.join('\\n'), /bot-only/);

  const files = await fetch(base + '/api/files', { headers });
  assert.equal(files.status, 200);
  const names = (await files.json()).files.map(file => file.path);
  assert.ok(names.includes('data/fleet/bot-data/tool-controls.json'));
  assert.ok(!names.includes('data/fleet/bot-data/auth-data.json'));

  const deniedSecret = await fetch(base + '/api/download?file=' + encodeURIComponent('data/fleet/bot-data/auth-data.json'), { headers });
  assert.equal(deniedSecret.status, 404);
});


test('dashboard backup categories are selectable and never include Bot auth credentials', async t => {
  let manifest = null;
  let spawnCount = 0;
  const { base, root } = await fixture(t, {
    spawnBackup: (_command, args) => {
      spawnCount += 1;
      const listPath = args[args.indexOf('--files-from') + 1];
      manifest = require('node:fs').readFileSync(listPath);
      const child = new (require('node:events').EventEmitter)();
      child.stderr = new (require('node:stream').PassThrough)();
      child.exitCode = null;
      child.kill = () => false;
      setImmediate(async () => {
        await fs.writeFile(args[1], Buffer.from('fake-gzip-archive'));
        child.exitCode = 0;
        child.emit('close', 0, null);
      });
      return child;
    }
  });
  const botDirectory = path.join(root, 'data', 'fleet', 'bot-data');
  await fs.mkdir(botDirectory, { recursive: true });
  await fs.writeFile(path.join(botDirectory, 'tool-controls.json'), '{"schemaVersion":1}');
  await fs.writeFile(path.join(botDirectory, 'auth-data.json'), '{"password":"private"}');

  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: '123456' })
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const invalid = await fetch(base + '/api/backup?include=not-a-category', { headers: { cookie } });
  assert.equal(invalid.status, 400);
  assert.equal(spawnCount, 0);

  const response = await fetch(base + '/api/backup?include=bots', { headers: { cookie } });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'fake-gzip-archive');
  assert.equal(spawnCount, 1);
  const names = manifest.toString('utf8').split('\0').filter(Boolean);
  assert.ok(names.includes('data/fleet/bot-data/tool-controls.json'));
  assert.ok(!names.includes('data/fleet/bot-data/auth-data.json'));
  assert.ok(!names.includes('logs/structured/session.jsonl'));
});
