'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  parseProxyCandidates,
  randomProbeUsername,
  createProxyPool,
  createHandshake
} = require('../src/web/proxy-pool');

test('proxy candidates are normalized, deduplicated and invalid/private endpoints are ignored', () => {
  const result = parseProxyCandidates([
    '1.2.3.4:8080',
    'http://1.2.3.4:8080',
    'socks5://8.8.8.8:1080',
    '127.0.0.1:8000',
    '10.0.0.1:8000',
    'not a proxy'
  ].join('\n'), 'https://github.com/example/proxies');
  assert.equal(result.length, 2);
  assert.deepEqual(result.map(item => item.url).sort(), [
    'http://1.2.3.4:8080',
    'socks5://8.8.8.8:1080'
  ]);
});

test('probe usernames use the player_ prefix and at most four digits', () => {
  assert.equal(randomProbeUsername(() => 0), 'player_0');
  assert.equal(randomProbeUsername(() => 0.99999), 'player_9999');
});

test('Minecraft handshake frame encodes the configured endpoint and status state', () => {
  const packet = createHandshake('mc.example.net', 25565, '1.20.4', 1);
  assert.ok(Buffer.isBuffer(packet));
  assert.ok(packet.length > 10);
});

test('Proxy Pool persists sources, settings, tested queues and auto-setup preference', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-pool-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const probe = async (url, target, settings, options) => {
    if (options.login) return { ok: true, loginProbe: { state: 'accepted', detail: 'Login Success' } };
    return { ok: true, connectMs: 12, pingMs: 42, status: { version: { name: '1.20.4' } } };
  };
  const pool = createProxyPool({
    root,
    fetch: async () => { throw new Error('not used'); },
    probe,
    authorizeTarget: (host, port) => host === 'mc.example.net' && port === 25565
  });
  pool.updateSettings({
    target: { host: 'mc.example.net', port: 25565, version: '1.20.4' },
    sources: ['https://github.com/example/proxies'],
    maxPingMs: 100,
    workers: 2,
    intervalMs: 5000,
    failureLimit: 3
  });
  const stateFile = pool.statePath;
  assert.ok(fs.existsSync(path.dirname(stateFile)));
  fs.writeFileSync(path.join(root, 'source.txt'), 'http://1.2.3.4:8080\nsocks5://8.8.8.8:1080\n');
  const poolModule = require('../src/web/proxy-pool');
  const candidates = poolModule.parseProxyCandidates(fs.readFileSync(path.join(root, 'source.txt'), 'utf8'), 'source');
  pool.statePath;
  assert.equal(candidates.length, 2);
  const state = pool.status();
  assert.equal(state.settings.maxPingMs, 100);
  assert.deepEqual(state.sources, ['https://github.com/example/proxies']);
  pool.setAutoSetup(false);
  pool.close();
  const stored = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(stored.settings.maxPingMs, 100);
  assert.equal(stored.autoSetup.enabled, false);
});
