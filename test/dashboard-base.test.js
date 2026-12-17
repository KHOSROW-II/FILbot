'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  normalizeSettings,
  resolveDashboardBinding,
  createDashboardBase
} = require('../src/web/dashboard-base');


test('dashboard binding uses Railway PORT and public interface by default', () => {
  assert.deepEqual(resolveDashboardBinding({}, { PORT: '31234', RAILWAY_ENVIRONMENT: 'production' }), {
    host: '0.0.0.0', port: 31234
  });
  assert.deepEqual(resolveDashboardBinding({}, {}), {
    host: '127.0.0.1', port: 8765
  });
  assert.deepEqual(resolveDashboardBinding({}, {
    PORT: '31234', FILBOT_WEB_DASHBOARD_HOST: '127.0.0.1', FILBOT_WEB_DASHBOARD_PORT: '8080'
  }), {
    host: '127.0.0.1', port: 8080
  });
  assert.throws(() => resolveDashboardBinding({}, { PORT: 'not-a-port' }), /Dashboard port/);
});

test('dashboard-first settings validate exact endpoints and defaults', () => {
  const settings = normalizeSettings({
    allowedServers: ['MC.Example.net:25565', 'mc.example.net:25565'],
    defaults: {
      version: '1.20.4',
      autoAuthAttempts: 2,
      forceAuthMode: 'login',
      agentFlags: '--profile man --social-mode off'
    }
  }, {});
  assert.deepEqual(settings.allowedServers, ['mc.example.net:25565']);
  assert.equal(settings.defaults.autoAuthAttempts, 2);
  assert.equal(settings.defaults.forceAuthMode, 'login');
  assert.match(settings.defaults.agentFlags, /--profile man/);
  assert.throws(() => normalizeSettings({
    allowedServers: ['*.example.net:25565']
  }, {}), /invalid server host/);
  assert.throws(() => normalizeSettings({
    allowedServers: ['mc.example.net:25565'],
    defaults: { autoAuthAttempts: 0, forceAuthMode: 'login' }
  }, {}), /requires auto-auth/);
});

test('Dashboard-First starts without a primary bot, persists settings and creates bots through authenticated APIs', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-dashboard-base-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const password = 'dashboard-base-test-password';
  const env = {
    FILBOT_WEB_DASHBOARD_PASSWORD: password,
    FILBOT_WEB_DASHBOARD_SECONDARY_PASSWORD: 'secondary-dashboard-test-password',
    FILBOT_WEB_DASHBOARD_SECONDARY_VISITOR: 'true'
  };

  class FakeChild extends EventEmitter {
    constructor() {
      super();
      this.stdout = new PassThrough();
      this.stderr = new PassThrough();
      this.exitCode = null;
      this.connected = true;
      this.sent = [];
    }
    send(message, callback) {
      this.sent.push(message);
      if (callback) callback(null);
      setImmediate(() => {
        if (message.action === 'stop') {
          this.emit('message', {
            type: 'fleet:response', requestId: message.requestId,
            ok: true, result: { stopping: true }
          });
          this.exitCode = 0;
          this.connected = false;
          this.emit('exit', 0, null);
        } else if (message.requestId) {
          this.emit('message', {
            type: 'fleet:response', requestId: message.requestId,
            ok: true,
            result: message.action === 'packet:catalog'
              ? { state: message.payload.stage, version: '1.20.4', packets: [{ name: 'custom_payload', fields: [] }] }
              : { accepted: true }
          });
        }
      });
      return true;
    }
    kill() {
      if (this.exitCode !== null) return false;
      this.exitCode = 0;
      this.connected = false;
      this.emit('exit', 0, null);
      return true;
    }
  }

  const children = [];
  const proxyEndpoints = ['1.2.3.4:8080', '8.8.8.8:8080', '9.9.9.9:8080', '4.2.2.2:8080'];
  const dashboard = createDashboardBase({
    root, env, host: '127.0.0.1', port: 0,
    fetch: async () => ({ ok: true, status: 200, text: async () => proxyEndpoints.join('\n') + '\n' }),
    proxyProbe: async (url, target, settings, options) => options.login
      ? { ok: true, loginProbe: { state: 'accepted' } }
      : { ok: true, connectMs: 5, pingMs: 10 },
    fork: () => { const child = new FakeChild(); children.push(child); return child; }
  });
  const address = await dashboard.start();
  t.after(() => dashboard.close());
  const base = 'http://127.0.0.1:' + address.port;

  const locked = await fetch(base + '/api/dashboard-settings');
  assert.equal(locked.status, 401);

  const login = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: password })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const session = await (await fetch(base + '/api/session', { headers: { cookie } })).json();
  assert.equal(session.dashboardBase, true);
  assert.equal(session.account, 'primary');

  const visitorLogin = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: env.FILBOT_WEB_DASHBOARD_SECONDARY_PASSWORD })
  });
  assert.equal(visitorLogin.status, 200);
  const visitorCookie = visitorLogin.headers.get('set-cookie').split(';')[0];
  const visitorSession = await (await fetch(base + '/api/session', { headers: { cookie: visitorCookie } })).json();
  assert.equal(visitorSession.account, 'secondary');
  assert.equal(visitorSession.visitor, true);
  const visitorSettingsWrite = await fetch(base + '/api/dashboard-settings', {
    method: 'POST', headers: { cookie: visitorCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ allowedServers: ['blocked.example.net:25565'] })
  });
  assert.equal(visitorSettingsWrite.status, 403);
  assert.equal((await visitorSettingsWrite.json()).code, 'VISITOR_READ_ONLY');
  assert.deepEqual((await (await fetch(base + '/api/bots', { headers: { cookie: visitorCookie } })).json()).bots, []);
  const visitorBotCreate = await fetch(base + '/api/bots', {
    method: 'POST', headers: { cookie: visitorCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ host: 'mc.example.net', port: 25565, username: 'VisitorCannotCreate' })
  });
  assert.equal(visitorBotCreate.status, 403);

  const settingsSave = await fetch(base + '/api/dashboard-settings', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      allowedServers: ['mc.example.net:25565'],
      defaults: {
        version: '1.20.4', autoAuthAttempts: 0,
        forceAuthMode: '', agentFlags: '--profile man --social-mode off'
      }
    })
  });
  assert.equal(settingsSave.status, 200);
  const saved = await settingsSave.json();
  assert.deepEqual(saved.settings.allowedServers, ['mc.example.net:25565']);
  assert.equal(env.FILBOT_ALLOWED_SERVERS, 'mc.example.net:25565');

  const add = await fetch(base + '/api/bots', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      host: 'mc.example.net', port: 25565, username: 'DashboardBot',
      version: '1.20.4', agentFlags: '--profile man --social-mode off',
      proxyUrl: 'http://1.2.3.4:8080', proxyUrls: ['http://1.2.3.4:8080', 'http://8.8.8.8:8080']
    })
  });
  assert.equal(add.status, 201);
  let bot = (await add.json()).bot;
  assert.equal(bot.username, 'DashboardBot');
  assert.equal(bot.state, 'starting', 'inactive Proxy Pool assignments must not block a direct connection');
  assert.deepEqual(bot.config.proxyUrls, [], 'client-supplied proxy URLs are ignored');
  assert.equal(children.length, 1);
  assert.equal(children[0].options.env.FILBOT_PROXY_WORKER_1_URL, undefined);
  dashboard.proxyPool.updateSettings({
    target: { host: 'mc.example.net', port: 25565, version: '1.20.4' },
    sources: ['https://raw.githubusercontent.com/example/proxies/main/http.txt'],
    maxPingMs: 100, workers: 4, intervalMs: 5000, failureLimit: 3,
    timeoutMs: 1000, qualitySamples: 1
  });
  await dashboard.proxyPool.pull();
  await dashboard.proxyPool.test();
  await dashboard.proxyPool.start();
  const assignedBot = dashboard.botFleet.list()[0];
  assert.equal(assignedBot.state, 'starting');
  assert.equal(assignedBot.config.proxyUrls.length, 2);
  assert.equal(children.length, 2, 'starting assignments replaces the initial direct child with a proxied child');
  const assignedChild = children[1];
  assert.equal(assignedChild.options.env.FILBOT_PROXY_URL, undefined);
  assert.ok(assignedChild.options.env.FILBOT_PROXY_WORKER_1_URL);
  assert.ok(assignedChild.options.env.FILBOT_PROXY_WORKER_2_URL);
  bot = assignedBot;
  const botStateDirectory = assignedChild.options.env.FILBOT_BOT_STATE_DIR;
  assert.ok(botStateDirectory.startsWith(path.join(root, 'data', 'fleet') + path.sep));
  assert.equal(assignedChild.options.env.FILBOT_AI_CONTEXT_SETTINGS_FILE, path.join(botStateDirectory, 'ai-context-settings.json'));
  assert.equal(assignedChild.options.env.FILBOT_TOOL_CONTROLS_FILE, path.join(botStateDirectory, 'tool-controls.json'));
  assert.equal(children.length, 2);
  const liveStorageStatus = dashboard.getStorageStatus();
  assert.equal(liveStorageStatus.configuredBots, 1);
  assert.equal(liveStorageStatus.restoredBots, 1);

  const bots = await (await fetch(base + '/api/bots', { headers: { cookie } })).json();
  assert.equal(bots.bots.length, 1);
  assert.equal(bots.bots[0].primary, false);
  assert.equal(bots.bots[0].id, bot.id);

  const catalogResponse = await fetch(base + '/api/packet/catalog?stage=play', {
    headers: { cookie, 'x-filbot-active-bot': bot.id }
  });
  assert.equal(catalogResponse.status, 200);
  const catalog = await catalogResponse.json();
  assert.equal(catalog.state, 'play');
  assert.equal(catalog.packets[0].name, 'custom_payload');

  const revokeInUseServer = await fetch(base + '/api/dashboard-settings', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      allowedServers: [],
      defaults: { version: '1.20.4', autoAuthAttempts: 0, forceAuthMode: '', agentFlags: '' }
    })
  });
  assert.equal(revokeInUseServer.status, 400);
  assert.match((await revokeInUseServer.json()).error, /Stop these bot sessions/);
  assert.equal(env.FILBOT_ALLOWED_SERVERS, 'mc.example.net:25565',
    'the existing allowlist must not be changed while a managed bot still uses it');

  const edit = await fetch(base + '/api/bots/' + encodeURIComponent(bot.id), {
    method: 'PATCH',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({
      host: 'mc.example.net', port: 25565, username: 'RenamedBot',
      version: '1.20.4', agentFlags: '--profile cool-boy --social-mode off'
    })
  });
  assert.equal(edit.status, 200);
  const updated = (await edit.json()).bot;
  assert.equal(updated.username, 'RenamedBot');
  assert.equal(updated.state, 'waiting', 'changing server identity releases the old Proxy Pool assignment');
  assert.deepEqual(updated.config.proxyUrls, []);
  assert.notEqual(updated.id, bot.id, 'a process restart creates a new dashboard session ID');
  assert.equal(children.length, 2, 'a changed identity waits for a new Proxy Pool assignment while assignments are active');
  await dashboard.proxyPool.stop();
  const directRenamedBot = dashboard.botFleet.list()[0];
  assert.equal(directRenamedBot.state, 'starting', 'turning assignments off must release a waiting bot into a direct connection');
  assert.deepEqual(directRenamedBot.config.proxyUrls, []);
  assert.equal(children.length, 3);
  await dashboard.proxyPool.start();
  const assignedRenamedBot = dashboard.botFleet.list()[0];
  assert.equal(assignedRenamedBot.username, 'RenamedBot');
  assert.equal(assignedRenamedBot.config.proxyUrls.length, 2);
  assert.equal(children.length, 4, 'Proxy Pool assigns a fresh pair after the bot identity changes');

  const afterEdit = await (await fetch(base + '/api/bots', { headers: { cookie } })).json();
  assert.equal(afterEdit.bots.length, 1);
  assert.equal(afterEdit.bots[0].username, 'RenamedBot');

  const settingsFile = path.join(root, 'data', 'dashboard-base', 'settings.json');
  const stat = await fs.stat(settingsFile);
  if (process.platform !== 'win32') assert.equal(stat.mode & 0o777, 0o600);
  const botDefinitionsFile = path.join(root, 'data', 'dashboard-base', 'bots.json');
  const botDefinitions = JSON.parse(await fs.readFile(botDefinitionsFile, 'utf8'));
  assert.equal(botDefinitions.bots.length, 1);
  assert.equal(botDefinitions.bots[0].username, 'RenamedBot');
  assert.equal(Object.hasOwn(botDefinitions.bots[0], 'proxyUrl'), false,
    'Bot definitions do not persist proxy endpoints; Proxy Pool is the only assignment source');
  assert.equal(Object.hasOwn(botDefinitions.bots[0], 'proxyUrls'), false);

  await dashboard.close();

  const restoredChildren = [];
  const restoredDashboard = createDashboardBase({
    root, env, host: '127.0.0.1', port: 0,
    fork: () => { const child = new FakeChild(); restoredChildren.push(child); return child; }
  });
  const restoredAddress = await restoredDashboard.start();
  t.after(() => restoredDashboard.close());
  assert.ok(restoredAddress.port > 0);
  assert.equal(restoredChildren.length, 1, 'saved Proxy Pool worker assignments are relaunched after dashboard restart');
  const restoredBot = restoredDashboard.botFleet.list()[0];
  assert.equal(restoredBot.username, 'RenamedBot');
  assert.equal(restoredBot.config.proxyUrls.length, 2);
  assert.equal(restoredChildren[0].options.env.FILBOT_PROXY_URL, undefined);
  assert.equal(restoredChildren[0].options.env.FILBOT_PROXY_WORKER_1_URL, restoredBot.config.proxyUrls[0]);
  assert.equal(restoredChildren[0].options.env.FILBOT_PROXY_WORKER_2_URL, restoredBot.config.proxyUrls[1]);
  assert.equal(restoredBot.connected, false, 'restored bot is a fresh runtime connection');
  const storageStatus = restoredDashboard.getStorageStatus();
  assert.equal(storageStatus.configuredBots, 1);
  assert.equal(storageStatus.restoredBots, 1);
  assert.equal(storageStatus.botDefinitions.exists, true);
  assert.equal(storageStatus.writable, true);
  await restoredDashboard.close();
});


test('dashboard-base preserves and server-renders saved bots whose temporary host is no longer authorized', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-dashboard-stale-host-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const password = 'stale-host-dashboard-test-password';
  const dataDirectory = path.join(root, 'data', 'dashboard-base');
  await fs.mkdir(dataDirectory, { recursive: true });
  await fs.writeFile(path.join(dataDirectory, 'settings.json'), JSON.stringify({
    schemaVersion: 1,
    allowedServers: ['current.example.net:25565'],
    defaults: { version: '1.20.4', autoAuthAttempts: 0, forceAuthMode: '', agentFlags: '' }
  }));
  const savedDefinition = {
    host: 'temporary-old.example.net',
    port: 25565,
    username: 'RememberedBot',
    version: '1.20.4',
    autoAuthAttempts: 0,
    forceAuthMode: '',
    agentFlags: [],
    proxyUrl: ''
  };
  const botFile = path.join(dataDirectory, 'bots.json');
  await fs.writeFile(botFile, JSON.stringify({ schemaVersion: 1, bots: [savedDefinition] }));
  const env = {
    FILBOT_WEB_DASHBOARD_PASSWORD: password,
    FILBOT_ALLOWED_SERVERS: 'current.example.net:25565'
  };
  let forkCount = 0;
  const createDashboard = () => createDashboardBase({
    root,
    env: { ...env },
    host: '127.0.0.1',
    port: 0,
    fork: () => { forkCount += 1; throw new Error('an unapproved saved host must never fork'); }
  });

  const dashboard = createDashboard();
  assert.equal(forkCount, 0);
  assert.equal(dashboard.botFleet.list().length, 1);
  const offline = dashboard.botFleet.list()[0];
  assert.equal(offline.username, 'RememberedBot');
  assert.equal(offline.connected, false);
  assert.equal(offline.state, 'failed');
  assert.equal(offline.status.authorized, false);
  assert.equal(dashboard.getStorageStatus().configuredBots, 1);

  const persisted = JSON.parse(await fs.readFile(botFile, 'utf8'));
  assert.equal(persisted.bots.length, 1);
  assert.equal(persisted.bots[0].username, 'RememberedBot');
  assert.equal(persisted.bots[0].host, 'temporary-old.example.net');

  const address = await dashboard.start();
  const base = 'http://127.0.0.1:' + address.port;
  const login = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: password })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const serverRenderedPage = await fetch(base + '/', { headers: { cookie } });
  assert.equal(serverRenderedPage.status, 200);
  const html = await serverRenderedPage.text();
  assert.match(html, /RememberedBot/);
  assert.match(html, /data-bot-select="bot-[a-f0-9]{12}"/);
  assert.match(html, /id="dashboard-bootstrap"/);

  const anonymousPage = await fetch(base + '/');
  const anonymousHtml = await anonymousPage.text();
  assert.doesNotMatch(anonymousHtml, /RememberedBot/);
  assert.match(anonymousHtml, /"rendered":false/);
  await dashboard.close();

  const restarted = createDashboard();
  assert.equal(forkCount, 0);
  assert.equal(restarted.botFleet.list().length, 1);
  const afterRestart = JSON.parse(await fs.readFile(botFile, 'utf8'));
  assert.equal(afterRestart.bots.length, 1);
  assert.equal(afterRestart.bots[0].username, 'RememberedBot');
  await restarted.close();
});
