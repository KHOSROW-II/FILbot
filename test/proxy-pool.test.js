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
  createHandshake,
  createPingPacket,
  createProbeUsernameAllocator,
  MAX_PROXY_COUNT
} = require('../src/web/proxy-pool');

test('bare endpoints inherit SOCKS and HTTP protocol from the source filename', () => {
  const socks = parseProxyCandidates('8.8.8.8:1080\n9.9.9.9:1080', 'https://raw.githubusercontent.com/example/list/main/socks5.txt');
  const http = parseProxyCandidates('1.2.3.4:8080', 'https://raw.githubusercontent.com/example/list/main/http.txt');
  const explicit = parseProxyCandidates('socks5://8.8.4.4:1080\nhttp://1.1.1.1:8080', 'https://raw.githubusercontent.com/example/list/main/all.txt');
  assert.deepEqual(socks.map(item => item.url), ['socks5://8.8.8.8:1080', 'socks5://9.9.9.9:1080']);
  assert.deepEqual(http.map(item => item.url), ['http://1.2.3.4:8080']);
  assert.deepEqual(explicit.map(item => item.url), ['socks5://8.8.4.4:1080', 'http://1.1.1.1:8080']);
});

test('ambiguous mixed feeds do not silently assume HTTP for bare endpoints', () => {
  const mixed = parseProxyCandidates(
    '8.8.8.8:8080\nsocks5://8.8.4.4:1080\nhttp://1.1.1.1:3128',
    'https://raw.githubusercontent.com/example/proxies/main/all.txt'
  );
  assert.deepEqual(mixed.map(item => item.url), [
    'socks5://8.8.4.4:1080',
    'http://1.1.1.1:3128'
  ]);
  const socks = parseProxyCandidates('8.8.8.8:1080', 'https://raw.githubusercontent.com/example/proxies/main/socks5.txt');
  assert.deepEqual(socks.map(item => item.url), ['socks5://8.8.8.8:1080']);
});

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

test('Proxy Pool accepts up to 10,000 unique endpoints', () => {
  assert.equal(MAX_PROXY_COUNT, 10000);
  const candidates = Array.from({ length: 10001 }, (_, index) => {
    const thirdOctet = Math.floor(index / 254);
    const fourthOctet = (index % 254) + 1;
    return `8.8.${thirdOctet}.${fourthOctet}:8080`;
  });
  const parsed = parseProxyCandidates(
    candidates.join('\n'),
    'https://raw.githubusercontent.com/example/list/main/http.txt'
  );
  assert.equal(parsed.length, 10000);
  assert.equal(parsed.at(-1).url, `http://${candidates[9999]}`);
});

test('Minecraft ping packet uses the protocol Ping Request id and an eight-byte payload', () => {
  const payload = Buffer.from('0102030405060708', 'hex');
  const packet = createPingPacket(payload);
  const frameLength = packet[0] & 0x7f;
  assert.equal(frameLength, 9);
  assert.equal(packet[1], 1);
  assert.deepEqual(packet.subarray(2), payload);
  assert.throws(() => createPingPacket(Buffer.alloc(7)), /exactly eight bytes/u);
});

test('probe usernames use the player_ prefix and at most four digits', () => {
  assert.equal(randomProbeUsername(() => 0), 'player_0000');
  assert.equal(randomProbeUsername(() => 0.99999), 'player_9999');
  const allocator = createProbeUsernameAllocator(250, () => 0);
  const allocated = Array.from({ length: 250 }, () => allocator.next());
  assert.equal(new Set(allocated).size, 250);
  assert.ok(allocated.every(name => /^player_\d{4}$/u.test(name)));
  assert.equal(allocator.allocated, 250);
  assert.throws(() => allocator.next(), /exhausted/);
  assert.throws(() => createProbeUsernameAllocator(10001), /10000 unique/);
});

test('Minecraft handshake frame encodes the configured endpoint and status state', () => {
  const packet = createHandshake('mc.example.net', 25565, '1.20.4', 1);
  assert.ok(Buffer.isBuffer(packet));
  assert.ok(packet.length > 10);
});

test('Proxy Pool pulls sources, runs randomized Minecraft login probes, splits queues and persists state', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-pool-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const probeUsernames = [];
  const probe = async (url, target, settings, options) => {
    if (options.login) {
      probeUsernames.push(options.username);
      return { ok: true, loginProbe: { state: 'accepted', detail: 'Login Success' } };
    }
    return { ok: true, connectMs: 12, pingMs: 42, status: { version: { name: '1.20.4' } } };
  };
  const proxyText = '1.2.3.4:8080\n8.8.8.8:8080\n9.9.9.9:8080\n4.2.2.2:8080\n';
  const pool = createProxyPool({
    root,
    fetch: async url => ({ ok: true, status: 200, text: async () => proxyText }),
    probe,
    authorizeTarget: (host, port) => host === 'mc.example.net' && port === 25565
  });
  pool.updateSettings({
    target: { host: 'mc.example.net', port: 25565, version: '1.20.4' },
    sources: ['https://raw.githubusercontent.com/example/proxies/main/http.txt'],
    maxPingMs: 100, workers: 2, intervalMs: 5000, failureLimit: 3
  });
  const pulled = await pool.pull();
  assert.equal(pulled.found, 4);
  assert.equal(pool.status().sourceFiles.length, 1);
  const cachedSource = path.join(root, 'data', 'proxy-pool', pool.status().sourceFiles[0].path);
  assert.equal(fs.readFileSync(cachedSource, 'utf8'), proxyText);
  const tested = await pool.test();
  assert.equal(tested.tested, 4);
  assert.equal(tested.accepted, 4);
  assert.equal(tested.active, 2);
  assert.equal(tested.reserve, 2);
  const snapshot = pool.status();
  assert.equal(new Set([...snapshot.activeQueue, ...snapshot.reserveQueue].map(item => item.id)).size, 4);
  assert.equal(probeUsernames.length, 4);
  assert.ok(probeUsernames.every(name => /^player_\d{1,4}$/u.test(name)));
  assert.equal(new Set(probeUsernames).size, 4, 'every proxy in a full test run must get a unique username');
  assert.equal(tested.uniqueUsernames, 4);
  assert.equal(pool.status().testProgress.stage, 'complete');
  assert.equal(pool.status().testProgress.completed, 4);
  assert.equal(pool.status().testProgress.batchSize, 1000);
  const stateFile = pool.statePath;
  assert.ok(fs.existsSync(path.dirname(stateFile)));
  await pool.setAutoSetup(false);
  pool.close();
  const stored = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(stored.settings.maxPingMs, 100);
  assert.deepEqual(stored.sources, ['https://raw.githubusercontent.com/example/proxies/main/http.txt']);
  assert.equal(stored.sourceFiles.length, 1);
  assert.equal(stored.proxies.length, 4);
  assert.equal(stored.activeQueue.length, 2);
  assert.equal(stored.reserveQueue.length, 2);
  assert.equal(stored.autoSetup.enabled, false);
  assert.equal(stored.buttons.pull, 'complete');
  assert.equal(stored.buttons.test, 'complete');
});

test('Proxy Pool splits concatenated source URLs on save and removes duplicate entries', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-sources-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = 'https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt';
  const second = 'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks5.txt';
  const third = 'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt';
  const pool = createProxyPool({
    root,
    fetch: async () => ({ ok: true, status: 200, text: async () => '' })
  });
  pool.updateSettings({
    target: { host: 'mc.example.net', port: 25565, version: '1.20.4' },
    sources: [first + second, third, second]
  });
  assert.deepEqual(pool.status().sources, [first, second, third]);
  const saved = JSON.parse(fs.readFileSync(pool.statePath, 'utf8'));
  assert.deepEqual(saved.sources, [first, second, third]);
  pool.close();
});

test('Proxy Pool quality testing samples status repeatedly and ranks stable low-jitter proxies higher', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-quality-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pools = {
    'http://8.8.8.8:8080': [80, null, 78],
    'http://9.9.9.9:8080': [70, 650, 90]
  };
  const seen = new Map();
  const pool = createProxyPool({
    root,
    fetch: async () => ({ ok: true, status: 200, text: async () => '8.8.8.8:8080\\n9.9.9.9:8080' }),
    probe: async (url, target, settings, options) => {
      if (options.login) return { ok: true, loginProbe: { state: 'accepted', detail: 'Login Success' } };
      const index = seen.get(url) || 0;
      seen.set(url, index + 1);
      const value = pools[url][index % pools[url].length];
      if (value === null) return { ok: false, error: 'one transient sample timeout' };
      return { ok: true, connectMs: 15 + index, pingMs: value };
    },
    authorizeTarget: () => true
  });
  t.after(() => pool.close());
  pool.updateSettings({
    target: { host: 'mc.example.net', port: 25565, version: '1.20.4' },
    sources: ['https://raw.githubusercontent.com/example/proxies/main/http.txt'],
    maxPingMs: 1000, workers: 2, intervalMs: 60000, failureLimit: 3, qualitySamples: 3
  });
  await pool.pull();
  const result = await pool.test();
  assert.equal(result.accepted, 2);
  assert.equal(seen.get('http://8.8.8.8:8080'), 3);
  assert.equal(seen.get('http://9.9.9.9:8080'), 3);
  const inventory = pool.listProxies({ page: 1, limit: 10 }).items;
  const stable = inventory.find(proxy => proxy.endpoint === '8.8.8.8:8080');
  const unstable = inventory.find(proxy => proxy.endpoint === '9.9.9.9:8080');
  assert.equal(stable.successfulSamples, 2, 'two of three status samples should tolerate one transient timeout');
  assert.equal(stable.qualitySamples, 3);
  assert.ok(Math.abs(stable.lossRate - (100 / 3)) < 1e-9);
  assert.ok(stable.jitterMs < unstable.jitterMs);
  assert.ok(stable.qualityScore > unstable.qualityScore);
  assert.equal(pool.status().activeQueue[0].endpoint, '8.8.8.8:8080');
});

test('dashboard status is compact and proxy inventory is paginated', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-pages-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const proxies = Array.from({ length: 125 }, (_, index) =>
    '8.0.' + (index + 1) + '.1:8080'
  ).join('\n');
  const pool = createProxyPool({
    root,
    fetch: async () => ({ ok: true, status: 200, text: async () => proxies })
  });
  pool.updateSettings({
    target: { host: 'mc.example.net', port: 25565, version: '1.20.4' },
    sources: ['https://raw.githubusercontent.com/example/proxies/main/http.txt']
  });
  await pool.pull();
  const compact = pool.dashboardStatus();
  assert.equal(compact.proxies.length, 0, 'dashboard summary must not ship the full inventory');
  assert.equal(compact.counts.total, 125);
  const first = pool.listProxies({ page: 1, limit: 50 });
  const second = pool.listProxies({ page: 2, limit: 50 });
  const last = pool.listProxies({ page: 3, limit: 50 });
  assert.equal(first.items.length, 50);
  assert.equal(second.items.length, 50);
  assert.equal(last.items.length, 25);
  assert.equal(first.pagination.hasNext, true);
  assert.equal(last.pagination.hasNext, false);
  assert.equal(new Set([...first.items, ...second.items, ...last.items].map(item => item.id)).size, 125);
  assert.throws(() => pool.listProxies({ page: 1, limit: 101 }), /between 1 and 100/);
  pool.close();
});

test('proxy status ping supports realistic public-proxy latency and migrates the old 150 ms default', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-ping-limit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pool = createProxyPool({
    root,
    fetch: async () => ({ ok: true, status: 200, text: async () => '' })
  });
  assert.equal(pool.status().settings.maxPingMs, 1000);
  pool.updateSettings({
    target: { host: 'mc.example.net', port: 25565, version: '1.20.4' },
    maxPingMs: 5000
  });
  assert.equal(pool.status().settings.maxPingMs, 5000);
  assert.throws(() => pool.updateSettings({ maxPingMs: 5001 }), /between 1 and 5000 ms/);
  assert.throws(() => pool.updateSettings({ maxPingMs: 10000 }), /between 1 and 5000 ms/);
  pool.close();

  const legacyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-ping-legacy-'));
  t.after(() => fs.rmSync(legacyRoot, { recursive: true, force: true }));
  const legacyDirectory = path.join(legacyRoot, 'data', 'proxy-pool');
  fs.mkdirSync(legacyDirectory, { recursive: true });
  fs.writeFileSync(path.join(legacyDirectory, 'state.json'), JSON.stringify({
    schemaVersion: 2,
    settings: { maxPingMs: 150 },
    proxies: [],
    sources: []
  }));
  const legacyPool = createProxyPool({
    root: legacyRoot,
    fetch: async () => ({ ok: true, status: 200, text: async () => '' })
  });
  assert.equal(legacyPool.status().settings.maxPingMs, 1000);
  legacyPool.close();

  const boundedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-ping-bounded-'));
  t.after(() => fs.rmSync(boundedRoot, { recursive: true, force: true }));
  const boundedDirectory = path.join(boundedRoot, 'data', 'proxy-pool');
  fs.mkdirSync(boundedDirectory, { recursive: true });
  fs.writeFileSync(path.join(boundedDirectory, 'state.json'), JSON.stringify({
    schemaVersion: 2,
    settings: { maxPingMs: 9000 },
    proxies: [],
    sources: []
  }));
  const boundedPool = createProxyPool({
    root: boundedRoot,
    fetch: async () => ({ ok: true, status: 200, text: async () => '' })
  });
  assert.equal(boundedPool.status().settings.maxPingMs, 5000);
  boundedPool.close();
});

test('Proxy Pool rejects a test target outside the configured server allowlist', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-pool-target-'));
  try {
    const pool = createProxyPool({ root, fetch: async () => ({ ok: true, text: async () => '' }), authorizeTarget: () => false });
    assert.throws(() => pool.updateSettings({
      target: { host: 'untrusted.example', port: 25565, version: '1.20.4' },
      sources: []
    }), /authorized-server list/);
    pool.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});


test('queued proxies are removed after three consecutive health-check failures', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-three-failures-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let failHealthChecks = false;
  const pool = createProxyPool({
    root,
    fetch: async () => ({
      ok: true, status: 200,
      text: async () => '8.8.8.8:8080\n9.9.9.9:8080\n'
    }),
    probe: async (url, target, settings, options) => {
      if (options.health && failHealthChecks) return { ok: false, error: 'simulated health failure' };
      if (options.login) return { ok: true, loginProbe: { state: 'accepted', detail: 'Login Success' } };
      return { ok: true, connectMs: 20, pingMs: 80 };
    },
    authorizeTarget: () => true
  });
  t.after(() => pool.close());
  pool.updateSettings({
    target: { host: 'mc.example.net', port: 25565, version: '1.20.4' },
    sources: ['https://raw.githubusercontent.com/example/proxies/main/http.txt'],
    maxPingMs: 1000, workers: 2, intervalMs: 60000, failureLimit: 3, timeoutMs: 3000
  });
  await pool.pull();
  const initial = await pool.test();
  assert.equal(initial.accepted, 2);
  assert.equal(pool.dashboardStatus().counts.received, 2);
  assert.equal(pool.dashboardStatus().counts.active, 1);
  assert.equal(pool.dashboardStatus().counts.reserve, 1);

  failHealthChecks = true;
  await pool.setAutoSetup(true);
  await pool.healthCycle();
  await pool.reserveHealthCycle();
  let progress = pool.progress();
  assert.equal(progress.counts.active, 1);
  assert.equal(progress.counts.reserve, 1);
  assert.equal(progress.counts.removed, 0);

  await pool.healthCycle();
  await pool.reserveHealthCycle();
  progress = pool.progress();
  assert.equal(progress.counts.active, 1);
  assert.equal(progress.counts.reserve, 1);
  assert.equal(progress.counts.removed, 0);

  await pool.healthCycle();
  await pool.reserveHealthCycle();
  progress = pool.progress();
  assert.equal(progress.counts.total, 0, 'third consecutive failure removes both dead proxies');
  assert.equal(progress.counts.active, 0);
  assert.equal(progress.counts.reserve, 0);
  assert.equal(progress.counts.received, 2, 'received count remains the last pull total');
  assert.equal(progress.counts.removed, 2);
  await pool.setAutoSetup(false);
});test('Proxy Pool Start assigns two distinct proxy workers to every bot session', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-pairs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const botSessions = Array.from({ length: 7 }, (_, index) => ({
    id: 'bot-' + index,
    primary: false,
    username: 'Bot' + index,
    config: { host: 'mc.example.net', port: 25565, username: 'Bot' + index }
  }));
  let assignments = [];
  const endpoints = Array.from({ length: 28 }, (_, index) => '1.2.3.' + (index + 4) + ':8080');
  const pool = createProxyPool({
    root,
    getBotSessions: () => botSessions,
    onAssignments: async groups => { assignments = groups; },
    fetch: async () => ({ ok: true, status: 200, text: async () => endpoints.join('\n') + '\n' }),
    probe: async (url, target, settings, options) => options.login
      ? { ok: true, loginProbe: { state: 'accepted' } }
      : { ok: true, connectMs: 20, pingMs: 40 },
    authorizeTarget: () => true
  });
  pool.updateSettings({
    target: { host: 'mc.example.net', port: 25565, version: '1.20.4' },
    sources: ['https://raw.githubusercontent.com/example/proxies/main/http.txt'],
    maxPingMs: 100, workers: 4, intervalMs: 5000, failureLimit: 3
  });
  await pool.pull();
  await pool.test();
  const result = await pool.start();
  assert.equal(result.groups.length, 7);
  assert.deepEqual(result.groups.map(group => group.usernames.length), Array(7).fill(1));
  assert.equal(assignments.length, 7);
  assert.ok(assignments.every(group => group.proxyIds.length === 2 && group.proxyUrls.length === 2));
  const assignedProxyIds = assignments.flatMap(group => group.proxyIds);
  assert.equal(assignedProxyIds.length, 14);
  assert.equal(new Set(assignedProxyIds).size, 14,
    'each worker gets a unique proxy, with no proxy shared between bot workers');
  assert.equal(assignments.reduce((sum, group) => sum + group.members.length, 0), 7);
  const members = assignments.flatMap(group => group.members);
  assert.equal(members.length, 7);
  assert.ok(members.every(member => member.host === 'mc.example.net' && member.port === 25565));
  await pool.stop();
  assert.deepEqual(assignments, [], 'stop releases both worker proxy assignments');
  pool.close();
});
test('Proxy Pool resets pre-pair group assignments during schema migration', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-migration-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, 'data', 'proxy-pool');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'state.json'), JSON.stringify({
    schemaVersion: 4,
    running: true,
    groups: [{ id: 'group-1', proxyId: 'legacy-proxy', usernames: ['LegacyBot'], members: [] }]
  }));
  const pool = createProxyPool({
    root,
    fetch: async () => ({ ok: true, status: 200, text: async () => '' }),
    authorizeTarget: () => true
  });
  const status = pool.dashboardStatus();
  assert.equal(status.running, false);
  assert.deepEqual(status.groups, []);
  assert.match(status.lastError, /two proxies per bot/u);
  pool.close();
});

test('Proxy Pool Start refuses sessions that do not match the configured test destination', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-target-mismatch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const botSessions = [{
    id: 'bot-1', primary: false, username: 'TargetBot',
    config: { host: 'different.example.net', port: 25565, username: 'TargetBot' }
  }];
  const pool = createProxyPool({
    root, getBotSessions: () => botSessions,
    fetch: async () => ({ ok: true, status: 200, text: async () => '1.2.3.4:8080\\n' }),
    probe: async (url, target, settings, options) => options.login
      ? { ok: true, loginProbe: { state: 'accepted' } }
      : { ok: true, connectMs: 20, pingMs: 40 },
    authorizeTarget: () => true
  });
  pool.updateSettings({
    target: { host: 'mc.example.net', port: 25565, version: '1.20.4' },
    sources: ['https://raw.githubusercontent.com/example/proxies/main/http.txt'],
    maxPingMs: 100, workers: 1, intervalMs: 5000, failureLimit: 3
  });
  await pool.pull();
  await pool.test();
  await assert.rejects(pool.start(), /must target mc\\.example\\.net:25565/);
  assert.equal(pool.status().running, false);
  pool.close();
});


test('Proxy Pool accepts 1,000 workers and rejects values above the cap', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-worker-cap-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pool = createProxyPool({
    root,
    fetch: async () => ({ ok: true, status: 200, text: async () => '' })
  });
  const base = {
    target: { host: 'mc.example.net', port: 25565, version: '1.20.4' },
    maxPingMs: 1000, intervalMs: 5000, failureLimit: 3, timeoutMs: 7000, qualitySamples: 3
  };
  pool.updateSettings({ ...base, workers: 1000 });
  assert.equal(pool.status().settings.workers, 1000);
  assert.throws(() => pool.updateSettings({ ...base, workers: 1001 }), /between 1 and 1000/u);
  pool.close();
});

test('Proxy Pool migration raises the old 50-worker ceiling but preserves lower custom values', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-worker-migration-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, 'data', 'proxy-pool');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'state.json'), JSON.stringify({
    schemaVersion: 3,
    settings: { workers: 50 },
    proxies: [],
    sources: []
  }));
  const migrated = createProxyPool({
    root,
    fetch: async () => ({ ok: true, status: 200, text: async () => '' })
  });
  assert.equal(migrated.status().settings.workers, 1000);
  migrated.close();

  const customRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-worker-custom-'));
  t.after(() => fs.rmSync(customRoot, { recursive: true, force: true }));
  const customDirectory = path.join(customRoot, 'data', 'proxy-pool');
  fs.mkdirSync(customDirectory, { recursive: true });
  fs.writeFileSync(path.join(customDirectory, 'state.json'), JSON.stringify({
    schemaVersion: 3,
    settings: { workers: 20 },
    proxies: [],
    sources: []
  }));
  const custom = createProxyPool({
    root: customRoot,
    fetch: async () => ({ ok: true, status: 200, text: async () => '' })
  });
  assert.equal(custom.status().settings.workers, 20);
  custom.close();
});

test('Proxy Pool tests 1,001 endpoints in batches of 1,000 with unique player usernames', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-batches-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const proxies = Array.from({ length: 1001 }, (_, index) =>
    '8.' + Math.floor(index / 256) + '.' + (index % 256) + '.1:8080'
  );
  const usernames = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const pool = createProxyPool({
    root,
    fetch: async () => ({ ok: true, status: 200, text: async () => proxies.join('\n') }),
    probe: async (url, target, settings, options) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      if (options.login) usernames.push(options.username);
      await new Promise(resolve => setTimeout(resolve, 15));
      inFlight -= 1;
      return options.login
        ? { ok: true, loginProbe: { state: 'accepted', detail: 'Login Success' } }
        : { ok: true, connectMs: 8, pingMs: 25 };
    },
    authorizeTarget: () => true
  });
  pool.updateSettings({
    target: { host: 'mc.example.net', port: 25565, version: '1.20.4' },
    sources: ['https://raw.githubusercontent.com/example/proxies/main/http.txt'],
    maxPingMs: 100, workers: 1000, intervalMs: 5000, failureLimit: 3
  });
  await pool.pull();
  assert.equal(pool.status().proxies.length, 1001);
  const result = await pool.test();
  assert.equal(result.tested, 1001);
  assert.equal(result.batches, 2);
  assert.equal(result.batchSize, 1000);
  assert.equal(result.uniqueUsernames, 1001);
  assert.equal(maxInFlight, 1000, 'the first wave should run 1,000 proxy tests concurrently');
  assert.equal(usernames.length, 1001);
  assert.equal(new Set(usernames).size, 1001, 'username collisions are forbidden across both batches');
  assert.ok(usernames.every(name => /^player_\\d{4}$/u.test(name)));
  const progress = pool.status().testProgress;
  assert.equal(progress.stage, 'complete');
  assert.equal(progress.completed, 1001);
  assert.equal(progress.batch, 2);
  assert.equal(progress.batches, 2);
  pool.close();
});



test('clear invalid removes failed proxies but preserves healthy inventory', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-clear-invalid-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pool = createProxyPool({
    root,
    fetch: async () => ({ ok: true, status: 200, text: async () => '8.8.8.8:8080\n9.9.9.9:8080\n1.1.1.1:8080' }),
    probe: async (url, target, settings, options) => {
      if (options.login) return { ok: true, loginProbe: { state: 'accepted' } };
      return url.includes('9.9.9.9')
        ? { ok: false, error: 'simulated failed proxy' }
        : { ok: true, connectMs: 20, pingMs: 50 };
    },
    authorizeTarget: () => true
  });
  t.after(() => pool.close());
  pool.updateSettings({
    target: { host: 'mc.example.net', port: 25565, version: '1.20.4' },
    sources: ['https://raw.githubusercontent.com/example/proxies/main/http.txt'],
    maxPingMs: 1000, workers: 3, intervalMs: 60000, failureLimit: 3, qualitySamples: 1
  });
  await pool.pull();
  await pool.test();
  const before = pool.status();
  assert.equal(before.counts.invalid, 1);
  const cleared = await pool.clearInvalid();
  assert.equal(cleared.removed, 1);
  const after = pool.status();
  assert.equal(after.counts.total, 2);
  assert.ok(after.proxies.every(proxy => proxy.state === 'healthy'));
});

test('clear all stops active assignments and preserves configured source URLs', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-clear-all-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pool = createProxyPool({
    root,
    fetch: async () => ({ ok: true, status: 200, text: async () => '8.8.8.8:8080' }),
    probe: async (url, target, settings, options) => options.login
      ? { ok: true, loginProbe: { state: 'accepted' } }
      : { ok: true, connectMs: 20, pingMs: 40 },
    authorizeTarget: () => true
  });
  t.after(() => pool.close());
  pool.updateSettings({
    target: { host: 'mc.example.net', port: 25565, version: '1.20.4' },
    sources: ['https://raw.githubusercontent.com/example/proxies/main/http.txt'],
    maxPingMs: 1000, workers: 1, intervalMs: 60000, failureLimit: 3, qualitySamples: 1
  });
  await pool.pull();
  await pool.test();
  const cleared = await pool.clearAll();
  assert.equal(cleared.removed, 1);
  assert.equal(pool.status().counts.total, 0);
  assert.deepEqual(pool.status().sources, ['https://raw.githubusercontent.com/example/proxies/main/http.txt']);
  assert.equal(pool.status().running, false);
});

test('Proxy Pool migrates old saved worker limits to the new 50-proxy batch default', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-proxy-migration-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, 'data', 'proxy-pool');
  fs.mkdirSync(directory, { recursive: true });
  const statePath = path.join(directory, 'state.json');
  fs.writeFileSync(statePath, JSON.stringify({
    schemaVersion: 1,
    settings: {
      target: { host: 'mc.example.net', port: 25565, version: '1.20.4' },
      workers: 8
    },
    proxies: [],
    sources: [],
    buttons: { pull: 'idle', test: 'idle', start: 'idle' }
  }));
  const pool = createProxyPool({
    root,
    fetch: async () => ({ ok: true, status: 200, text: async () => '' })
  });
  assert.equal(pool.status().settings.workers, 50);
  await pool.setAutoSetup(false);
  pool.close();
  const migrated = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  assert.equal(migrated.schemaVersion, 3);
  assert.equal(migrated.settings.workers, 50);
});
