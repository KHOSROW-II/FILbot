'use strict';

const net = require('node:net');
const { domainToASCII } = require('node:url');

const DEFAULT_BYTES_PER_SECOND = 1024;
const REMOTE_MAX_BYTES_PER_SECOND = 2_000_000;
const LOCAL_MAX_BYTES_PER_SECOND = 20_000_000;
const MAX_BYTES_PER_SECOND = LOCAL_MAX_BYTES_PER_SECOND;
const MAX_PACKET_BYTES = 20_000_000;
const MAX_PACKET_BASE64_BYTES = Math.ceil(MAX_PACKET_BYTES / 3) * 4;
const REMOTE_MAX_PACKETS_PER_SECOND = 20;
const LOCAL_MAX_PACKETS_PER_SECOND = 1_000;
const MAX_PACKETS_PER_SECOND = LOCAL_MAX_PACKETS_PER_SECOND;
const DEFAULT_STREAM_DURATION_MS = 5_000;
const MIN_STREAM_DURATION_MS = 1_000;
const MAX_STREAM_DURATION_MS = 30_000;
const MAX_STREAM_RECONNECT_WAIT_MS = 120_000;
const RESUMABLE_STREAM_POLL_INTERVAL_MS = 100;
const DEFAULT_STREAM_TOTAL_PACKETS = 10;
const REMOTE_MAX_STREAM_TOTAL_PACKETS = 50;
const LOCAL_MAX_STREAM_TOTAL_PACKETS = 5_000;
const MAX_STREAM_TOTAL_PACKETS = LOCAL_MAX_STREAM_TOTAL_PACKETS;
const DEFAULT_STREAM_TOTAL_BYTES = 64 * 1024;
const REMOTE_MAX_STREAM_TOTAL_BYTES = 256 * 1024;
const LOCAL_MAX_STREAM_TOTAL_BYTES = 128 * 1024 * 1024;
const MAX_STREAM_TOTAL_BYTES = LOCAL_MAX_STREAM_TOTAL_BYTES;
const ALLOWED_PROTOCOL_STAGES = new Set(['auto', 'login', 'configuration', 'play']);

const TRUST_ALL_PACKET_LAB_TARGETS = '0.0.0.0';
const WILDCARD_TRUST_TOKENS = new Set([TRUST_ALL_PACKET_LAB_TARGETS, '::', '*']);
// Backwards-compatible export name; the value now means "trust every target".
const TRUSTED_PACKET_LAB_IP = TRUST_ALL_PACKET_LAB_TARGETS;

function inspectJson(value, depth = 0, counters = { nodes: 0 }) {
  counters.nodes += 1;
  if (counters.nodes > 512 || depth > 8) throw new TypeError('Packet payload is too complex');
  if (value === null || typeof value === 'boolean') return;
  if (typeof value === 'string') {
    if (Buffer.byteLength(value, 'utf8') > MAX_PACKET_BASE64_BYTES) throw new TypeError('Packet strings exceed the maximum encoded size for a 20 MB packet');
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Packet numbers must be finite');
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > 64) throw new TypeError('Packet arrays may contain at most 64 items');
    for (const item of value) inspectJson(item, depth + 1, counters);
    return;
  }
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError('Packet payload must contain only JSON values');
  }
  const entries = Object.entries(value);
  if (entries.length > 64) throw new TypeError('Packet objects may contain at most 64 fields');
  for (const [key, item] of entries) {
    if (!key || key.length > 64 || ['__proto__', 'prototype', 'constructor'].includes(key)) {
      throw new TypeError('Invalid packet field name');
    }
    inspectJson(item, depth + 1, counters);
  }
}

function estimatePacketValueBytes(value) {
  if (Buffer.isBuffer(value)) return value.length;
  if (Array.isArray(value)) {
    return 2 + value.reduce((total, item, index) =>
      total + (index ? 1 : 0) + estimatePacketValueBytes(item), 0);
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    return 2 + entries.reduce((total, [key, item], index) =>
      total + (index ? 1 : 0) + Buffer.byteLength(JSON.stringify(key), 'utf8') + 1 +
      estimatePacketValueBytes(item), 0);
  }
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function materializeBinaryFields(value) {
  if (Array.isArray(value)) return value.map(materializeBinaryFields);
  if (!value || typeof value !== 'object') return value;
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === '$bytesBase64') {
    const encoded = value.$bytesBase64;
    if (typeof encoded !== 'string' ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encoded)) {
      throw new TypeError('Binary packet fields must use canonical Base64 in $bytesBase64');
    }
    const decoded = Buffer.from(encoded, 'base64');
    if (decoded.length > MAX_PACKET_BYTES || decoded.toString('base64') !== encoded) {
      throw new RangeError('Decoded binary packet fields may not exceed 20000000 bytes');
    }
    return decoded;
  }
  const output = {};
  for (const [key, item] of Object.entries(value)) output[key] = materializeBinaryFields(item);
  return output;
}

function stripIpv6Zone(address) {
  const index = address.indexOf('%');
  return index > 0 ? address.slice(0, index) : address;
}

function normalizeTrustedHost(input) {
  let value = String(input === undefined || input === null ? '' : input).trim();
  if (!value || value.length > 300) return null;
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1).trim();
  if (!value) return null;
  const lower = value.toLowerCase();
  if (WILDCARD_TRUST_TOKENS.has(lower)) return lower;
  if (net.isIP(lower)) return lower;
  const zoneIndex = lower.indexOf('%');
  if (zoneIndex > 0) {
    const address = lower.slice(0, zoneIndex);
    if (net.isIP(address) === 6) return address + lower.slice(zoneIndex);
    return null;
  }
  if (/[\s/:?#@]/u.test(lower)) return null;
  const ascii = domainToASCII(lower.replace(/\.$/u, ''));
  if (!ascii || ascii.length > 253) return null;
  const labels = ascii.split('.');
  if (labels.some(label => !label || label.length > 63 ||
      !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(label))) return null;
  return ascii;
}

function parseTrustedPacketLabIps(env = process.env) {
  const raw = String(env.FILBOT_PACKET_LAB_TRUSTED_IPS || '').trim();
  if (!raw) return [];
  const entries = raw.split(',').map(value => value.trim());
  if (entries.some(value => !value)) {
    throw new TypeError('FILBOT_PACKET_LAB_TRUSTED_IPS contains an empty entry');
  }
  if (entries.some(value => WILDCARD_TRUST_TOKENS.has(value.toLowerCase()))) {
    return [TRUST_ALL_PACKET_LAB_TARGETS];
  }
  const normalized = entries.map(normalizeTrustedHost);
  if (normalized.some(value => !value)) {
    throw new TypeError('FILBOT_PACKET_LAB_TRUSTED_IPS accepts exact IPv4/IPv6 addresses and domain names only; no ports, URLs, CIDRs or wildcards (except 0.0.0.0, :: or * to trust everything)');
  }
  return [...new Set(normalized)];
}

function isTrustedPacketLabServer(server, env = process.env) {
  const value = typeof server === 'string' ? server.trim() : '';
  if (!value) return false;
  let host;
  let portText;
  if (value.startsWith('[')) {
    const closing = value.indexOf(']');
    if (closing < 0 || value[closing + 1] !== ':') return false;
    host = value.slice(1, closing);
    portText = value.slice(closing + 2);
    if (net.isIP(stripIpv6Zone(host)) !== 6) return false;
  } else {
    const separator = value.lastIndexOf(':');
    if (separator <= 0) return false;
    host = value.slice(0, separator);
    portText = value.slice(separator + 1);
    if (host.includes(':') && net.isIP(stripIpv6Zone(host)) !== 6) return false;
  }
  if (!/^\d{1,5}$/u.test(portText)) return false;
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  const normalizedHost = normalizeTrustedHost(host);
  if (!normalizedHost) return false;
  const trusted = parseTrustedPacketLabIps(env);
  return trusted.includes(TRUST_ALL_PACKET_LAB_TARGETS) || trusted.includes(normalizedHost);
}

// Backwards-compatible export name; matching is no longer limited to loopback.
const isTrustedLoopbackServer = isTrustedPacketLabServer;

function normalizePacketSpec(input = {}, options = {}) {
  const localTarget = options.isTrustedTarget === true || options.isLoopbackTarget === true;
  const resumeOnReconnect = input && input.resumeOnReconnect === true;
  if (resumeOnReconnect && !localTarget) {
    throw new RangeError('Reconnect-resilient streams require an explicitly trusted target');
  }
  const byteRateLimit = localTarget ? LOCAL_MAX_BYTES_PER_SECOND : REMOTE_MAX_BYTES_PER_SECOND;
  const packetRateLimit = localTarget ? LOCAL_MAX_PACKETS_PER_SECOND : REMOTE_MAX_PACKETS_PER_SECOND;
  const streamPacketLimit = localTarget ? LOCAL_MAX_STREAM_TOTAL_PACKETS : REMOTE_MAX_STREAM_TOTAL_PACKETS;
  const streamByteLimit = localTarget ? LOCAL_MAX_STREAM_TOTAL_BYTES : REMOTE_MAX_STREAM_TOTAL_BYTES;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Packet settings must be an object');
  }
  const name = String(input.name || '').trim();
  if (!/^[a-z][a-z0-9_]{0,63}$/u.test(name)) {
    throw new TypeError('Packet name must be a protocol identifier such as player_info_update');
  }
  const stage = input.stage === undefined || input.stage === '' ? 'auto' : String(input.stage).trim().toLowerCase();
  if (!ALLOWED_PROTOCOL_STAGES.has(stage)) throw new TypeError('Packet stage must be auto, login, configuration or play');
  if (['handshake', 'login_start', 'encryption_begin'].includes(name)) {
    throw new TypeError('Connection identity and handshake packets are managed by Mineflayer and cannot be overridden');
  }
  const payload = input.payload === undefined ? {} : input.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.getPrototypeOf(payload) !== Object.prototype) {
    throw new TypeError('Packet payload must be a JSON object');
  }
  inspectJson(payload);
  const bytesPerSecond = input.bytesPerSecond === undefined || input.bytesPerSecond === ''
    ? DEFAULT_BYTES_PER_SECOND : Number(input.bytesPerSecond);
  const packetsPerSecond = input.packetsPerSecond === undefined || input.packetsPerSecond === ''
    ? 1 : Number(input.packetsPerSecond);
  const durationMs = input.durationMs === undefined || input.durationMs === ''
    ? DEFAULT_STREAM_DURATION_MS : Number(input.durationMs);
  const maxTotalPackets = input.maxTotalPackets === undefined || input.maxTotalPackets === ''
    ? DEFAULT_STREAM_TOTAL_PACKETS : Number(input.maxTotalPackets);
  const maxTotalBytes = input.maxTotalBytes === undefined || input.maxTotalBytes === ''
    ? DEFAULT_STREAM_TOTAL_BYTES : Number(input.maxTotalBytes);
  if (!Number.isInteger(durationMs) || durationMs < MIN_STREAM_DURATION_MS || durationMs > MAX_STREAM_DURATION_MS) {
    throw new RangeError('Stream duration must be 1000–30000 milliseconds');
  }
  if (!Number.isInteger(maxTotalPackets) || maxTotalPackets < 1 || maxTotalPackets > streamPacketLimit) {
    throw new RangeError(localTarget
      ? 'A trusted-target stress stream may send 1–5000 total packets'
      : 'A remote stream may send 1–50 total packets');
  }
  if (!Number.isInteger(maxTotalBytes) || maxTotalBytes < 1024 || maxTotalBytes > streamByteLimit) {
    throw new RangeError(localTarget
      ? 'A trusted-target stress stream may send 1024–134217728 total bytes'
      : 'A remote stream may send 1024–262144 total bytes');
  }
  if (!Number.isInteger(bytesPerSecond) || bytesPerSecond < 128 || bytesPerSecond > byteRateLimit) {
    throw new RangeError(localTarget
      ? 'Trusted-target bandwidth must be 128–20000000 bytes per second'
      : 'Remote bandwidth is limited to 128–2000000 bytes per second; higher rates require an explicit trusted target');
  }
  if (!Number.isInteger(packetsPerSecond) || packetsPerSecond < 1 || packetsPerSecond > packetRateLimit) {
    throw new RangeError(localTarget
      ? 'Trusted-target packet rate must be 1–1000 packets per second'
      : 'Remote packet rate is limited to 1–20 packets per second; higher rates require an explicit trusted target');
  }
  const materializedPayload = {};
  for (const [key, value] of Object.entries(payload)) {
    materializedPayload[key] = materializeBinaryFields(value);
  }
  const estimatedBytes = estimatePacketValueBytes(materializedPayload) + Buffer.byteLength(name, 'utf8') + 8;
  if (estimatedBytes > MAX_PACKET_BYTES) {
    throw new RangeError('A custom packet may not exceed 20000000 estimated bytes');
  }
  if (estimatedBytes > bytesPerSecond) {
    throw new RangeError('The selected bytes-per-second limit is lower than one packet');
  }
  return {
    name, stage, payload: materializedPayload, bytesPerSecond, packetsPerSecond, estimatedBytes,
    durationMs, maxTotalPackets, maxTotalBytes, resumeOnReconnect,
    targetScope: localTarget ? 'trusted' : 'remote'
  };
}

class CustomPacketSender {
  constructor(options = {}) {
    this.getClient = typeof options.getClient === 'function' ? options.getClient : () => null;
    this.isReady = typeof options.isReady === 'function' ? options.isReady : () => false;
    this.getIdentity = typeof options.getIdentity === 'function' ? options.getIdentity : () => ({});
    this.isIdentitySubmitted = typeof options.isIdentitySubmitted === 'function' ? options.isIdentitySubmitted : () => false;
    this.env = options.env || process.env;
    this.trustedPacketLabIps = parseTrustedPacketLabIps(this.env);
    this.timer = null;
    this.durationTimer = null;
    this.spec = null;
    this.streamStartedAt = null;
    this.streamIdentity = null;
    this.streamAwaitingNewClient = null;
    this.streamState = 'idle';
    this.streamDurationRemainingMs = 0;
    this.streamDurationDeadlineAt = null;
    this.streamIntervalMs = 0;
    this.streamNextSendAt = 0;
    this.reconnectWaitMs = 0;
    this.reconnectPausedAt = null;
    this.streamBytes = 0;
    this.streamPackets = 0;
    this.lastStream = null;
    this.windowHistory = [];
    this.windowBytes = 0;
    this.windowPackets = 0;
    this.sentBytes = 0;
    this.sentPackets = 0;
    this.lastSentAt = null;
    this.lastError = null;
    this.packetFlows = [];
    this.nextPacketFlowId = 0;
    this.streamFlowId = null;
  }

  _recordRejectedPacket(action, input, error, previousFlowId) {
    const latest = this.packetFlows.at(-1);
    if (latest && latest.id > previousFlowId && latest.status === 'failed') {
      latest.action = action;
      return latest;
    }
    const now = new Date().toISOString();
    const flow = {
      id: ++this.nextPacketFlowId,
      packet: typeof (input && input.name) === 'string' && input.name.trim()
        ? input.name.trim().slice(0, 64)
        : '(invalid packet)',
      action,
      status: 'rejected',
      startedAt: now,
      updatedAt: now,
      events: [{
        stage: 'validation',
        label: 'Packet request rejected before protocol serialization',
        detail: String(error && error.message || error || 'Packet request rejected').slice(0, 180),
        status: 'failed',
        at: now
      }]
    };
    this.packetFlows.push(flow);
    if (this.packetFlows.length > 20) this.packetFlows.splice(0, this.packetFlows.length - 20);
    return flow;
  }

  _refreshWindow(now = Date.now()) {
    this.windowHistory = this.windowHistory.filter(sample => now - sample.at < 1000);
    this.windowBytes = this.windowHistory.reduce((total, sample) => total + sample.bytes, 0);
    this.windowPackets = this.windowHistory.length;
  }

  _canResumeCurrentStreamConnection(spec = this.spec) {
    if (!spec) return false;
    const client = this.getClient();
    if (this.streamAwaitingNewClient) {
      if (client === this.streamAwaitingNewClient) return false;
      this.streamAwaitingNewClient = null;
    }
    if (!client || client.ended === true || !this.isReady()) return false;
    const stage = String(client.state || '').toLowerCase();
    if (!['login', 'configuration', 'play'].includes(stage)) return false;
    if (spec.stage !== 'auto' && spec.stage !== stage) return false;
    const identity = this.getIdentity() || {};
    if (typeof identity.username !== 'string' || !identity.username.trim() ||
        typeof identity.server !== 'string' || !identity.server.trim()) return false;
    if (this.streamIdentity &&
        (identity.username !== this.streamIdentity.username || identity.server !== this.streamIdentity.server)) return false;
    const serverAdvancedPastLogin = stage === 'configuration' || stage === 'play';
    return this.isIdentitySubmitted() === true || serverAdvancedPastLogin;
  }

  _startResumableDurationTimer() {
    if (!this.spec || !this.spec.resumeOnReconnect || this.streamDurationRemainingMs <= 0) return;
    this.streamDurationDeadlineAt = Date.now() + this.streamDurationRemainingMs;
    this.durationTimer = setTimeout(() => this.stop('duration_limit_reached'), this.streamDurationRemainingMs);
    if (typeof this.durationTimer.unref === 'function') this.durationTimer.unref();
  }

  _pauseResumableStream() {
    if (!this.spec || !this.spec.resumeOnReconnect) return;
    const now = Date.now();
    if (this.streamState !== 'waiting_for_reconnect') {
      if (this.durationTimer) clearTimeout(this.durationTimer);
      this.durationTimer = null;
      if (this.streamDurationDeadlineAt !== null) {
        this.streamDurationRemainingMs = Math.max(0, this.streamDurationDeadlineAt - now);
      }
      this.streamDurationDeadlineAt = null;
      if (this.streamDurationRemainingMs <= 0) {
        this.stop('duration_limit_reached');
        return;
      }
      this.reconnectPausedAt = now;
      this.streamState = 'waiting_for_reconnect';
      this.lastError = 'Waiting for the Minecraft connection to become send-ready';
    }
    const waitingMs = this.reconnectWaitMs + (this.reconnectPausedAt === null ? 0 : now - this.reconnectPausedAt);
    if (waitingMs >= MAX_STREAM_RECONNECT_WAIT_MS) this.stop('reconnect_wait_limit_reached');
  }

  _resumeResumableStream() {
    if (!this.spec || !this.spec.resumeOnReconnect || this.streamState !== 'waiting_for_reconnect') return;
    const now = Date.now();
    this.reconnectWaitMs += this.reconnectPausedAt === null ? 0 : now - this.reconnectPausedAt;
    this.reconnectPausedAt = null;
    if (this.reconnectWaitMs >= MAX_STREAM_RECONNECT_WAIT_MS) {
      this.stop('reconnect_wait_limit_reached');
      return;
    }
    this.streamState = 'running';
    this.lastError = null;
    this.streamNextSendAt = now + this.streamIntervalMs;
    this._startResumableDurationTimer();
  }

  _tickResumableStream() {
    const spec = this.spec;
    if (!spec || !spec.resumeOnReconnect || !this.timer) return;
    const identity = this.getIdentity() || {};
    if (this.streamIdentity &&
        (identity.username !== this.streamIdentity.username || identity.server !== this.streamIdentity.server)) {
      this.stop('stream_identity_changed');
      return;
    }
    if (!this._canResumeCurrentStreamConnection(spec)) {
      this._pauseResumableStream();
      return;
    }
    if (this.streamState === 'waiting_for_reconnect') this._resumeResumableStream();
    if (!this.spec || !this.timer || Date.now() < this.streamNextSendAt) return;
    if (this.streamPackets >= spec.maxTotalPackets) {
      this.stop('packet_budget_reached');
      return;
    }
    if (this.streamBytes + spec.estimatedBytes > spec.maxTotalBytes) {
      this.stop('byte_budget_reached');
      return;
    }
    try {
      this._write(spec, true);
      this.streamNextSendAt = Date.now() + this.streamIntervalMs;
      if (this.streamPackets >= spec.maxTotalPackets) this.stop('packet_budget_reached');
      else if (this.streamBytes >= spec.maxTotalBytes) this.stop('byte_budget_reached');
    } catch (error) {
      this.lastError = String(error && error.message || 'Packet stream failed').slice(0, 200);
      if (!this._canResumeCurrentStreamConnection(spec) ||
          /(?:socket|connection).*(?:closed|ended|reset|destroyed)|(?:ECONNRESET|EPIPE|write after end|not connected)/iu.test(this.lastError)) {
        const failedClient = this.getClient();
        if (failedClient) this.streamAwaitingNewClient = failedClient;
        this._pauseResumableStream();
      } else if (/rate limit reached|bandwidth limit reached/iu.test(this.lastError)) {
        this.streamNextSendAt = Date.now() + RESUMABLE_STREAM_POLL_INTERVAL_MS;
      } else {
        this.stop('send_error');
      }
    }
  }

  _write(spec, stream = false) {
    const client = this.getClient();
    const actualStage = client && String(client.state || '').toLowerCase();
    if (!client || !this.isReady() || !['login', 'configuration', 'play'].includes(actualStage)) {
      throw new Error('The selected bot must have an active Minecraft TCP/login connection');
    }
    if (spec.stage !== 'auto' && spec.stage !== actualStage) {
      throw new Error('Packet stage mismatch: selected ' + spec.stage + ', current protocol state is ' + actualStage);
    }
    const serverAdvancedPastLogin = actualStage === 'configuration' || actualStage === 'play';
    const identitySubmitted = this.isIdentitySubmitted() === true || serverAdvancedPastLogin;
    if (!identitySubmitted) {
      throw new Error('Waiting for Mineflayer to submit the configured username/profile in login_start');
    }
    const identity = this.getIdentity() || {};
    if (typeof identity.username !== 'string' || !identity.username.trim() ||
        typeof identity.server !== 'string' || !identity.server.trim()) {
      throw new Error('Refusing an unattributed packet: bot username and target server identity are required');
    }
    if (stream) {
      if (this.streamPackets >= spec.maxTotalPackets) {
        throw new Error('Stream total-packet budget reached');
      }
      if (this.streamBytes + spec.estimatedBytes > spec.maxTotalBytes) {
        throw new Error('Stream total-byte budget would be exceeded');
      }
    }
    const now = Date.now();
    this._refreshWindow(now);
    if (this.windowPackets >= spec.packetsPerSecond) {
      throw new Error('Packet rate limit reached for the rolling one-second window');
    }
    if (this.windowBytes + spec.estimatedBytes > spec.bytesPerSecond) {
      throw new Error('Packet bandwidth limit reached for the rolling one-second window');
    }
    const flow = {
      id: ++this.nextPacketFlowId,
      packet: spec.name,
      action: stream ? 'stream' : 'send',
      status: 'processing',
      startedAt: new Date().toISOString(),
      events: []
    };
    this.packetFlows.push(flow);
    if (stream) this.streamFlowId = flow.id;
    if (this.packetFlows.length > 20) this.packetFlows.splice(0, this.packetFlows.length - 20);
    const addFlowEvent = (stage, label, detail, status = 'done') => {
      flow.events.push({ stage, label, detail: String(detail || '').slice(0, 180), status, at: new Date().toISOString() });
      if (flow.events.length > 16) flow.events.splice(0, flow.events.length - 16);
      flow.updatedAt = new Date().toISOString();
    };
    addFlowEvent('request', 'Request received by bot runtime',
      'Packet Lab accepted the request · estimated ' + spec.estimatedBytes + ' bytes · protocol stage ' + actualStage);
    const socket = client.socket || client._socket || (client.connection && client.connection.socket) || null;
    let originalSocketWrite = null;
    let socketWriteCount = 0;
    let socketCallbacks = 0;
    let writeError = null;
    let writePatchInstalled = false;
    let callFinished = false;
    const finishTransport = () => {
      if (!callFinished || socketWriteCount === 0 || socketCallbacks < socketWriteCount) return;
      if (flow.status === 'failed') return;
      if (writeError) {
        flow.status = 'failed';
        this.lastError = String(writeError.message || writeError).slice(0, 200);
        addFlowEvent('transport_failed', 'Local socket write failed', writeError.message || writeError, 'failed');
        if (stream && this.timer && this.spec === spec) {
          if (this.spec && this.spec.resumeOnReconnect) {
            this.streamAwaitingNewClient = client;
            this._pauseResumableStream();
          } else {
            this.stop('transport_error');
          }
        }
      } else {
        flow.status = 'local_write_complete';
        addFlowEvent('transport_complete', 'TCP write callback completed', 'The local socket completed its write callback; remote application receipt is not confirmed', 'done');
      }
    };
    if (socket && typeof socket.write === 'function') {
      originalSocketWrite = socket.write;
      const instrumentedWrite = function (chunk, encoding, callback) {
        socketWriteCount += 1;
        const index = socketWriteCount;
        addFlowEvent('tcp_write_' + index, 'TCP write queued', 'Encoded protocol data handed to the local socket (' + (Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk))) + ' bytes)', 'active');
        let actualEncoding = encoding;
        let actualCallback = callback;
        if (typeof actualEncoding === 'function') {
          actualCallback = actualEncoding;
          actualEncoding = undefined;
        }
        const wrappedCallback = error => {
          socketCallbacks += 1;
          if (error && !writeError) writeError = error;
          addFlowEvent('tcp_callback_' + index, error ? 'TCP write callback failed' : 'TCP write callback completed', error ? String(error.message || error) : 'Local socket accepted the encoded bytes', error ? 'failed' : 'done');
          finishTransport();
          if (typeof actualCallback === 'function') actualCallback.call(this, error);
        };
        let result;
        try {
          result = typeof actualEncoding === 'string'
            ? originalSocketWrite.call(this, chunk, actualEncoding, wrappedCallback)
            : originalSocketWrite.call(this, chunk, wrappedCallback);
        } catch (error) {
          socketCallbacks += 1;
          if (!writeError) writeError = error;
          addFlowEvent('tcp_throw_' + index, 'TCP socket write threw', error.message || error, 'failed');
          finishTransport();
          throw error;
        }
        if (result === false) addFlowEvent('tcp_backpressure_' + index, 'Socket backpressure', 'The write returned false; Node.js is applying backpressure', 'active');
        return result;
      };
      try {
        socket.write = instrumentedWrite;
        writePatchInstalled = socket.write === instrumentedWrite;
      } catch (_) {
        writePatchInstalled = false;
      }
    }
    addFlowEvent('protocol', 'Protocol serializer invoked', 'Mineflayer protocol client is serializing the packet', 'active');
    let socketReference;
    if (writePatchInstalled) socketReference = socket.write;
    try {
      // Mineflayer's protocol client performs packet lookup, field validation,
      // framing and encryption. Observe socket writes only during this call.
      client.write(spec.name, spec.payload);
      addFlowEvent('protocol_complete', 'Protocol serializer accepted packet', 'The client write call returned without a synchronous protocol error', 'done');
      if (!writePatchInstalled || socketWriteCount === 0) {
        flow.status = 'transport_unobserved';
        addFlowEvent('transport_unobserved', 'Transport details unavailable', 'No underlying socket write was observable from this protocol client instance', 'active');
      } else {
        flow.status = 'awaiting_local_write';
      }
    } catch (error) {
      flow.status = 'failed';
      addFlowEvent('failed', 'Packet serialization or socket write failed', error.message || error, 'failed');
      throw new Error('Protocol rejected packet: ' + String(error && error.message || 'invalid packet').slice(0, 180));
    } finally {
      callFinished = true;
      if (writePatchInstalled && socket.write === socketReference) {
        try { socket.write = originalSocketWrite; } catch (_) {}
      }
      finishTransport();
    }
    this.windowHistory.push({ at: now, bytes: spec.estimatedBytes });
    this.windowBytes += spec.estimatedBytes;
    this.windowPackets += 1;
    this.sentBytes += spec.estimatedBytes;
    this.sentPackets += 1;
    if (stream) {
      this.streamBytes += spec.estimatedBytes;
      this.streamPackets += 1;
    }
    this.lastSentAt = new Date(now).toISOString();
    this.lastError = null;
    return {
      packet: spec.name,
      protocolState: actualStage,
      username: identity.username,
      server: identity.server,
      identitySubmitted: true,
      identityState: serverAdvancedPastLogin ? 'server_advanced_past_login' : 'login_start_submitted',
      estimatedBytes: spec.estimatedBytes,
      bytesThisSecond: this.windowBytes,
      packetsThisSecond: this.windowPackets,
      flowId: flow.id
    };
  }

  sendOnce(input) {
    const previousFlowId = this.nextPacketFlowId;
    try {
      if (this.timer) throw new Error('Stop the active packet stream before sending a one-off packet');
      if (input && input.resumeOnReconnect === true) throw new Error('Reconnect-resilient mode is available for streams only');
      const identity = this.getIdentity() || {};
      const spec = normalizePacketSpec(input, { isTrustedTarget: isTrustedPacketLabServer(identity.server, this.env) });
      const result = this._write(spec);
      const flow = this.packetFlows.find(item => item.id === result.flowId);
      if (flow) flow.action = 'send';
      return result;
    } catch (error) {
      this._recordRejectedPacket('send', input, error, previousFlowId);
      throw error;
    }
  }

  start(input) {
    const previousFlowId = this.nextPacketFlowId;
    try {
      const identity = this.getIdentity() || {};
      const spec = normalizePacketSpec(input, { isTrustedTarget: isTrustedPacketLabServer(identity.server, this.env) });
      if (spec.estimatedBytes > spec.maxTotalBytes) {
        throw new RangeError('Packet is larger than this stream\'s total-byte budget');
      }
      this.stop('replaced');
      this.spec = spec;
      this.streamStartedAt = Date.now();
      this.streamIdentity = { username: identity.username, server: identity.server };
      this.streamAwaitingNewClient = null;
      this.streamBytes = 0;
      this.streamPackets = 0;
      this.lastError = null;
      this.streamState = 'running';
      this.reconnectWaitMs = 0;
      this.reconnectPausedAt = null;
      this.streamDurationRemainingMs = spec.durationMs;
      try {
        const result = this._write(spec, true);
        const flow = this.packetFlows.find(item => item.id === result.flowId);
        if (flow) flow.action = 'start';
      } catch (error) {
        this.stop('start_failed');
        throw error;
      }
      if (this.packetFlows.length && this.packetFlows[this.packetFlows.length - 1].status === 'failed') {
        this.stop('transport_error');
        return this.status();
      }
      if (this.streamPackets >= spec.maxTotalPackets || this.streamBytes >= spec.maxTotalBytes) {
        this.stop(this.streamPackets >= spec.maxTotalPackets ? 'packet_budget_reached' : 'byte_budget_reached');
        return this.status();
      }
      const intervalMs = Math.max(
        1000 / spec.packetsPerSecond,
        spec.estimatedBytes * 1000 / spec.bytesPerSecond
      );
      if (spec.resumeOnReconnect) {
        this.streamIntervalMs = intervalMs;
        this.streamNextSendAt = Date.now() + intervalMs;
        this._startResumableDurationTimer();
        this.timer = setInterval(() => this._tickResumableStream(), RESUMABLE_STREAM_POLL_INTERVAL_MS);
      } else {
        this.timer = setInterval(() => {
          if (this.streamPackets >= spec.maxTotalPackets) {
            this.stop('packet_budget_reached');
            return;
          }
          if (this.streamBytes + spec.estimatedBytes > spec.maxTotalBytes) {
            this.stop('byte_budget_reached');
            return;
          }
          try {
            this._write(spec, true);
            if (this.streamPackets >= spec.maxTotalPackets) this.stop('packet_budget_reached');
            else if (this.streamBytes >= spec.maxTotalBytes) this.stop('byte_budget_reached');
          } catch (error) {
            this.lastError = String(error && error.message || 'Packet stream failed').slice(0, 200);
            if (!this.isReady() || !/rate limit reached|bandwidth limit reached/iu.test(this.lastError)) this.stop('send_error');
          }
        }, Math.ceil(intervalMs));
        this.durationTimer = setTimeout(() => this.stop('duration_limit_reached'), spec.durationMs);
        if (typeof this.durationTimer.unref === 'function') this.durationTimer.unref();
      }
      if (typeof this.timer.unref === 'function') this.timer.unref();
      return this.status();
    } catch (error) {
      this._recordRejectedPacket('start', input, error, previousFlowId);
      throw error;
    }
  }

  stop(reason = 'operator_stopped') {
    const wasRunning = Boolean(this.timer || this.durationTimer);
    const previousSpec = this.spec;
    if (this.timer) clearInterval(this.timer);
    if (this.durationTimer) clearTimeout(this.durationTimer);
    this.timer = null;
    this.durationTimer = null;
    if (previousSpec && this.streamStartedAt !== null) {
      const now = Date.now();
      const elapsedMs = previousSpec.resumeOnReconnect
        ? previousSpec.durationMs - (this.streamState === 'waiting_for_reconnect'
          ? this.streamDurationRemainingMs
          : Math.max(0, this.streamDurationDeadlineAt === null ? this.streamDurationRemainingMs : this.streamDurationDeadlineAt - now))
        : now - this.streamStartedAt;
      const totalReconnectWaitMs = this.reconnectWaitMs +
        (this.reconnectPausedAt === null ? 0 : now - this.reconnectPausedAt);
      this.lastStream = {
        packet: previousSpec.name,
        requestedStage: previousSpec.stage,
        startedAt: new Date(this.streamStartedAt).toISOString(),
        stoppedAt: new Date(now).toISOString(),
        elapsedMs: Math.max(0, elapsedMs),
        wallElapsedMs: now - this.streamStartedAt,
        resumeOnReconnect: previousSpec.resumeOnReconnect === true,
        reconnectWaitMs: totalReconnectWaitMs,
        sentPackets: this.streamPackets,
        sentBytes: this.streamBytes,
        maxTotalPackets: previousSpec.maxTotalPackets,
        maxTotalBytes: previousSpec.maxTotalBytes,
        durationLimitMs: previousSpec.durationMs,
        stopReason: reason
      };
      const streamFlow = this.packetFlows.find(flow => flow.id === this.streamFlowId);
      if (streamFlow) {
        const failed = ['start_failed', 'transport_error', 'send_error', 'reconnect_wait_limit_reached', 'stream_identity_changed'].includes(reason);
        const at = new Date(now).toISOString();
        streamFlow.events.push({
          stage: 'stream_stop',
          label: 'Packet stream stopped',
          detail: reason + ' · sent ' + this.streamPackets + '/' + previousSpec.maxTotalPackets +
            ' packets · ' + this.streamBytes + '/' + previousSpec.maxTotalBytes + ' bytes',
          status: failed ? 'failed' : 'done',
          at
        });
        if (streamFlow.events.length > 16) streamFlow.events.splice(0, streamFlow.events.length - 16);
        streamFlow.status = failed ? 'failed' : 'stream_stopped';
        streamFlow.updatedAt = at;
      }
    }
    this.streamFlowId = null;
    this.spec = null;
    this.streamStartedAt = null;
    this.streamIdentity = null;
    this.streamAwaitingNewClient = null;
    this.streamState = 'idle';
    this.streamDurationRemainingMs = 0;
    this.streamDurationDeadlineAt = null;
    this.streamIntervalMs = 0;
    this.streamNextSendAt = 0;
    this.reconnectWaitMs = 0;
    this.reconnectPausedAt = null;
    return { stopped: true, wasRunning, stopReason: reason };
  }

  status() {
    this._refreshWindow();
    const client = this.getClient();
    const protocolState = client ? String(client.state || '').toLowerCase() : 'disconnected';
    const serverAdvancedPastLogin = protocolState === 'configuration' || protocolState === 'play';
    const identitySubmitted = this.isIdentitySubmitted() === true || serverAdvancedPastLogin;
    const identity = this.getIdentity() || {};
    const identityAvailable = typeof identity.username === 'string' && Boolean(identity.username.trim()) &&
      typeof identity.server === 'string' && Boolean(identity.server.trim());
    const trustedTarget = isTrustedPacketLabServer(identity.server, this.env);
    const activeElapsedMs = this.spec && this.spec.resumeOnReconnect
      ? this.spec.durationMs - (this.streamState === 'waiting_for_reconnect'
        ? this.streamDurationRemainingMs
        : Math.max(0, this.streamDurationDeadlineAt === null ? this.streamDurationRemainingMs : this.streamDurationDeadlineAt - Date.now()))
      : this.streamStartedAt === null ? 0 : Date.now() - this.streamStartedAt;
    const currentReconnectWaitMs = this.reconnectWaitMs +
      (this.reconnectPausedAt === null ? 0 : Date.now() - this.reconnectPausedAt);
    const stream = this.spec ? {
      running: Boolean(this.timer || this.durationTimer),
      state: this.streamState,
      paused: this.streamState === 'waiting_for_reconnect',
      elapsedMs: Math.max(0, activeElapsedMs),
      wallElapsedMs: this.streamStartedAt === null ? 0 : Date.now() - this.streamStartedAt,
      resumeOnReconnect: this.spec.resumeOnReconnect === true,
      reconnectWaitMs: currentReconnectWaitMs,
      maxReconnectWaitMs: this.spec.resumeOnReconnect ? MAX_STREAM_RECONNECT_WAIT_MS : 0,
      durationLimitMs: this.spec.durationMs,
      sentPackets: this.streamPackets,
      maxTotalPackets: this.spec.maxTotalPackets,
      sentBytes: this.streamBytes,
      maxTotalBytes: this.spec.maxTotalBytes
    } : this.lastStream;
    return {
      running: Boolean(this.timer || this.durationTimer),
      connection: {
        tcpConnected: Boolean(client && this.isReady()),
        protocolState,
        canSend: Boolean(client && this.isReady() && ['login', 'configuration', 'play'].includes(protocolState) && identitySubmitted && identityAvailable),
        identitySubmitted,
        serverAdvancedPastLogin
      },
      identity: {
        username: identity.username || null,
        server: identity.server || null,
        submitted: identitySubmitted,
        state: serverAdvancedPastLogin ? 'server_advanced_past_login' : identitySubmitted ? 'login_start_submitted' : 'waiting_for_login_start'
      },
      packet: this.spec ? this.spec.name : null,
      stage: this.spec ? this.spec.stage : null,
      username: identity.username || null,
      server: identity.server || null,
      targetScope: trustedTarget ? 'trusted' : 'remote',
      maxBytesPerSecond: trustedTarget ? LOCAL_MAX_BYTES_PER_SECOND : REMOTE_MAX_BYTES_PER_SECOND,
      maxPacketsPerSecond: trustedTarget ? LOCAL_MAX_PACKETS_PER_SECOND : REMOTE_MAX_PACKETS_PER_SECOND,
      bytesPerSecond: this.spec ? this.spec.bytesPerSecond : null,
      packetsPerSecond: this.spec ? this.spec.packetsPerSecond : null,
      stream,
      lastStream: this.lastStream,
      sentBytes: this.sentBytes,
      sentPackets: this.sentPackets,
      bytesThisSecond: this.windowBytes,
      packetsThisSecond: this.windowPackets,
      lastSentAt: this.lastSentAt,
      lastError: this.lastError,
      packetFlows: this.packetFlows.slice(-20).map(flow => ({
        id: flow.id, packet: flow.packet, action: flow.action || null, status: flow.status,
        startedAt: flow.startedAt, updatedAt: flow.updatedAt,
        events: flow.events.map(event => ({ ...event }))
      }))
    };
  }

  close() {
    return this.stop();
  }
}

module.exports = {
  DEFAULT_BYTES_PER_SECOND,
  REMOTE_MAX_BYTES_PER_SECOND,
  LOCAL_MAX_BYTES_PER_SECOND,
  MAX_BYTES_PER_SECOND,
  MAX_PACKET_BYTES,
  REMOTE_MAX_PACKETS_PER_SECOND,
  LOCAL_MAX_PACKETS_PER_SECOND,
  MAX_PACKETS_PER_SECOND,
  DEFAULT_STREAM_DURATION_MS,
  MIN_STREAM_DURATION_MS,
  MAX_STREAM_DURATION_MS,
  MAX_STREAM_RECONNECT_WAIT_MS,
  DEFAULT_STREAM_TOTAL_PACKETS,
  REMOTE_MAX_STREAM_TOTAL_PACKETS,
  LOCAL_MAX_STREAM_TOTAL_PACKETS,
  MAX_STREAM_TOTAL_PACKETS,
  DEFAULT_STREAM_TOTAL_BYTES,
  REMOTE_MAX_STREAM_TOTAL_BYTES,
  LOCAL_MAX_STREAM_TOTAL_BYTES,
  MAX_STREAM_TOTAL_BYTES,
  TRUSTED_PACKET_LAB_IP,
  TRUST_ALL_PACKET_LAB_TARGETS,
  WILDCARD_TRUST_TOKENS,
  parseTrustedPacketLabIps,
  normalizeTrustedHost,
  isTrustedPacketLabServer,
  isTrustedLoopbackServer,
  ALLOWED_PROTOCOL_STAGES,
  inspectJson,
  materializeBinaryFields,
  normalizePacketSpec,
  CustomPacketSender
};
