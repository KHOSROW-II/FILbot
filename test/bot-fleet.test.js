'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  tokenizeFlags, parseAgentFlags, normalizeBotConfig, createBotFleetManager
} = require('../src/web/bot-fleet');

test('agent flags support quoted values without invoking a shell', () => {
  assert.deepEqual(tokenizeFlags('--profile "cool-boy" --owner-only'), [
    '--profile', 'cool-boy', '--owner-only'
  ]);
  assert.deepEqual(parseAgentFlags('--profile "cool-boy" --owner-only'), [
    '--profile', 'cool-boy', '--owner-only'
  ]);
});

test('agent flag parser rejects unknown flags and malformed quoting', () => {
  assert.throws(() => parseAgentFlags('--profile man; touch /tmp/pwned'), /Unsupported agent flag/);
  assert.throws(() => parseAgentFlags('--profile "man'), /Unclosed quote/);
  assert.throws(() => parseAgentFlags('--auth-password secret'), /Unsupported agent flag/);
});

test('bot configuration requires an exact allowlisted server', () => {
  const env = { FILBOT_ALLOWED_SERVERS: 'mc.example.net:25565' };
  const bot = normalizeBotConfig({
    host: 'mc.example.net',
    port: 25565,
    username: 'Bot_2',
    version: '1.20.4',
    agentFlags: '--profile man --owner-only'
  }, { env, root: process.cwd() });
  assert.equal(bot.host, 'mc.example.net');
  assert.equal(bot.username, 'Bot_2');
  assert.deepEqual(bot.agentFlags, ['--profile', 'man', '--owner-only']);
  assert.throws(() => normalizeBotConfig({
    host: 'other.example.net', port: 25565, username: 'Bot_3', version: '1.20.4'
  }, { env }), /not listed/);
});

test('bot configuration validates username, version and auth options', () => {
  const options = { env: { FILBOT_ALLOWED_SERVERS: 'mc.example.net:25565' }, root: process.cwd() };
  const base = { host: 'mc.example.net', port: 25565, username: 'Bot', version: '1.20.4' };
  assert.throws(() => normalizeBotConfig({ ...base, username: 'too-long-username-123' }, options), /Username/);
  assert.throws(() => normalizeBotConfig({ ...base, version: 'latest' }, options), /version/);
  assert.throws(() => normalizeBotConfig({ ...base, forceAuthMode: 'login' }, options), /requires auto-auth/);
  const paired = normalizeBotConfig({ ...base, proxyUrls: ['http://1.2.3.4:8080', 'socks5://8.8.8.8:1080'] }, options);
  assert.deepEqual(paired.proxyUrls, ['http://1.2.3.4:8080', 'socks5://8.8.8.8:1080']);
  assert.equal(paired.proxyUrl, paired.proxyUrls[0]);
  assert.throws(() => normalizeBotConfig({ ...base, proxyUrls: ['http://1.2.3.4:8080', 'http://1.2.3.4:8080'] }, options), /different proxy endpoints/);
  assert.throws(() => normalizeBotConfig({ ...base, proxyUrls: ['http://1.2.3.4:8080', 'socks5://1.2.3.4:8080'] }, options), /different proxy endpoints/);
  assert.throws(() => normalizeBotConfig({ ...base, proxyUrls: ['http://1.2.3.4:8080', ''] }, options), /both reconnect worker proxies/);
});


test('bot fleet spawns an independent process, forwards status, commands and removes it', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-fleet-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const children = [];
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
          this.emit('message', { type: 'fleet:response', requestId: message.requestId, ok: true, result: { stopping: true } });
          this.exitCode = 0;
          this.connected = false;
          this.emit('exit', 0, null);
        } else if (message.requestId) {
          this.emit('message', { type: 'fleet:response', requestId: message.requestId, ok: true, result: { accepted: true } });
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
  const manager = createBotFleetManager({
    root,
    maxBots: 2,
    requireProxyPool: true,
    primary: { host: 'mc.example.net', port: 25565, username: 'Primary' },
    env: { FILBOT_ALLOWED_SERVERS: 'mc.example.net:25565' },
    fork: (script, args, options) => {
      const child = new FakeChild();
      child.script = script;
      child.args = args;
      child.options = options;
      children.push(child);
      return child;
    }
  });
  const primary = { username: 'Primary', server: 'mc.example.net:25565', connected: true };
  assert.throws(() => manager.addBot({
    host: 'mc.example.net', port: 25565, username: 'Primary', version: '1.20.4'
  }), /primary bot/);
  const created = manager.addBot({
    host: 'mc.example.net', port: 25565, username: 'Secondary',
    version: '1.20.4', agentFlags: '--profile man --owner-only',
    // Even a forged API payload cannot pick proxy URLs; Proxy Pool assigns them below.
    proxyUrls: ['http://1.2.3.4:8080', 'socks5://8.8.8.8:1080']
  });
  assert.equal(created.state, 'waiting');
  assert.equal(children.length, 0, 'Bot Fleet must not start a direct session while waiting for Proxy Pool');
  assert.deepEqual(manager.list(primary)[1].config.proxyUrls, []);
  const bot = await manager.setProxyAssignment(created.id, ['http://1.2.3.4:8080', 'socks5://8.8.8.8:1080']);
  assert.equal(bot.state, 'starting');
  assert.equal(children.length, 1);
  assert.equal(children[0].args[2], 'Secondary');
  assert.equal(children[0].args[7], '--profile');
  assert.equal(children[0].options.env.FILBOT_WEB_DASHBOARD_ENABLED, 'false');
  assert.equal(children[0].options.env.FILBOT_FLEET_CHILD, '1');
  assert.equal(children[0].options.env.FILBOT_PROXY_URL, undefined);
  assert.equal(children[0].options.env.FILBOT_PROXY_WORKER_1_URL, 'http://1.2.3.4:8080');
  assert.equal(children[0].options.env.FILBOT_PROXY_WORKER_2_URL, 'socks5://8.8.8.8:1080');
  assert.deepEqual(manager.list(primary)[1].config.proxyUrls, ['http://1.2.3.4:8080', 'socks5://8.8.8.8:1080']);
  assert.equal(manager.list(primary)[1].config.proxyUrl, 'http://1.2.3.4:8080');

  children[0].emit('message', {
    type: 'fleet:status',
    status: { connected: true, username: 'Secondary', server: 'mc.example.net:25565' }
  });
  children[0].emit('message', { type: 'fleet:line', channel: 'chat', line: '[12:00:00] hello' });
  assert.equal(manager.list(primary)[1].connected, true);
  assert.equal(manager.list(primary)[1].state, 'connected');
  children[0].emit('message', {
    type: 'fleet:status',
    status: { connected: false, state: 'reconnecting', reconnect: { remainingMs: 600000 } }
  });
  assert.equal(manager.list(primary)[1].state, 'reconnecting');
  assert.equal(manager.list(primary)[1].status.reconnect.remainingMs, 600000);
  children[0].emit('message', {
    type: 'fleet:status',
    status: { connected: false, state: 'waiting', reconnect: { remainingMs: 599000 } }
  });
  assert.equal(manager.list(primary)[1].state, 'waiting');
  assert.equal(manager.list(primary)[1].status.reconnect.remainingMs, 599000);
  children[0].emit('message', {
    type: 'fleet:status',
    status: { connected: false, state: 'offline' }
  });
  assert.equal(manager.list(primary)[1].state, 'offline');
  children[0].emit('message', {
    type: 'fleet:status',
    status: { connected: true, state: 'connected' }
  });
  assert.deepEqual(manager.getConsole(bot.id).chat, ['[12:00:00] hello']);
  for (let index = 0; index < 740; index++) {
    children[0].emit('message', { type: 'fleet:line', channel: 'chat', line: 'chat-' + index });
    children[0].emit('message', { type: 'fleet:line', channel: 'logs', line: 'event-' + index });
  }
  const recentConsole = manager.getConsole(bot.id);
  assert.equal(recentConsole.chat.length, 700);
  assert.equal(recentConsole.chat[0], 'chat-40');
  assert.equal(recentConsole.chat.at(-1), 'chat-739');
  assert.equal(recentConsole.logs.length, 700);
  assert.equal(recentConsole.logs[0], 'event-40');
  assert.equal(recentConsole.logs.at(-1), 'event-739');

  assert.deepEqual(await manager.sendCommand(bot.id, 'agent status'), { accepted: true });
  assert.equal(children[0].sent.at(-1).action, 'command');
  assert.deepEqual(await manager.packetCatalog(bot.id, 'play'), { accepted: true });
  assert.equal(children[0].sent.at(-1).action, 'packet:catalog');
  assert.throws(() => manager.addBot({
    host: 'mc.example.net', port: 25565, username: 'Third',
    version: '1.20.4'
  }), /up to 2 bot sessions/);

  const authFile = children[0].options.env.FILBOT_AUTH_FILE;
  await manager.removeBot(bot.id);
  assert.equal(manager.list(primary).length, 1);
  const recreatedWaiting = manager.addBot({
    host: 'mc.example.net', port: 25565, username: 'Secondary',
    version: '1.20.4', agentFlags: '--profile man --owner-only'
  });
  assert.equal(recreatedWaiting.state, 'waiting');
  const recreated = await manager.setProxyAssignment(recreatedWaiting.id, ['http://1.2.3.4:8080', 'socks5://8.8.8.8:1080']);
  assert.equal(children[1].options.env.FILBOT_AUTH_FILE, authFile,
    'removing and re-adding the same bot identity should reuse its private auth store');
  await manager.removeBot(recreated.id);
  await manager.close();
});

test('primary dashboard session can join a Packet Worker Pool with one Bot Fleet session', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-fleet-primary-pool-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const children = [];
  const primaryCalls = [];
  const primaryState = {
    targetScope: 'trusted',
    identity: { username: 'Primary', server: 'mc.example.net:25565' },
    connection: { tcpConnected: true, canSend: true, protocolState: 'play' },
    stream: null,
    lastStream: null
  };

  class Child extends EventEmitter {
    constructor() {
      super();
      this.stdout = new PassThrough();
      this.stderr = new PassThrough();
      this.exitCode = null;
      this.connected = true;
      this.sent = [];
      this.packetState = {
        targetScope: 'trusted',
        identity: { username: 'Secondary', server: 'mc.example.net:25565' },
        connection: { tcpConnected: true, canSend: true, protocolState: 'play' },
        stream: null,
        lastStream: null
      };
    }
    send(message, callback) {
      this.sent.push(message);
      if (callback) callback(null);
      setImmediate(() => {
        const respond = (result = {}, ok = true) => this.emit('message', {
          type: 'fleet:response', requestId: message.requestId, ok, result
        });
        if (message.action === 'stop') {
          respond({ stopping: true });
          this.exitCode = 0;
          this.connected = false;
          this.emit('exit', 0, null);
        } else if (message.action === 'packet:status') {
          respond(this.packetState);
        } else if (message.action === 'packet:start') {
          this.packetState.stream = { running: true, sentPackets: 0, sentBytes: 0 };
          respond({ running: true });
        } else if (message.action === 'packet:stop') {
          this.packetState.lastStream = this.packetState.stream || { sentPackets: 0, sentBytes: 0 };
          this.packetState.stream = { running: false, sentPackets: 0, sentBytes: 0 };
          respond({ stopped: true });
        } else if (message.requestId) {
          respond({ accepted: true });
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

  const manager = createBotFleetManager({
    root,
    maxBots: 3,
    primary: { host: 'mc.example.net', port: 25565, username: 'Primary' },
    env: {
      FILBOT_ALLOWED_SERVERS: 'mc.example.net:25565',
      FILBOT_PACKET_LAB_TRUSTED_IPS: 'mc.example.net'
    },
    getPrimaryPacketStatus: () => ({ ...primaryState }),
    sendPrimaryPacket: async (action, payload = {}) => {
      primaryCalls.push({ action, payload });
      if (action === 'packet:start') {
        primaryState.stream = { running: true, sentPackets: 0, sentBytes: 0 };
        return { running: true };
      }
      if (action === 'packet:stop') {
        primaryState.lastStream = primaryState.stream || { sentPackets: 0, sentBytes: 0 };
        primaryState.stream = { running: false, sentPackets: 0, sentBytes: 0 };
        return { stopped: true };
      }
      throw new Error('Unsupported primary packet action');
    },
    fork: () => {
      const child = new Child();
      children.push(child);
      return child;
    }
  });

  const bot = manager.addBot({
    host: 'mc.example.net', port: 25565, username: 'Secondary', version: '1.20.4'
  });
  const primaryListing = manager.list({
    username: 'Primary', server: 'mc.example.net:25565', connected: true
  })[0];
  assert.deepEqual(primaryListing.config, { host: 'mc.example.net', port: 25565 });

  const started = await manager.startPacketPool({
    workerIds: ['primary', bot.id],
    stage: 'play',
    name: 'custom_payload',
    payload: { channel: 'filbot:primary-pool-test' },
    bytesPerSecond: 1024,
    packetsPerSecond: 2,
    durationMs: 5000,
    maxTotalPackets: 2,
    maxTotalBytes: 4096
  });
  assert.equal(started.running, true);
  assert.equal(started.activeWorkers, 2);
  assert.ok(primaryCalls.some(call => call.action === 'packet:start'));
  assert.ok(children[0].sent.some(message => message.action === 'packet:start'));

  const stopped = await manager.stopPacketPool();
  assert.equal(stopped.stopped, true);
  assert.ok(primaryCalls.some(call => call.action === 'packet:stop'));
  assert.ok(children[0].sent.some(message => message.action === 'packet:stop'));
  await manager.close();
});

test('dashboard-first fleet omits the placeholder primary and can use all configured slots', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-fleet-base-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const children = [];
  class Child extends EventEmitter {
    constructor() {
      super();
      this.stdout = new PassThrough();
      this.stderr = new PassThrough();
      this.exitCode = null;
      this.connected = true;
    }
    send(message, callback) {
      if (callback) callback(null);
      if (message.action === 'stop') setImmediate(() => {
        this.emit('message', { type: 'fleet:response', requestId: message.requestId, ok: true, result: { stopping: true } });
        this.exitCode = 0;
        this.connected = false;
        this.emit('exit', 0, null);
      });
      return true;
    }
    kill() { this.exitCode = 0; this.connected = false; this.emit('exit', 0, null); return true; }
  }
  const manager = createBotFleetManager({
    root, maxBots: 2, includePrimary: false,
    env: { FILBOT_ALLOWED_SERVERS: 'mc.example.net:25565' },
    fork: () => { const child = new Child(); children.push(child); return child; }
  });
  const primary = manager.addBot({ host: 'mc.example.net', port: 25565, username: 'First', version: '1.20.4' });
  const secondary = manager.addBot({ host: 'mc.example.net', port: 25565, username: 'Second', version: '1.20.4' });
  assert.equal(manager.list().length, 2);
  assert.deepEqual(manager.list().map(bot => bot.username), ['First', 'Second']);
  assert.throws(() => manager.addBot({ host: 'mc.example.net', port: 25565, username: 'Third', version: '1.20.4' }), /up to 2 bot sessions/);
  await manager.removeBot(primary.id);
  await manager.removeBot(secondary.id);
  await manager.close();
});

test('bot fleet rejects a duplicate live username on the same server', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-fleet-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.connected = true;
  child.send = (message, callback) => {
    if (callback) callback(null);
    if (message.action === 'stop') setImmediate(() => {
      child.emit('message', { type: 'fleet:response', requestId: message.requestId, ok: true, result: { stopping: true } });
      child.exitCode = 0;
      child.emit('exit', 0, null);
    });
    return true;
  };
  child.kill = () => { child.exitCode = 0; child.emit('exit', 0, null); return true; };
  const manager = createBotFleetManager({
    root,
    env: { FILBOT_ALLOWED_SERVERS: 'mc.example.net:25565' },
    fork: () => child
  });
  manager.addBot({ host: 'mc.example.net', port: 25565, username: 'SameName', version: '1.20.4' });
  assert.throws(() => manager.addBot({
    host: 'mc.example.net', port: 25565, username: 'samename', version: '1.20.4'
  }), /already assigned/);
  await manager.close();
});



test('bot removal waits for the real exit event after escalating to SIGKILL', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-fleet-stop-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const signals = [];
  class Child extends EventEmitter {
    constructor() {
      super();
      this.stdout = new PassThrough();
      this.stderr = new PassThrough();
      this.exitCode = null;
      this.connected = true;
    }
    send(message, callback) {
      if (callback) callback(null);
      if (message.action === 'stop') setImmediate(() => this.emit('message', {
        type: 'fleet:response', requestId: message.requestId, ok: true, result: { stopping: true }
      }));
      return true;
    }
    kill(signal) {
      signals.push(signal);
      if (signal === 'SIGKILL') setTimeout(() => {
        this.exitCode = 0;
        this.connected = false;
        this.emit('exit', 0, signal);
      }, 100);
      return true;
    }
  }
  const child = new Child();
  const manager = createBotFleetManager({
    root,
    childStopTimeouts: { gracefulMs: 20, terminateMs: 20, killMs: 300 },
    env: { FILBOT_ALLOWED_SERVERS: 'mc.example.net:25565' },
    fork: () => child
  });
  const bot = manager.addBot({ host: 'mc.example.net', port: 25565, username: 'SlowStop', version: '1.20.4' });
  let removed = false;
  const removing = manager.removeBot(bot.id).then(result => { removed = true; return result; });
  await new Promise(resolve => setTimeout(resolve, 65));
  assert.equal(removed, false, 'the session must remain registered while the OS process is still alive');
  await removing;
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
  assert.equal(manager.list().filter(session => !session.primary).length, 0);
  await manager.close();
});


test('bot update refuses to spawn a replacement if the old child survives SIGKILL', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-fleet-no-overlap-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let spawnCount = 0;
  let child;
  class Child extends EventEmitter {
    constructor() {
      super();
      this.stdout = new PassThrough();
      this.stderr = new PassThrough();
      this.exitCode = null;
      this.connected = true;
    }
    send(message, callback) {
      if (callback) callback(null);
      if (message.action === 'stop') setImmediate(() => this.emit('message', {
        type: 'fleet:response', requestId: message.requestId, ok: true, result: { stopping: true }
      }));
      return true;
    }
    kill() { return true; }
  }
  const manager = createBotFleetManager({
    root,
    childStopTimeouts: { gracefulMs: 10, terminateMs: 10, killMs: 10 },
    env: { FILBOT_ALLOWED_SERVERS: 'mc.example.net:25565' },
    fork: () => { spawnCount += 1; child = new Child(); return child; }
  });
  const bot = manager.addBot({ host: 'mc.example.net', port: 25565, username: 'NoOverlap', version: '1.20.4' });
  await assert.rejects(manager.updateBot(bot.id, {
    host: 'mc.example.net', port: 25565, username: 'NoOverlap', version: '1.20.4'
  }), /old session is retained/);
  assert.equal(spawnCount, 1);
  assert.equal(manager.list().filter(session => !session.primary).length, 1);
  assert.throws(() => manager.addBot({
    host: 'mc.example.net', port: 25565, username: 'NoOverlap', version: '1.20.4'
  }), /already assigned/);
  child.exitCode = 0;
  child.emit('exit', 0, 'SIGKILL');
  await manager.close();
});


test('restoring a bot outside the current allowlist keeps it visible but never starts a child', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-fleet-restore-blocked-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const env = { FILBOT_ALLOWED_SERVERS: 'current.example.net:25565' };
  const children = [];
  class Child extends EventEmitter {
    constructor() {
      super();
      this.stdout = new PassThrough();
      this.stderr = new PassThrough();
      this.exitCode = null;
      this.connected = true;
    }
    send(message, callback) {
      if (callback) callback(null);
      setImmediate(() => {
        if (message.action === 'stop') {
          this.emit('message', { type: 'fleet:response', requestId: message.requestId, ok: true, result: { stopping: true } });
          this.exitCode = 0;
          this.connected = false;
          this.emit('exit', 0, null);
        } else if (message.requestId) {
          this.emit('message', { type: 'fleet:response', requestId: message.requestId, ok: true, result: { accepted: true } });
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
  const manager = createBotFleetManager({
    root,
    env,
    fork: () => { const child = new Child(); children.push(child); return child; }
  });
  const saved = {
    host: 'old.example.net', port: 25565, username: 'SavedOffline',
    version: '1.20.4', autoAuthAttempts: 0, forceAuthMode: '',
    agentFlags: [], proxyUrl: ''
  };
  const restored = manager.restoreBot(saved);
  assert.equal(children.length, 0, 'an unapproved saved host must not start a child process');
  assert.equal(restored.username, 'SavedOffline');
  assert.equal(restored.connected, false);
  assert.equal(restored.state, 'failed');
  assert.equal(restored.status.authorized, false);
  assert.match(restored.status.error, /allow|authoriz|approved|not listed/iu);

  env.FILBOT_ALLOWED_SERVERS = 'old.example.net:25565';
  const reconnected = await manager.updateBot(restored.id, saved);
  assert.equal(children.length, 1, 'explicitly editing after allowlisting may start the process');
  assert.equal(reconnected.username, 'SavedOffline');
  assert.equal(reconnected.state, 'starting');
  await manager.close();
});

test('bot fleet only waits for Proxy Pool while Start assignments is active', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-fleet-pool-toggle-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const children = [];
  let poolActive = false;
  class FakeChild extends EventEmitter {
    constructor() {
      super();
      this.stdout = new PassThrough();
      this.stderr = new PassThrough();
      this.exitCode = null;
      this.connected = true;
    }
    send(message, callback) {
      if (callback) callback(null);
      if (message.action === 'stop') setImmediate(() => {
        this.emit('message', { type: 'fleet:response', requestId: message.requestId, ok: true, result: { stopping: true } });
        this.exitCode = 0;
        this.connected = false;
        this.emit('exit', 0, null);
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
  const manager = createBotFleetManager({
    root,
    maxBots: 2,
    requireProxyPool: true,
    isProxyPoolActive: () => poolActive,
    env: { FILBOT_ALLOWED_SERVERS: 'mc.example.net:25565' },
    fork: (script, args, options) => {
      const child = new FakeChild();
      child.options = options;
      children.push(child);
      return child;
    }
  });
  const created = manager.addBot({
    host: 'mc.example.net', port: 25565, username: 'ToggleBot', version: '1.20.4',
    proxyUrls: ['http://9.9.9.9:8080', 'http://8.8.8.8:8080']
  });
  assert.equal(created.state, 'starting', 'inactive assignments must not block a direct connection');
  assert.equal(children.length, 1);
  assert.deepEqual(created.config.proxyUrls, [], 'client-supplied proxy URLs remain ignored');
  assert.equal(children[0].options.env.FILBOT_PROXY_WORKER_1_URL, undefined);
  assert.equal(children[0].options.env.FILBOT_PROXY_POOL_ASSIGNMENTS_ACTIVE, '0');

  poolActive = true;
  const assigned = await manager.setProxyAssignment(created.id, [
    'http://1.2.3.4:8080', 'socks5://8.8.8.8:1080'
  ]);
  assert.equal(assigned.state, 'starting');
  assert.equal(children.length, 2, 'activating assignments restarts the bot through its Pool pair');
  assert.equal(children[1].options.env.FILBOT_PROXY_WORKER_1_URL, 'http://1.2.3.4:8080');
  assert.equal(children[1].options.env.FILBOT_PROXY_WORKER_2_URL, 'socks5://8.8.8.8:1080');
  assert.equal(children[1].options.env.FILBOT_PROXY_POOL_ASSIGNMENTS_ACTIVE, '1');

  poolActive = false;
  const directAgain = await manager.setProxyAssignment(assigned.id, []);
  assert.equal(directAgain.state, 'starting');
  assert.deepEqual(directAgain.config.proxyUrls, []);
  assert.equal(children.length, 3, 'stopping assignments returns the bot to a direct connection');
  assert.equal(children[2].options.env.FILBOT_PROXY_WORKER_1_URL, undefined);
  assert.equal(children[2].options.env.FILBOT_PROXY_POOL_ASSIGNMENTS_ACTIVE, '0');
  await manager.removeBot(directAgain.id);
  await manager.close();
});
