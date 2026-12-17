'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { openProxyTunnel, parseProxyUrl } = require('../behavior/proxy-connector');
const { parseServerEndpoint } = require('../behavior/server-authorization');
const { runBatched } = require('../behavior/proxy-check-throttle');

const MAX_SOURCE_COUNT = 20;
const MAX_PROXY_COUNT = 10000;
const MAX_PROXY_PING_MS = 5000;
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const PROXY_TEST_BATCH_SIZE = 1000;
const PROXY_CHECK_BATCH_SIZE = 100;
const DEFAULT_PROXY_CHECK_IDLE_MS = 60000;
const PROBE_USERNAME_SPACE = 10000;
const DEFAULT_SETTINGS = Object.freeze({
  target: { host: '', port: 25565, version: '1.20.4' },
  maxPingMs: 1000,
  workers: PROXY_TEST_BATCH_SIZE,
  intervalMs: 5000,
  failureLimit: 3,
  timeoutMs: 7000,
  qualitySamples: 3
});

function defaultState() {
  return {
    schemaVersion: 4,
    receivedCount: 0,
    removedCount: 0,
    sources: [],
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    proxies: [],
    activeQueue: [],
    reserveQueue: [],
    quarantinedQueue: [],
    sourceFiles: [],
    groups: [],
    running: false,
    autoSetup: { enabled: false },
    buttons: { pull: 'idle', test: 'idle', start: 'idle' },
    testProgress: { stage: 'idle', completed: 0, total: 0, batch: 0, batches: 0, batchSize: PROXY_CHECK_BATCH_SIZE, startedAt: null, finishedAt: null },
    lastError: null,
    updatedAt: new Date().toISOString()
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function parseVarInt(buffer, offset = 0) {
  let value = 0;
  let position = offset;
  let read = 0;
  while (position < buffer.length && read < 5) {
    const byte = buffer[position++];
    value |= (byte & 0x7f) << (7 * read);
    read += 1;
    if ((byte & 0x80) === 0) return { value: value >>> 0, bytes: read };
  }
  return null;
}

function encodeVarInt(value) {
  let current = Number(value) >>> 0;
  const output = [];
  do {
    let byte = current & 0x7f;
    current >>>= 7;
    if (current !== 0) byte |= 0x80;
    output.push(byte);
  } while (current !== 0);
  return Buffer.from(output);
}

function encodeString(value) {
  const bytes = Buffer.from(String(value), 'utf8');
  return Buffer.concat([encodeVarInt(bytes.length), bytes]);
}

function encodePacket(payload) {
  return Buffer.concat([encodeVarInt(payload.length), payload]);
}

function readFrame(socket, timeoutMs) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    let settled = false;
    const timer = setTimeout(() => finish(new Error('Minecraft protocol response timed out')), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    function finish(error, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
      if (error) reject(error);
      else resolve(value);
    }
    function onError(error) { finish(error); }
    function onClose() { finish(new Error('Minecraft server closed the probe connection')); }
    function onData(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      const size = parseVarInt(buffer);
      if (!size) {
        if (buffer.length > 1024 * 1024) finish(new Error('Minecraft response exceeded the size limit'));
        return;
      }
      if (size.value > 1024 * 1024) {
        finish(new Error('Minecraft response exceeded the size limit'));
        return;
      }
      if (buffer.length < size.bytes + size.value) return;
      finish(null, buffer.subarray(size.bytes, size.bytes + size.value));
    }
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
  });
}

function protocolNumber(version) {
  const known = { '1.20.4': 765, '1.20.3': 765, '1.20.2': 764, '1.20.1': 763, '1.20': 763, '1.19.4': 762, '1.19.3': 761, '1.19.2': 760, '1.19.1': 760, '1.19': 759, '1.18.2': 758, '1.18.1': 757, '1.18': 757, '1.17.1': 756, '1.17': 755, '1.16.5': 754 };
  if (known[version] !== undefined) return known[version];
  try {
    const data = require('minecraft-data')(version);
    const number = Number(data && data.version && data.version.version);
    if (Number.isInteger(number) && number > 0) return number;
  } catch (_) {}
  throw new Error('Unsupported Minecraft probe version: ' + version);
}

function createHandshake(host, port, version, nextState) {
  const hostBytes = Buffer.from(String(host), 'utf8');
  if (hostBytes.length > 255) throw new TypeError('Target host is too long for a Minecraft handshake');
  const portBytes = Buffer.alloc(2);
  portBytes.writeUInt16BE(port);
  return encodePacket(Buffer.concat([
    encodeVarInt(0),
    encodeVarInt(protocolNumber(version)),
    encodeString(host),
    portBytes,
    encodeVarInt(nextState)
  ]));
}

function decodeMcString(payload, offset) {
  const size = parseVarInt(payload, offset);
  if (!size || payload.length < offset + size.bytes + size.value) return '';
  return payload.subarray(offset + size.bytes, offset + size.bytes + size.value).toString('utf8');
}

function createPingPacket(payload = crypto.randomBytes(8)) {
  const bytes = Buffer.from(payload);
  if (bytes.length !== 8) throw new RangeError('Minecraft status ping payload must be exactly eight bytes');
  return encodePacket(Buffer.concat([encodeVarInt(1), bytes]));
}

async function minecraftStatusProbe(proxyUrl, target, settings, options = {}) {
  const startedAt = Date.now();
  let socket;
  try {
    socket = await openProxyTunnel(proxyUrl, target.host, target.port, { timeoutMs: settings.timeoutMs });
    const connectMs = Date.now() - startedAt;
    socket.write(createHandshake(target.host, target.port, target.version, 1));
    socket.write(encodePacket(encodeVarInt(0)));

    const response = await readFrame(socket, settings.timeoutMs);
    const packetId = parseVarInt(response);
    if (!packetId || packetId.value !== 0) throw new Error('Minecraft server did not return a status response');
    const jsonText = decodeMcString(response, packetId.bytes);
    let status;
    try { status = JSON.parse(jsonText); } catch (_) { throw new Error('Minecraft server returned invalid status JSON'); }

    // Use the protocol's Ping Request/Ping Response pair for RTT. Timing the
    // JSON status response alone includes server-side status serialization time.
    const pingPayload = crypto.randomBytes(8);
    const pingStartedAt = Date.now();
    socket.write(createPingPacket(pingPayload));
    const pong = await readFrame(socket, settings.timeoutMs);
    const pongId = parseVarInt(pong);
    if (!pongId || pongId.value !== 1) throw new Error('Minecraft server did not return a Ping Response');
    const pongPayload = pong.subarray(pongId.bytes);
    if (!pongPayload.equals(pingPayload)) throw new Error('Minecraft Ping Response payload did not match the request');
    const pingMs = Date.now() - pingStartedAt;
    return { ok: true, connectMs, pingMs, status };
  } finally {
    if (socket) socket.destroy();
  }
}

async function minecraftLoginProbe(proxyUrl, target, settings, username) {
  let socket;
  try {
    socket = await openProxyTunnel(proxyUrl, target.host, target.port, { timeoutMs: settings.timeoutMs });
    socket.write(createHandshake(target.host, target.port, target.version, 2));
    const loginStart = Buffer.concat([encodeVarInt(0), encodeString(username), Buffer.from([0])]);
    socket.write(encodePacket(loginStart));
    const response = await readFrame(socket, settings.timeoutMs);
    const packetId = parseVarInt(response);
    if (!packetId) throw new Error('Minecraft server returned an invalid login response');
    if (packetId.value === 2) return { state: 'accepted', detail: 'The server returned Login Success.' };
    if (packetId.value === 1) return { state: 'online_mode_auth_required', detail: 'The server requested authenticated online-mode encryption.' };
    if (packetId.value === 0) {
      const reason = decodeMcString(response, packetId.bytes);
      let message = reason;
      try {
        const parsed = JSON.parse(reason);
        message = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
      } catch (_) {}
      throw new Error('Minecraft login probe rejected: ' + message.slice(0, 180));
    }
    throw new Error('Unexpected Minecraft login packet ' + packetId.value);
  } finally {
    if (socket) socket.destroy();
  }
}

function randomProbeUsername(random = Math.random) {
  const value = Math.floor(Math.max(0, Math.min(0.999999999, random())) * PROBE_USERNAME_SPACE);
  return 'player_' + String(value).padStart(4, '0');
}

function createProbeUsernameAllocator(count, randomInt = crypto.randomInt) {
  const total = Number(count);
  if (!Number.isInteger(total) || total < 0 || total > PROBE_USERNAME_SPACE) {
    throw new RangeError('A single Proxy Pool test run supports between 0 and 10000 unique probe usernames');
  }
  if (typeof randomInt !== 'function') throw new TypeError('Username allocator requires a random integer function');
  const values = Array.from({ length: PROBE_USERNAME_SPACE }, (_, index) => index);
  const usernames = new Array(total);
  for (let index = 0; index < total; index += 1) {
    const remaining = values.length - index;
    const offset = Number(randomInt(remaining));
    if (!Number.isInteger(offset) || offset < 0 || offset >= remaining) {
      throw new RangeError('Random integer provider returned an invalid username slot');
    }
    const selected = index + offset;
    [values[index], values[selected]] = [values[selected], values[index]];
    usernames[index] = 'player_' + String(values[index]).padStart(4, '0');
  }
  let cursor = 0;
  return Object.freeze({
    next() {
      if (cursor >= usernames.length) throw new RangeError('Unique probe username allocation is exhausted');
      return usernames[cursor++];
    },
    get allocated() { return cursor; },
    get remaining() { return usernames.length - cursor; }
  });
}

function inferProxyProtocolFromSource(source) {
  let pathname = '';
  try { pathname = new URL(String(source || '')).pathname.toLowerCase(); } catch (_) {}
  const name = pathname.split('/').pop() || pathname;
  if (/socks5/u.test(name) || /socks5/u.test(pathname)) return 'socks5';
  if (/socks4/u.test(name) || /socks4/u.test(pathname)) return 'socks4';
  // These feeds contain HTTP CONNECT endpoints (including feeds named https.txt).
  if (/^(?:http|https)(?:[-_][a-z0-9._-]+)?\.(?:txt|csv|json)$/u.test(name)) return 'http';
  return null;
}

function parseProxyCandidates(text, source) {
  const input = String(text || '').slice(0, MAX_SOURCE_BYTES);
  const values = new Set();
  const defaultProtocol = inferProxyProtocolFromSource(source);
  const patterns = [
    /(?:https?|socks4a?|socks5h?):\/\/[^\s"'<>),;]+/giu,
    /(?:\d{1,3}\.){3}\d{1,3}:\d{1,5}/gu,
    /\[[0-9a-f:]+\]:\d{1,5}/giu
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(input)) !== null) {
      const candidate = match[0].replace(/[)\]}.,]+$/u, '');
      const explicitProtocol = /^[a-z][a-z0-9+.-]*:\/\//iu.test(candidate);
      // Bare IP:port entries are only safe to ingest when the filename identifies
      // their protocol. Mixed/unknown feeds must use explicit schemes instead.
      if (!explicitProtocol && !defaultProtocol) continue;
      const normalizedCandidate = explicitProtocol ? candidate : defaultProtocol + '://' + candidate;
      try { values.add(parseProxyUrl(normalizedCandidate).url); } catch (_) {}
      if (values.size >= MAX_PROXY_COUNT) break;
    }
    if (values.size >= MAX_PROXY_COUNT) break;
  }
  return [...values].map(url => ({ url, source }));
}
function validateSourceUrl(value) {
  const raw = String(value || '').trim();
  if (!raw || raw.length > 2048) throw new TypeError('Repository source URL is invalid');
  let url;
  try { url = new URL(raw); } catch (_) { throw new TypeError('Repository source URL must be a valid HTTPS URL'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) {
    throw new TypeError('Repository sources must use HTTPS without embedded credentials or custom ports');
  }
  const host = url.hostname.toLowerCase();
  if (!['github.com', 'raw.githubusercontent.com', 'gist.githubusercontent.com', 'gitlab.com'].includes(host)) {
    throw new TypeError('Supported sources are GitHub and GitLab HTTPS repository or raw-file URLs');
  }
  return url.toString();
}

const SOURCE_URL_START = /(?=https:\/\/(?:raw\.githubusercontent\.com|github\.com|gist\.githubusercontent\.com|gitlab\.com)(?:\/|$))/iu;

function normalizeSourceList(input) {
  if (!Array.isArray(input)) throw new TypeError('Proxy sources must be an array');
  const entries = input.flatMap(value => {
    if (typeof value !== 'string') throw new TypeError('Each proxy source must be a URL string');
    return value.split(/\r?\n/u)
      .flatMap(line => line.split(SOURCE_URL_START))
      .map(line => line.trim())
      .filter(Boolean);
  });
  if (entries.length > MAX_SOURCE_COUNT) throw new RangeError('Add at most 20 repository sources');
  return [...new Set(entries.map(validateSourceUrl))];
}

function safeJsonFileRead(filename, fallback) {
  let descriptor;
  try {
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024 * 1024) return fallback;
    descriptor = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const value = JSON.parse(fs.readFileSync(descriptor, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : fallback;
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    return fallback;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function safeJsonFileWrite(filename, value) {
  const directory = path.dirname(filename);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Proxy Pool data directory is not a safe directory');
  try { fs.chmodSync(directory, 0o700); } catch (_) {}
  const temporary = filename + '.tmp-' + process.pid + '-' + crypto.randomBytes(6).toString('hex');
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0);
  const descriptor = fs.openSync(temporary, flags, 0o600);
  try {
    fs.writeFileSync(descriptor, JSON.stringify(value, null, 2) + '\n');
    fs.fsyncSync(descriptor);
  } catch (error) {
    try { fs.closeSync(descriptor); } catch (_) {}
    try { fs.unlinkSync(temporary); } catch (_) {}
    throw error;
  }
  fs.closeSync(descriptor);
  try {
    fs.renameSync(temporary, filename);
    try { fs.chmodSync(filename, 0o600); } catch (_) {}
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch (_) {}
    throw error;
  }
}

async function safeJsonFileWriteAsync(filename, serialized) {
  const directory = path.dirname(filename);
  await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await fs.promises.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Proxy Pool data directory is not a safe directory');
  try { await fs.promises.chmod(directory, 0o700); } catch (_) {}
  const temporary = filename + '.tmp-' + process.pid + '-' + crypto.randomBytes(6).toString('hex');
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0);
  let handle;
  try {
    handle = await fs.promises.open(temporary, flags, 0o600);
    await handle.writeFile(serialized, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.promises.rename(temporary, filename);
    try { await fs.promises.chmod(filename, 0o600); } catch (_) {}
  } catch (error) {
    if (handle) { try { await handle.close(); } catch (_) {} }
    try { await fs.promises.unlink(temporary); } catch (_) {}
    throw error;
  }
}

async function fetchText(url, fetchImpl, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
      headers: { 'user-agent': 'FILbot-Proxy-Pool/1.0', accept: 'application/vnd.github+json, text/plain, application/json' }
    });
    if (!response.ok) throw new Error('Source returned HTTP ' + response.status);
    const content = await response.text();
    if (Buffer.byteLength(content, 'utf8') > MAX_SOURCE_BYTES) throw new Error('Repository file exceeds the 2 MiB limit');
    return content;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchRepositoryProxyFiles(sourceUrl, fetchImpl) {
  const url = new URL(sourceUrl);
  const pieces = url.pathname.split('/').filter(Boolean);
  if (url.hostname === 'raw.githubusercontent.com' || url.hostname === 'gist.githubusercontent.com') {
    return [{ url: sourceUrl, text: await fetchText(sourceUrl, fetchImpl) }];
  }
  if (url.hostname === 'github.com' && pieces.length >= 5 && pieces[2] === 'blob') {
    const rawUrl = 'https://raw.githubusercontent.com/' + pieces[0] + '/' + pieces[1] + '/' + pieces[3] + '/' + pieces.slice(4).join('/');
    return [{ url: rawUrl, text: await fetchText(rawUrl, fetchImpl) }];
  }
  if (url.hostname === 'gitlab.com') {
    const marker = pieces.indexOf('-');
    if (marker >= 2 && pieces[marker + 1] === 'raw' && pieces.length >= marker + 4) {
      return [{ url: sourceUrl, text: await fetchText(sourceUrl, fetchImpl) }];
    }
    throw new Error('GitLab sources must be direct raw-file URLs containing /-/raw/.');
  }
  if (url.hostname !== 'github.com' || pieces.length < 2) {
    return [{ url: sourceUrl, text: await fetchText(sourceUrl, fetchImpl) }];
  }
  const owner = pieces[0], repository = pieces[1].replace(/\.git$/u, '');
  const metadataText = await fetchText('https://api.github.com/repos/' + owner + '/' + repository, fetchImpl);
  const metadata = JSON.parse(metadataText);
  const branch = String(metadata.default_branch || 'main');
  const treeText = await fetchText('https://api.github.com/repos/' + owner + '/' + repository + '/git/trees/' + encodeURIComponent(branch) + '?recursive=1', fetchImpl);
  const tree = JSON.parse(treeText);
  if (!Array.isArray(tree.tree)) throw new Error('GitHub repository tree is unavailable');
  const candidates = tree.tree.filter(item => item && item.type === 'blob' &&
    /\.(?:txt|csv|json)$/iu.test(item.path || '') &&
    /(?:proxy|proxies|socks|http|all|list)/iu.test(item.path || ''))
    .slice(0, 24);
  if (!candidates.length) throw new Error('No proxy list files were found in this repository');
  const output = [];
  for (const item of candidates) {
    const rawUrl = 'https://raw.githubusercontent.com/' + owner + '/' + repository + '/' + encodeURIComponent(branch) + '/' +
      item.path.split('/').map(encodeURIComponent).join('/');
    try { output.push({ url: rawUrl, text: await fetchText(rawUrl, fetchImpl) }); } catch (_) {}
  }
  return output;
}

async function mapLimit(items, concurrency, callback) {
  const results = new Array(items.length);
  let index = 0;
  const count = Math.max(1, Math.min(items.length || 1, concurrency));
  await Promise.all(Array.from({ length: count }, async () => {
    while (true) {
      const current = index++;
      if (current >= items.length) return;
      try { results[current] = await callback(items[current], current); }
      catch (error) { results[current] = { ok: false, error: String(error && error.message || error) }; }
    }
  }));
  return results;
}

function loadProxyPoolSettings(saved) {
  const previous = saved && saved.settings && typeof saved.settings === 'object' ? saved.settings : {};
  const settings = {
    ...DEFAULT_SETTINGS,
    ...previous,
    target: { ...DEFAULT_SETTINGS.target, ...(previous.target || {}) }
  };
  const savedVersion = Number(saved && saved.schemaVersion || 1);
  if (!saved || savedVersion < 2) settings.workers = PROXY_TEST_BATCH_SIZE;
  // Version 3's maximum was 50. Upgrade that old cap/default to the new
  // requested capacity, while preserving deliberately lower custom settings.
  if (saved && savedVersion < 4 && Number(settings.workers) === 50) {
    settings.workers = PROXY_TEST_BATCH_SIZE;
  }
  // Version 2 used 150 ms as its default ceiling. Migrate only that old default;
  // other explicitly configured values are preserved.
  if (saved && savedVersion < 3 && Number(settings.maxPingMs) === 150) {
    settings.maxPingMs = DEFAULT_SETTINGS.maxPingMs;
  }
  const configuredMaxPingMs = Number(settings.maxPingMs);
  settings.maxPingMs = Number.isInteger(configuredMaxPingMs) && configuredMaxPingMs >= 1
    ? Math.min(configuredMaxPingMs, MAX_PROXY_PING_MS)
    : DEFAULT_SETTINGS.maxPingMs;
  return settings;
}

function createProxyPool(options = {}) {
  const root = path.resolve(options.root || process.cwd());
  const directory = path.join(root, 'data', 'proxy-pool');
  const statePath = path.join(directory, 'state.json');
  const fetchImpl = typeof options.fetch === 'function' ? options.fetch : globalThis.fetch;
  const probe = typeof options.probe === 'function' ? options.probe : null;
  const botSessions = typeof options.getBotSessions === 'function' ? options.getBotSessions : () => [];
  const onAssignments = typeof options.onAssignments === 'function' ? options.onAssignments : async () => {};
  const authorizeTarget = typeof options.authorizeTarget === 'function' ? options.authorizeTarget : () => true;
  const idleValue = Number((options.env || process.env).FILBOT_PROXY_POOL_CHECK_IDLE_MS);
  const proxyCheckIdleMs = Number.isInteger(idleValue) && idleValue >= 0 ? Math.min(idleValue, 3600000) : DEFAULT_PROXY_CHECK_IDLE_MS;
  const concurrencyValue = Number((options.env || process.env).FILBOT_PROXY_POOL_CHECK_CONCURRENCY);
  const proxyCheckConcurrency = Number.isInteger(concurrencyValue) && concurrencyValue >= 1 ? Math.min(concurrencyValue, 10) : 5;
  if (typeof fetchImpl !== 'function') throw new TypeError('Proxy Pool requires a fetch implementation');

  const saved = safeJsonFileRead(statePath, {});
  const requiresPairedWorkerMigration = Number(saved.schemaVersion || 1) < 5 &&
    Array.isArray(saved.groups) && saved.groups.length > 0;
  const state = {
    ...defaultState(),
    ...saved,
    schemaVersion: 5,
    receivedCount: Number.isSafeInteger(saved.receivedCount) && saved.receivedCount >= 0
      ? saved.receivedCount
      : (Array.isArray(saved.proxies) ? saved.proxies.length : 0),
    removedCount: Number.isSafeInteger(saved.removedCount) && saved.removedCount >= 0
      ? saved.removedCount
      : 0,
    settings: loadProxyPoolSettings(saved),
    autoSetup: { enabled: Boolean(saved.autoSetup && saved.autoSetup.enabled) },
    buttons: {
      pull: 'idle', test: 'idle', start: 'idle', ...((saved.buttons && saved.buttons) || {}),
      ...(requiresPairedWorkerMigration ? { start: 'idle' } : {})
    },
    proxies: Array.isArray(saved.proxies) ? saved.proxies : [],
    sources: Array.isArray(saved.sources) ? saved.sources : [],
    activeQueue: Array.isArray(saved.activeQueue) ? saved.activeQueue : [],
    reserveQueue: Array.isArray(saved.reserveQueue) ? saved.reserveQueue : [],
    quarantinedQueue: Array.isArray(saved.quarantinedQueue) ? saved.quarantinedQueue : [],
    sourceFiles: Array.isArray(saved.sourceFiles) ? saved.sourceFiles : [],
    groups: requiresPairedWorkerMigration ? [] : (Array.isArray(saved.groups) ? saved.groups : []),
    testProgress: saved.testProgress && typeof saved.testProgress === 'object'
      ? saved.testProgress
      : defaultState().testProgress,
    running: requiresPairedWorkerMigration ? false : Boolean(saved.running)
  };
  if (requiresPairedWorkerMigration) {
    state.lastError = 'Proxy assignments were reset because the reconnect worker format now requires two proxies per bot. Run Start assignments again.';
  }
  for (const key of ['pull', 'test', 'start']) {
    if (state.buttons[key] === 'running') state.buttons[key] = 'interrupted';
  }
  if (state.running) state.buttons.start = 'ready';
  if (state.testProgress.stage === 'running') {
    state.testProgress = { ...state.testProgress, stage: 'interrupted', finishedAt: new Date().toISOString() };
  }
  let activeTimer = null;
  let reserveTimer = null;
  let cyclePromise = null;
  let reserveCyclePromise = null;
  let autoHealthCyclePromise = null;
  let operationPromise = null;
  let closed = false;
  let persistQueue = Promise.resolve();
  const proxyIndex = new Map();
  function rebuildProxyIndex() {
    proxyIndex.clear();
    for (const proxy of state.proxies) proxyIndex.set(proxy.id, proxy);
  }
  rebuildProxyIndex();

  function persist() {
    state.updatedAt = new Date().toISOString();
    safeJsonFileWrite(statePath, state);
  }

  async function persistAsync() {
    state.updatedAt = new Date().toISOString();
    const serialized = JSON.stringify(state, null, 2) + '\n';
    const write = () => safeJsonFileWriteAsync(statePath, serialized);
    const pending = persistQueue.then(write, write);
    persistQueue = pending.catch(() => {});
    await pending;
  }

  async function cacheSourceFile(source, file) {
    const sourceDirectory = path.join(directory, 'sources');
    await fs.promises.mkdir(sourceDirectory, { recursive: true, mode: 0o700 });
    const directoryStat = await fs.promises.lstat(sourceDirectory);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
      throw new Error('Proxy Pool source cache directory is not a safe directory');
    }
    try { await fs.promises.chmod(sourceDirectory, 0o700); } catch (_) {}
    const filename = crypto.createHash('sha256').update(file.url).digest('hex') + '.txt';
    const targetPath = path.join(sourceDirectory, filename);
    const temporary = targetPath + '.tmp-' + process.pid + '-' + crypto.randomBytes(6).toString('hex');
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0);
    let handle;
    try {
      handle = await fs.promises.open(temporary, flags, 0o600);
      await handle.writeFile(file.text, 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      await fs.promises.rename(temporary, targetPath);
      try { await fs.promises.chmod(targetPath, 0o600); } catch (_) {}
    } catch (error) {
      if (handle) { try { await handle.close(); } catch (_) {} }
      try { await fs.promises.unlink(temporary); } catch (_) {}
      throw error;
    }
    return {
      source, url: file.url, path: 'sources/' + filename,
      bytes: Buffer.byteLength(file.text, 'utf8'), cachedAt: new Date().toISOString()
    };
  }

  function getTarget() {
    const targetHost = String(state.settings.target.host || '').trim();
    const endpointHost = net.isIP(targetHost) === 6 ? '[' + targetHost + ']' : targetHost;
    const parsed = parseServerEndpoint(endpointHost + ':' + state.settings.target.port);
    const target = { host: parsed.host, port: parsed.port, version: String(state.settings.target.version || '1.20.4') };
    if (!/^\d{1,2}\.\d{1,2}(?:\.\d{1,2})?$/u.test(target.version)) throw new TypeError('Minecraft test version must look like 1.20.4');
    if (!authorizeTarget(target.host, target.port)) throw new Error('The Proxy Pool test target must be included in the dashboard authorized-server list');
    return target;
  }

  function getProxy(id) {
    return proxyIndex.get(id) || null;
  }

  function removeProxyFromInventory(proxyId) {
    const proxy = getProxy(proxyId);
    if (!proxy) return null;
    state.proxies = state.proxies.filter(item => item.id !== proxyId);
    proxyIndex.delete(proxyId);
    state.activeQueue = state.activeQueue.filter(id => id !== proxyId);
    state.reserveQueue = state.reserveQueue.filter(id => id !== proxyId);
    state.quarantinedQueue = state.quarantinedQueue.filter(id => id !== proxyId);
    state.removedCount = Number(state.removedCount || 0) + 1;
    return proxy;
  }

  function proxySnapshot(proxy) {
    return {
      id: proxy.id,
      endpoint: proxy.endpoint,
      protocol: proxy.protocol,
      source: proxy.source,
      state: proxy.state,
      pingMs: Number.isFinite(proxy.pingMs) ? proxy.pingMs : null,
      avgPingMs: Number.isFinite(proxy.avgPingMs) ? proxy.avgPingMs : null,
      jitterMs: Number.isFinite(proxy.jitterMs) ? proxy.jitterMs : null,
      lossRate: Number.isFinite(proxy.lossRate) ? proxy.lossRate : null,
      qualityScore: Number.isFinite(proxy.qualityScore) ? proxy.qualityScore : null,
      successfulSamples: Number.isFinite(proxy.successfulSamples) ? proxy.successfulSamples : null,
      qualitySamples: Number.isFinite(proxy.qualitySamples) ? proxy.qualitySamples : null,
      connectMs: Number.isFinite(proxy.connectMs) ? proxy.connectMs : null,
      consecutiveFailures: Number(proxy.consecutiveFailures || 0),
      checks: Number(proxy.checks || 0),
      lastCheckedAt: proxy.lastCheckedAt || null,
      lastError: proxy.lastError || null,
      loginProbe: proxy.loginProbe || null
    };
  }

  function status(options = {}) {
    const includeProxies = options.includeProxies !== false;
    const queueLimit = Number.isInteger(options.queueLimit)
      ? Math.max(0, Math.min(options.queueLimit, MAX_PROXY_COUNT))
      : Number.POSITIVE_INFINITY;
    return {
      settings: clone(state.settings),
      sources: clone(state.sources),
      sourceFiles: clone(state.sourceFiles),
      proxies: includeProxies ? state.proxies.map(proxySnapshot) : [],
      activeQueue: state.activeQueue.slice(0, queueLimit).map(getProxy).filter(Boolean).map(proxySnapshot),
      reserveQueue: state.reserveQueue.slice(0, queueLimit).map(getProxy).filter(Boolean).map(proxySnapshot),
      quarantinedQueue: state.quarantinedQueue.slice(0, queueLimit).map(getProxy).filter(Boolean).map(proxySnapshot),
      groups: clone(state.groups),
      testProgress: clone(state.testProgress),
      running: state.running,
      autoSetup: clone(state.autoSetup),
      buttons: clone(state.buttons),
      counts: {
        total: state.proxies.length,
        received: state.receivedCount,
        removed: state.removedCount,
        active: state.activeQueue.length,
        reserve: state.reserveQueue.length,
        quarantined: state.quarantinedQueue.length,
        invalid: state.proxies.filter(proxy => proxy.state === 'failed').length,
        assignedGroups: state.groups.length,
        usernamesAssigned: state.groups.reduce((sum, group) => sum + group.usernames.length, 0)
      },
      lastError: state.lastError,
      updatedAt: state.updatedAt
    };
  }

  function dashboardStatus() {
    return status({ includeProxies: false, queueLimit: 30 });
  }

  function listProxies(options = {}) {
    const requestedPage = Number(options.page === undefined ? 1 : options.page);
    const requestedLimit = Number(options.limit === undefined ? 50 : options.limit);
    if (!Number.isInteger(requestedPage) || requestedPage < 1) throw new RangeError('Proxy inventory page must be a positive integer');
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
      throw new RangeError('Proxy inventory page size must be between 1 and 100');
    }
    const total = state.proxies.length;
    const totalPages = Math.ceil(total / requestedLimit);
    const page = Math.min(requestedPage, Math.max(1, totalPages));
    const offset = (page - 1) * requestedLimit;
    return {
      items: state.proxies.slice(offset, offset + requestedLimit).map(proxySnapshot),
      pagination: {
        page, limit: requestedLimit, total, totalPages,
        hasPrevious: page > 1, hasNext: page < totalPages
      }
    };
  }

  function progress() {
    return {
      testProgress: clone(state.testProgress),
      buttons: clone(state.buttons),
      counts: {
        total: state.proxies.length,
        received: state.receivedCount,
        removed: state.removedCount,
        active: state.activeQueue.length,
        reserve: state.reserveQueue.length,
        quarantined: state.quarantinedQueue.length,
        invalid: state.proxies.filter(proxy => proxy.state === 'failed').length,
        assignedGroups: state.groups.length,
        usernamesAssigned: state.groups.reduce((sum, group) => sum + group.usernames.length, 0)
      },
      running: state.running,
      autoSetup: clone(state.autoSetup),
      activeQueue: state.activeQueue.slice(0, 30).map(getProxy).filter(Boolean).map(proxySnapshot),
      reserveQueue: state.reserveQueue.slice(0, 30).map(getProxy).filter(Boolean).map(proxySnapshot),
      groups: clone(state.groups),
      lastError: state.lastError,
      updatedAt: state.updatedAt
    };
  }

  function updateSettings(input = {}) {
    if (operationPromise || cyclePromise || reserveCyclePromise) {
      throw new Error('Wait for Proxy Pool operations and health checks to finish before changing settings');
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Proxy Pool settings must be an object');
    const targetInput = input.target || state.settings.target;
    const target = parseServerEndpoint(
      String(targetInput.host || '').trim() + ':' + String(targetInput.port === undefined ? 25565 : targetInput.port)
    );
    const version = String(targetInput.version || '1.20.4').trim();
    if (!/^\d{1,2}\.\d{1,2}(?:\.\d{1,2})?$/u.test(version)) throw new TypeError('Minecraft test version must look like 1.20.4');
    if (!authorizeTarget(target.host, target.port)) throw new Error('The Proxy Pool test target must be included in the dashboard authorized-server list');
    const maxPingMs = input.maxPingMs === undefined ? state.settings.maxPingMs : Number(input.maxPingMs);
    const workers = input.workers === undefined ? state.settings.workers : Number(input.workers);
    const intervalMs = input.intervalMs === undefined ? state.settings.intervalMs : Number(input.intervalMs);
    const failureLimit = input.failureLimit === undefined ? state.settings.failureLimit : Number(input.failureLimit);
    const timeoutMs = input.timeoutMs === undefined ? state.settings.timeoutMs : Number(input.timeoutMs);
    const qualitySamples = input.qualitySamples === undefined ? state.settings.qualitySamples : Number(input.qualitySamples);
    if (!Number.isInteger(maxPingMs) || maxPingMs < 1 || maxPingMs > MAX_PROXY_PING_MS) throw new RangeError('Maximum ping must be between 1 and 5000 ms');
    if (!Number.isInteger(workers) || workers < 1 || workers > PROXY_TEST_BATCH_SIZE) throw new RangeError('Proxy test workers must be between 1 and 1000');
    if (!Number.isInteger(intervalMs) || intervalMs < 5000 || intervalMs > 60000) throw new RangeError('Auto Setup interval must be between 5 and 60 seconds');
    if (!Number.isInteger(failureLimit) || failureLimit < 1 || failureLimit > 10) throw new RangeError('Failure threshold must be between 1 and 10');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 30000) throw new RangeError('Proxy timeout must be between 500 and 30000 ms');
    if (!Number.isInteger(qualitySamples) || qualitySamples < 1 || qualitySamples > 7) throw new RangeError('Quality samples must be between 1 and 7');
    const sourceInput = input.sources === undefined ? state.sources : input.sources;
    const sources = normalizeSourceList(sourceInput);
    state.settings = {
      target: { host: target.host, port: target.port, version },
      maxPingMs, workers, intervalMs, failureLimit, timeoutMs, qualitySamples
    };
    state.sources = sources;
    persist();
    if (state.autoSetup.enabled) {
      stopAutoTimer();
      startAutoTimer();
    }
    return status();
  }

  async function pull() {
    if (operationPromise || cyclePromise || reserveCyclePromise) throw new Error('Wait for Proxy Pool operations and health checks to finish before pulling sources');
    if (!state.sources.length) throw new Error('Add at least one GitHub repository or raw proxy-list URL first');
    state.buttons.pull = 'running';
    state.lastError = null;
    operationPromise = (async () => {
      await persistAsync();
      const unique = new Map();
      const failures = [];
      state.sourceFiles = [];
      let reachedProxyLimit = false;
      for (const source of state.sources) {
        if (reachedProxyLimit) break;
        try {
          const files = await fetchRepositoryProxyFiles(source, fetchImpl);
          for (const file of files) {
            state.sourceFiles.push(await cacheSourceFile(source, file));
            const candidates = parseProxyCandidates(file.text, file.url || source);
            for (const item of candidates) {
              if (!unique.has(item.url)) unique.set(item.url, item);
              if (unique.size >= MAX_PROXY_COUNT) {
                reachedProxyLimit = true;
                break;
              }
            }
            if (reachedProxyLimit) break;
          }
        } catch (error) {
          failures.push(source + ': ' + String(error && error.message || error).slice(0, 180));
        }
      }
      if (reachedProxyLimit) {
        failures.push('The 10,000 unique proxy inventory limit was reached; remaining source files were skipped.');
      }
      const existing = new Map(state.proxies.map(proxy => [proxy.url || proxy.endpoint, proxy]));
      state.proxies = [...unique.values()].map(item => {
        const parsed = parseProxyUrl(item.url);
        const old = existing.get(item.url);
        return old ? { ...old, source: item.source } : {
          id: 'proxy-' + crypto.createHash('sha256').update(item.url).digest('hex').slice(0, 14),
          url: item.url,
          endpoint: parsed.host + ':' + parsed.port,
          protocol: parsed.protocol,
          source: item.source,
          state: 'untested',
          pingMs: null,
          avgPingMs: null,
          jitterMs: null,
          lossRate: null,
          qualityScore: null,
          successfulSamples: null,
          qualitySamples: null,
          connectMs: null,
          consecutiveFailures: 0,
          checks: 0,
          lastCheckedAt: null,
          lastError: null,
          loginProbe: null
        };
      });
      rebuildProxyIndex();
      state.receivedCount = state.proxies.length;
      state.removedCount = 0;
      state.activeQueue = [];
      state.reserveQueue = [];
      state.quarantinedQueue = [];
      state.groups = [];
      state.running = false;
      state.lastError = failures.length ? failures.join('\n').slice(0, 1200) : null;
      state.buttons.pull = 'complete';
      await persistAsync();
      return { found: state.proxies.length, sources: state.sources.length, failures };
    })();
    try { return await operationPromise; }
    catch (error) {
      state.buttons.pull = 'failed';
      state.lastError = String(error && error.message || error);
      await persistAsync();
      throw error;
    } finally { operationPromise = null; }
  }

  async function performTest(proxy, target, loginProbe, testUsername) {
    const started = Date.now();
    if (!/^player_\d{4}$/u.test(String(testUsername || ''))) {
      return { ok: false, error: 'A unique four-digit probe username is required' };
    }

    const sampleCount = Math.max(1, Math.min(7, Number(state.settings.qualitySamples) || 3));
    const samples = [];
    const errors = [];
    for (let index = 0; index < sampleCount; index += 1) {
      try {
        const statusResult = probe
          ? await probe(proxy.url, target, state.settings, {
            login: false, username: testUsername, sample: index + 1, sampleCount
          })
          : await minecraftStatusProbe(proxy.url, target, state.settings);
        if (!statusResult || statusResult.ok !== true) {
          throw new Error(statusResult && statusResult.error || 'Proxy could not reach the Minecraft status endpoint');
        }
        const connectMs = Number(statusResult.connectMs);
        const pingMs = Number(statusResult.pingMs);
        if (!Number.isFinite(connectMs) || connectMs < 0 || !Number.isFinite(pingMs) || pingMs < 0) {
          throw new Error('Proxy returned invalid timing measurements');
        }
        samples.push({ connectMs, pingMs });
      } catch (error) {
        errors.push(String(error && error.message || error).slice(0, 140));
      }
    }

    const successfulSamples = samples.length;
    const requiredSamples = Math.max(1, Math.ceil(sampleCount * 2 / 3));
    const pings = samples.map(sample => sample.pingMs).sort((a, b) => a - b);
    const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    const median = values => {
      if (!values.length) return null;
      const middle = Math.floor(values.length / 2);
      return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
    };
    const avgPingMs = mean(pings);
    const pingMs = median(pings);
    const connectMs = mean(samples.map(sample => sample.connectMs));
    const jitterMs = pings.length
      ? Math.sqrt(pings.reduce((sum, value) => sum + Math.pow(value - avgPingMs, 2), 0) / pings.length)
      : null;
    const lossRate = ((sampleCount - successfulSamples) / sampleCount) * 100;
    const latencyFactor = pingMs === null ? 0 : Math.exp(-pingMs / Math.max(250, state.settings.maxPingMs));
    const jitterFactor = jitterMs === null ? 0 : Math.exp(-jitterMs / Math.max(100, (pingMs || 0) + 50));
    const qualityScore = Math.round(100 * (successfulSamples / sampleCount) * latencyFactor * jitterFactor);

    let login = { state: 'not_requested', detail: 'Login probe was not requested' };
    if (loginProbe && successfulSamples > 0) {
      try {
        const loginResult = probe
          ? await probe(proxy.url, target, state.settings, { login: true, username: testUsername })
          : await minecraftLoginProbe(proxy.url, target, state.settings, testUsername);
        const candidate = loginResult && (loginResult.loginProbe || loginResult);
        if (!loginResult || loginResult.ok === false) {
          login = { state: 'probe_failed', detail: String(loginResult && loginResult.error || 'Login-stage probe failed').slice(0, 180) };
        } else if (candidate && ['accepted', 'online_mode_auth_required'].includes(candidate.state)) {
          login = candidate;
        } else {
          login = {
            state: 'rejected',
            detail: String(candidate && (candidate.detail || candidate.error) || 'Server rejected the generated probe identity').slice(0, 180)
          };
        }
      } catch (error) {
        // Login-stage policy/whitelist rejections do not invalidate a working proxy tunnel.
        login = { state: 'probe_failed', detail: String(error && error.message || error).slice(0, 180) };
      }
    }

    let error = null;
    if (successfulSamples < requiredSamples) {
      error = 'Status stability too low: ' + successfulSamples + '/' + sampleCount +
        ' successful samples. ' + (errors[0] || 'Proxy connection was intermittent');
    } else if (pingMs > state.settings.maxPingMs) {
      error = 'Median status ping ' + Math.round(pingMs) + ' ms exceeds the ' + state.settings.maxPingMs + ' ms limit';
    }
    return {
      ok: !error,
      username: testUsername,
      connectMs,
      pingMs,
      avgPingMs,
      jitterMs,
      lossRate,
      qualityScore,
      successfulSamples,
      qualitySamples: sampleCount,
      loginProbe: login,
      error,
      durationMs: Date.now() - started
    };
  }

  async function test() {
    if (operationPromise || cyclePromise || reserveCyclePromise) throw new Error('Wait for Proxy Pool operations and health checks to finish before testing proxies');
    if (!state.proxies.length) throw new Error('Pull proxy repositories before running tests');
    const target = getTarget();
    const total = state.proxies.length;
    const usernameAllocator = createProbeUsernameAllocator(total);
    const batchCount = Math.ceil(total / PROXY_CHECK_BATCH_SIZE);
    state.buttons.test = 'running';
    state.testProgress = {
      stage: 'running', completed: 0, total, batch: 0, batches: batchCount,
      batchSize: PROXY_CHECK_BATCH_SIZE, startedAt: new Date().toISOString(), finishedAt: null
    };
    state.lastError = null;
    operationPromise = (async () => {
      await persistAsync();
      const results = [];
      const batchResults = await runBatched(state.proxies, {
        batchSize: PROXY_CHECK_BATCH_SIZE, idleMs: proxyCheckIdleMs,
        concurrency: Math.min(proxyCheckConcurrency, state.settings.workers),
        onProgress: p => { state.testProgress.batch = p.batch; state.testProgress.completed = p.completed; }
      }, async proxy => {
        proxy.state = 'testing';
        const username = usernameAllocator.next();
        // Status-only probe: no synthetic Minecraft login attempts.
        const result = await performTest(proxy, target, false, username);
        proxy.checks = Number(proxy.checks || 0) + 1;
        proxy.lastCheckedAt = new Date().toISOString();
        proxy.connectMs = Number.isFinite(result.connectMs) ? result.connectMs : null;
        proxy.pingMs = Number.isFinite(result.pingMs) ? result.pingMs : null;
        proxy.avgPingMs = Number.isFinite(result.avgPingMs) ? result.avgPingMs : null;
        proxy.jitterMs = Number.isFinite(result.jitterMs) ? result.jitterMs : null;
        proxy.lossRate = Number.isFinite(result.lossRate) ? result.lossRate : null;
        proxy.qualityScore = Number.isFinite(result.qualityScore) ? result.qualityScore : null;
        proxy.successfulSamples = Number.isFinite(result.successfulSamples) ? result.successfulSamples : null;
        proxy.qualitySamples = Number.isFinite(result.qualitySamples) ? result.qualitySamples : null;
        proxy.lastError = result.ok ? null : result.error;
        proxy.loginProbe = result.loginProbe || null;
        proxy.probeUsername = username;
        proxy.consecutiveFailures = result.ok ? 0 : Number(proxy.consecutiveFailures || 0) + 1;
        proxy.state = result.ok ? 'healthy' : 'failed';
        return { id: proxy.id, ...result };
      });
      results.push(...batchResults);
      await persistAsync();
      const healthy = state.proxies.filter(proxy => proxy.state === 'healthy')
        .sort((a, b) => (b.qualityScore || 0) - (a.qualityScore || 0) ||
          a.pingMs - b.pingMs || a.connectMs - b.connectMs);
      const activeCount = Math.ceil(healthy.length / 2);
      state.activeQueue = healthy.slice(0, activeCount).map(proxy => proxy.id);
      state.reserveQueue = healthy.slice(activeCount).map(proxy => proxy.id);
      state.quarantinedQueue = state.proxies.filter(proxy => proxy.state !== 'healthy').map(proxy => proxy.id);
      state.groups = [];
      state.running = false;
      state.buttons.test = 'complete';
      state.testProgress = {
        ...state.testProgress, stage: 'complete', completed: results.length, finishedAt: new Date().toISOString()
      };
      state.lastError = null;
      await persistAsync();
      return {
        tested: results.length, accepted: healthy.length, rejected: results.length - healthy.length,
        active: state.activeQueue.length, reserve: state.reserveQueue.length,
        batches: batchCount, batchSize: PROXY_CHECK_BATCH_SIZE, uniqueUsernames: usernameAllocator.allocated,
        results
      };
    })();
    try { return await operationPromise; }
    catch (error) {
      state.buttons.test = 'failed';
      state.testProgress = {
        ...state.testProgress, stage: 'failed',
        error: String(error && error.message || error), finishedAt: new Date().toISOString()
      };
      state.lastError = String(error && error.message || error);
      await persistAsync();
      throw error;
    } finally { operationPromise = null; }
  }

  async function applyCurrentGroups() {
    const assignments = state.groups.map(group => {
      const proxyIds = Array.isArray(group.proxyIds) ? group.proxyIds.slice(0, 2) : [group.proxyId];
      const proxyUrls = proxyIds.map(id => id && getProxy(id) ? getProxy(id).url : null);
      return {
        id: group.id,
        proxyId: proxyIds[0] || null,
        proxyIds,
        usernames: [...group.usernames],
        members: Array.isArray(group.members) ? clone(group.members) : [],
        proxyUrl: proxyUrls[0] || null,
        proxyUrls
      };
    });
    await onAssignments(assignments, { clear: !state.running });
  }

  async function start() {
    if (operationPromise || cyclePromise || reserveCyclePromise) {
      throw new Error('Wait for Proxy Pool operations and health checks to finish before starting assignments');
    }
    if (state.running) return status();
    const members = botSessions().filter(bot => bot && !bot.primary && bot.config && bot.username)
      .map(bot => ({ id: bot.id, username: String(bot.username), config: bot.config }));
    if (!members.length) throw new Error('Add bot sessions in Bot Sessions before starting Proxy Pool');
    const target = getTarget();
    const targetKey = target.host.toLowerCase() + ':' + target.port;
    const mismatched = members.filter(member =>
      String(member.config.host || '').toLowerCase() + ':' + Number(member.config.port) !== targetKey
    );
    if (mismatched.length) {
      throw new Error('All Bot Fleet sessions must target ' + targetKey +
        ', because Proxy Pool tested each endpoint against that one server. Mismatched sessions: ' +
        mismatched.map(member => member.username + '@' + member.config.host + ':' + member.config.port).join(', '));
    }
    const requiredProxyCount = members.length * 2;
    if (state.activeQueue.length < requiredProxyCount) {
      throw new Error('Not enough active proxies: ' + requiredProxyCount + ' unique healthy proxies are required for ' + members.length + ' bot sessions (two per bot)');
    }
    const used = new Set();
    let nextActiveProxy = 0;
    const assignments = members.map((member, index) => {
      const proxyIds = [];
      while (proxyIds.length < 2 && nextActiveProxy < state.activeQueue.length) {
        const proxyId = state.activeQueue[nextActiveProxy++];
        const proxy = getProxy(proxyId);
        const endpointKey = proxy ? String(proxy.endpoint || (proxy.protocol + '://' + proxy.url)).toLowerCase() : '';
        if (!proxyId || !proxy || proxy.state !== 'healthy' || !endpointKey || used.has(endpointKey)) continue;
        used.add(endpointKey);
        proxyIds.push(proxyId);
      }
      if (proxyIds.length !== 2) {
        throw new Error('Proxy Pool needs two distinct healthy proxy endpoints for every bot; only ' + used.size + ' unique endpoints are available');
      }
      return {
        id: 'bot-' + member.id,
        proxyId: proxyIds[0],
        proxyIds,
        usernames: [member.username],
        members: [{
          id: member.id,
          username: member.username,
          host: member.config.host,
          port: member.config.port
        }]
      };
    });
    state.buttons.start = 'running';
    state.lastError = null;
    operationPromise = (async () => {
      await persistAsync();
      state.groups = assignments;
      state.running = true;
      await applyCurrentGroups();
      state.buttons.start = 'ready';
      await persistAsync();
      return status();
    })();
    try { return await operationPromise; }
    catch (error) {
      state.groups = [];
      state.running = false;
      state.buttons.start = 'failed';
      state.lastError = String(error && error.message || error);
      await persistAsync();
      throw error;
    } finally { operationPromise = null; }
  }

  async function reapplyAssignments() {
    if (!state.running) return status();
    const validProxyPairs = state.groups.length > 0 && state.groups.every(group => {
      const ids = Array.isArray(group.proxyIds) ? group.proxyIds : [];
      return ids.length === 2 && ids.every(id => {
        const proxy = getProxy(id);
        return proxy && proxy.state === 'healthy';
      });
    });
    const memberKey = member => String(member.host || '').toLowerCase() + ':' + Number(member.port) + '\u0000' + String(member.username || '').toLowerCase();
    const assignedMembers = state.groups.flatMap(group => Array.isArray(group.members) ? group.members : []);
    const currentMembers = botSessions().filter(bot => bot && !bot.primary && bot.config && bot.username);
    const assignedMemberKeys = new Set(assignedMembers.map(memberKey));
    const currentMemberKeys = new Set(currentMembers.map(bot => memberKey({
      username: bot.username, host: bot.config.host, port: bot.config.port
    })));
    const validAssignments = validProxyPairs && currentMemberKeys.size === assignedMemberKeys.size &&
      [...currentMemberKeys].every(key => assignedMemberKeys.has(key));
    if (!validAssignments) {
      state.running = false;
      state.groups = [];
      state.buttons.start = 'idle';
      state.lastError = 'Saved worker assignments were incomplete or unhealthy; run Start assignments to allocate a fresh pair from Proxy Pool.';
      await persistAsync();
      await onAssignments([], { clear: true });
      return status();
    }
    await applyCurrentGroups();
    return status();
  }

  async function stop() {
    if (operationPromise) throw new Error('Another Proxy Pool operation is already running');
    state.autoSetup.enabled = false;
    stopAutoTimer();
    const pendingCycles = [cyclePromise, reserveCyclePromise, autoHealthCyclePromise].filter(Boolean);
    if (pendingCycles.length) await Promise.allSettled(pendingCycles);
    state.running = false;
    state.groups = [];
    state.buttons.start = 'idle';
    await persistAsync();
    await onAssignments([], { clear: true });
    return status();
  }

  async function replaceFailedProxy(proxyId) {
    const activeIndex = state.activeQueue.indexOf(proxyId);
    if (activeIndex < 0) return false;
    const assignedProxyIds = new Set(state.groups.flatMap(group =>
      Array.isArray(group.proxyIds) ? group.proxyIds : [group.proxyId]
    ).filter(id => id && id !== proxyId));
    const assignedEndpointKeys = new Set([...assignedProxyIds].map(id => getProxy(id))
      .filter(Boolean).map(proxy => String(proxy.endpoint || '').toLowerCase()));
    const reserveIndex = state.reserveQueue.findIndex(id => {
      const candidate = getProxy(id);
      const endpointKey = candidate ? String(candidate.endpoint || '').toLowerCase() : '';
      return candidate && candidate.state === 'healthy' && endpointKey &&
        !assignedEndpointKeys.has(endpointKey) &&
        candidate.consecutiveFailures < state.settings.failureLimit;
    });
    state.activeQueue.splice(activeIndex, 1);
    if (reserveIndex >= 0) {
      const replacementId = state.reserveQueue.splice(reserveIndex, 1)[0];
      state.activeQueue.splice(activeIndex, 0, replacementId);
      const replacement = getProxy(replacementId);
      if (replacement) replacement.state = 'healthy';
      for (const group of state.groups) {
        const workerProxyIds = Array.isArray(group.proxyIds) ? group.proxyIds.slice(0, 2) : [group.proxyId];
        const workerIndex = workerProxyIds.indexOf(proxyId);
        if (workerIndex >= 0) {
          workerProxyIds[workerIndex] = replacementId;
          group.proxyIds = workerProxyIds;
          group.proxyId = workerProxyIds[0] || null;
        }
      }
    } else {
      for (const group of state.groups) {
        const workerProxyIds = Array.isArray(group.proxyIds) ? group.proxyIds.slice(0, 2) : [group.proxyId];
        const workerIndex = workerProxyIds.indexOf(proxyId);
        if (workerIndex >= 0) {
          workerProxyIds[workerIndex] = null;
          group.proxyIds = workerProxyIds;
          group.proxyId = workerProxyIds[0] || null;
        }
      }
    }
    // A queued proxy gets failureLimit consecutive chances. On the final failure,
    // delete it from inventory and every queue rather than retaining a dead entry.
    removeProxyFromInventory(proxyId);
    if (state.running) await applyCurrentGroups();
    return true;
  }

  async function runQueueHealthCheck(queueName) {
    const queue = queueName === 'active' ? state.activeQueue : state.reserveQueue;
    if (closed || operationPromise || !state.autoSetup.enabled || !state.proxies.length || !queue.length) return false;
    const target = getTarget();
    const monitored = [...new Set(queue)].map(getProxy).filter(Boolean);
    await runBatched(monitored, { batchSize: PROXY_CHECK_BATCH_SIZE, idleMs: proxyCheckIdleMs, concurrency: Math.min(proxyCheckConcurrency, state.settings.workers) }, async proxy => {
      proxy.state = 'testing';
      const result = probe
        ? await probe(proxy.url, target, state.settings, { login: false, health: true, queue: queueName })
        : await minecraftStatusProbe(proxy.url, target, state.settings);
      proxy.checks = Number(proxy.checks || 0) + 1;
      proxy.lastCheckedAt = new Date().toISOString();
      const ok = Boolean(result && result.ok === true &&
        Number.isFinite(result.pingMs) && result.pingMs <= state.settings.maxPingMs);
      if (ok) {
        proxy.state = 'healthy';
        proxy.pingMs = result.pingMs;
        proxy.connectMs = Number.isFinite(result.connectMs) ? result.connectMs : proxy.connectMs;
        proxy.consecutiveFailures = 0;
        proxy.lastError = null;
      } else {
        proxy.consecutiveFailures = Number(proxy.consecutiveFailures || 0) + 1;
        proxy.state = 'degraded';
        proxy.lastError = String(result && result.error ||
          (!result || !result.ok ? 'Proxy status check failed' : 'Ping exceeded configured threshold')).slice(0, 220);
      }
    });
    if (queueName === 'active') {
      const failedActive = state.activeQueue.filter(id => {
        const proxy = getProxy(id);
        return !proxy || proxy.consecutiveFailures >= state.settings.failureLimit;
      });
      for (const id of failedActive) await replaceFailedProxy(id);
    } else {
      const failedReserve = state.reserveQueue.filter(id => {
        const proxy = getProxy(id);
        return !proxy || proxy.consecutiveFailures >= state.settings.failureLimit;
      });
      for (const id of failedReserve) removeProxyFromInventory(id);
    }
    await persistAsync();
    return true;
  }

  async function healthCycle() {
    if (closed || operationPromise || !state.autoSetup.enabled) return false;
    if (cyclePromise) return cyclePromise;
    cyclePromise = runQueueHealthCheck('active').catch(async error => {
      state.lastError = String(error && error.message || error).slice(0, 500);
      await persistAsync();
      return false;
    }).finally(() => { cyclePromise = null; });
    return cyclePromise;
  }

  async function reserveHealthCycle() {
    if (closed || operationPromise || !state.autoSetup.enabled) return false;
    if (reserveCyclePromise) return reserveCyclePromise;
    reserveCyclePromise = runQueueHealthCheck('reserve').catch(async error => {
      state.lastError = String(error && error.message || error).slice(0, 500);
      await persistAsync();
      return false;
    }).finally(() => { reserveCyclePromise = null; });
    return reserveCyclePromise;
  }

  function stopAutoTimer() {
    if (activeTimer) clearInterval(activeTimer);
    if (reserveTimer) clearInterval(reserveTimer);
    activeTimer = null;
    reserveTimer = null;
  }

  function runAutoHealthCycle() {
    if (closed || !state.autoSetup.enabled) return Promise.resolve(false);
    if (autoHealthCyclePromise) return autoHealthCyclePromise;
    autoHealthCyclePromise = (async () => {
      // Check the main queue first. This leaves healthy reserves available for
      // immediate promotion before their own health check runs.
      await healthCycle();
      if (state.autoSetup.enabled) await reserveHealthCycle();
      return true;
    })().finally(() => { autoHealthCyclePromise = null; });
    return autoHealthCyclePromise;
  }

  function startAutoTimer() {
    if (closed || activeTimer || autoHealthCyclePromise) return;
    activeTimer = setInterval(() => { runAutoHealthCycle().catch(() => {}); }, state.settings.intervalMs);
    if (typeof activeTimer.unref === 'function') activeTimer.unref();
    runAutoHealthCycle().catch(() => {});
  }

  async function clearInvalid() {
    if (operationPromise) throw new Error('Wait for the current Proxy Pool operation to finish before clearing invalid proxies');
    const wasAutoSetupEnabled = state.autoSetup.enabled;
    if (wasAutoSetupEnabled) {
      stopAutoTimer();
      const pendingCycles = [cyclePromise, reserveCyclePromise, autoHealthCyclePromise].filter(Boolean);
      if (pendingCycles.length) await Promise.allSettled(pendingCycles);
    }

    try {
      const invalid = state.proxies.filter(proxy =>
        proxy.state === 'failed' || state.quarantinedQueue.includes(proxy.id)
      );
      const assigned = new Set(state.groups.flatMap(group =>
        Array.isArray(group.proxyIds) ? group.proxyIds : [group.proxyId]
      ).filter(Boolean));
      if (invalid.some(proxy => assigned.has(proxy.id))) {
        throw new Error('Stop Proxy Pool assignments before clearing an invalid proxy that is still assigned');
      }
      for (const proxy of invalid) removeProxyFromInventory(proxy.id);
      await persistAsync();
      return { removed: invalid.length, remaining: state.proxies.length };
    } finally {
      if (wasAutoSetupEnabled && !closed) startAutoTimer();
    }
  }

  async function clearAll() {
    if (operationPromise) throw new Error('Wait for the current Proxy Pool operation to finish before clearing the pool');
    if (state.running || state.autoSetup.enabled) await stop();
    const removed = state.proxies.length;
    for (const proxy of [...state.proxies]) removeProxyFromInventory(proxy.id);
    state.proxies = [];
    state.activeQueue = [];
    state.reserveQueue = [];
    state.quarantinedQueue = [];
    state.groups = [];
    state.running = false;
    state.buttons.test = 'idle';
    state.buttons.start = 'idle';
    state.testProgress = { ...defaultState().testProgress };
    rebuildProxyIndex();
    await persistAsync();
    return { removed, remaining: 0 };
  }

  async function setAutoSetup(enabled) {
    if (operationPromise) throw new Error('Wait for the current Proxy Pool operation to finish before changing Auto Setup');
    const nextEnabled = Boolean(enabled);
    state.autoSetup.enabled = nextEnabled;
    if (!nextEnabled) {
      stopAutoTimer();
      const pendingCycles = [cyclePromise, reserveCyclePromise, autoHealthCyclePromise].filter(Boolean);
      if (pendingCycles.length) await Promise.allSettled(pendingCycles);
    }
    await persistAsync();
    if (nextEnabled) startAutoTimer();
    else stopAutoTimer();
    return dashboardStatus();
  }

  function close() {
    closed = true;
    stopAutoTimer();
    return true;
  }

  if (state.autoSetup.enabled) startAutoTimer();

  return Object.freeze({
    status,
    dashboardStatus,
    listProxies,
    progress,
    updateSettings,
    pull,
    test,
    start,
    stop,
    reapplyAssignments,
    clearInvalid,
    clearAll,
    setAutoSetup,
    healthCycle,
    reserveHealthCycle,
    close,
    statePath
  });
}

module.exports = {
  MAX_SOURCE_COUNT,
  MAX_PROXY_COUNT,
  MAX_PROXY_PING_MS,
  PROXY_TEST_BATCH_SIZE,
  PROXY_CHECK_BATCH_SIZE,
  DEFAULT_PROXY_CHECK_IDLE_MS,
  PROBE_USERNAME_SPACE,
  DEFAULT_SETTINGS,
  defaultState,
  parseVarInt,
  encodeVarInt,
  encodeString,
  encodePacket,
  readFrame,
  createHandshake,
  createPingPacket,
  randomProbeUsername,
  createProbeUsernameAllocator,
  parseProxyCandidates,
  validateSourceUrl,
  normalizeSourceList,
  mapLimit,
  minecraftStatusProbe,
  minecraftLoginProbe,
  createProxyPool
};
