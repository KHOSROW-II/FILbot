'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createWebDashboard } = require('../src/web/dashboard');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-web-test-'));
  const directory = path.join(root, 'logs', 'structured');
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'session.jsonl'), '{"event":"test"}\n');
  const dashboard = createWebDashboard({
    root, host: '127.0.0.1', port: 0,
    ownerAuth: { snapshot: () => ({ code: '123456' }) },
    getStatus: () => ({ connected: true, username: 'testbot' })
  });
  const address = await dashboard.start();
  t.after(async () => {
    await dashboard.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  return { dashboard, base: 'http://127.0.0.1:' + address.port };
}

test('dashboard requires the per-run code and exposes status only after login', async t => {
  const { base } = await fixture(t);
  const locked = await fetch(base + '/api/status');
  assert.equal(locked.status, 401);
  const login = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: '123456' })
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
    body: JSON.stringify({ code: '123456' })
  });
  assert.equal(blocked.status, 429);
});
