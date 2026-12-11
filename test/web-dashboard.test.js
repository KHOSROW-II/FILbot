'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createWebDashboard } = require('../src/web/dashboard');

async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-web-test-'));
  const directory = path.join(root, 'logs', 'structured');
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'session.jsonl'), '{"event":"test"}\n');
  const commands = [];
  const dashboard = createWebDashboard({
    root, host: options.host || '127.0.0.1', port: 0,
    password: options.password,
    ownerAuth: { snapshot: () => ({ code: '123456' }) },
    getStatus: () => ({ connected: true, username: 'testbot' }),
    getConsole: options.getConsole || (() => ({ chat: ['[12:00:00] hello'], logs: ['[12:00:01] [INFO] ready'] })),
    onCommand: async command => { commands.push(command); if (options.onCommand) await options.onCommand(command); }
  });
  const address = await dashboard.start();
  t.after(async () => {
    await dashboard.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  return { dashboard, base: 'http://127.0.0.1:' + address.port, commands };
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
  const files = await fetch(base + '/api/files', { headers: { cookie } });
  assert.equal(files.status, 200);
  assert.equal((await files.json()).files[0].path, 'logs/structured/session.jsonl');
  const download = await fetch(base + '/api/download?file=' + encodeURIComponent('logs/structured/session.jsonl'), { headers: { cookie } });
  assert.equal(download.status, 200);
  assert.match(await download.text(), /"event":"test"/);
  const traversal = await fetch(base + '/api/download?file=' + encodeURIComponent('../.env'), { headers: { cookie } });
  assert.equal(traversal.status, 404);
  const consoleResponse = await fetch(base + '/api/console', { headers: { cookie } });
  assert.equal(consoleResponse.status, 200);
  assert.deepEqual(await consoleResponse.json(), { chat: ['[12:00:00] hello'], logs: ['[12:00:01] [INFO] ready'] });
  const commandResponse = await fetch(base + '/api/command', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ command: 'agent status' })
  });
  assert.equal(commandResponse.status, 202);
  assert.deepEqual(commands, ['agent status']);
  const forbidden = await fetch(base + '/api/command', {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ command: '.exit' })
  });
  assert.equal(forbidden.status, 403);
  assert.deepEqual(commands, ['agent status']);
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

test('public dashboard binding requires a long explicit password', async () => {
  const ownerAuth = { snapshot: () => ({ code: '123456' }) };
  assert.throws(() => createWebDashboard({ ownerAuth, host: '0.0.0.0', port: 0 }), /FILBOT_WEB_DASHBOARD_PASSWORD/);
  assert.throws(() => createWebDashboard({ ownerAuth, host: '0.0.0.0', port: 0, password: 'short' }), /16–1024 bytes/);
  assert.doesNotThrow(() => createWebDashboard({ ownerAuth, host: '0.0.0.0', port: 0, password: 'a-valid-test-password-2026' }));
});


test('dashboard defaults to the compact chat and events console', async t => {
  const { base } = await fixture(t);
  const response = await fetch(base + '/');
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /id="console" class="view console-view"/);
  assert.match(html, /id="consoleChat" class="feed"/);
  assert.match(html, /id="consoleLogs" class="feed"/);
  assert.match(html, /data-event-filter="all"/);
  assert.match(html, /data-event-filter="warn"/);
  assert.match(html, /data-event-filter="error"/);
  assert.match(html, /id="refresh" class="icon"/);
  assert.equal((html.match(/id="refresh"/g) || []).length, 1, "there should be one compact refresh control");
  assert.match(html, /id="consoleForm" class="console-form"/);
  assert.equal(html.includes("<pre"), false);
});
