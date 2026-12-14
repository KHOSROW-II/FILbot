'use strict';

const net = require('node:net');
const { domainToASCII } = require('node:url');

const DEFAULT_BYTES_PER_SECOND = 1024;
const REMOTE_MAX_BYTES_PER_SECOND = 2_000_000;
const LOCAL_MAX_BYTES_PER_SECOND = 20_000_000;
const MAX_BYTES_PER_SECOND = LOCAL_MAX_BYTES_PER_SECOND;
const MAX_PACKET_BYTES = 2_000_000;
const REMOTE_MAX_PACKETS_PER_SECOND = 20;
const LOCAL_MAX_PACKETS_PER_SECOND = 1_000;
const MAX_PACKETS_PER_SECOND = LOCAL_MAX_PACKETS_PER_SECOND;
const DEFAULT_STREAM_DURATION_MS = 5_000;
const MIN_STREAM_DURATION_MS = 1_000;
const MAX_STREAM_DURATION_MS = 30_000;
const DEFAULT_STREAM_TOTAL_PACKETS = 10;
const REMOTE_MAX_STREAM_TOTAL_PACKETS = 50;
const LOCAL_MAX_STREAM_TOTAL_PACKETS = 5_000;
const MAX_STREAM_TOTAL_PACKETS = LOCAL_MAX_STREAM_TOTAL_PACKETS;
const DEFAULT_STREAM_TOTAL_BYTES = 64 * 1024;
const REMOTE_MAX_STREAM_TOTAL_BYTES = 256 * 1024;
const LOCAL_MAX_STREAM_TOTAL_BYTES = 128 * 1024 * 1024;
const MAX_STREAM_TOTAL_BYTES = LOCAL_MAX_STREAM_TOTAL_BYTES;
const ALLOWED_PROTOCOL_STAGES = new Set(['auto', 'login', 'configuration', 'play']);

function inspectJson(value, depth = 0, counters = { nodes: 0 }) {
  counters.nodes += 1;
  if (counters.nodes > 512 || depth > 8) throw new TypeError('Packet payload is too complex');
  if (value === null || typeof value === 'boolean') return;
  if (typeof value === 'string') {
    if (Buffer.byteLength(value, 'utf8') > MAX_PACKET_BYTES) throw new TypeError('Packet strings must be at most 2000000 bytes');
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
      throw new RangeError('Decoded binary packet fields may not exceed 2000000 bytes');
    }
    return decoded;
  }
  const output = {};
  for (const [key, item] of Object.entries(value)) output[key] = materializeBinaryFields(item);
  return output;
}

const TRUSTED_PACKET_LAB_IP = '127.0.0.1';
const TRUST_ALL_PACKET_LAB_TARGETS = '0.0.0.0';

function normalizeTrustedHost(input) {
  const value = String(input || '').trim();
  if (!value || value.length > 253 || /[\\s/:?#@]/u.test(value)) return null;
  if (net.isIP(value)) return value.toLowerCase();
  const ascii = domainToASCII(value.replace(/\\.$/u, '')).toLowerCase();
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
  if (entries.includes(TRUST_ALL_PACKET_LAB_TARGETS)) {
    if (entries.length !== 1) {
      throw new TypeError('Use 0.0.0.0 alone to trust all Packet Lab targets, or list exact IPs/domains');
    }
    return [TRUST_ALL_PACKET_LAB_TARGETS];
  }
  const normalized = entries.map(normalizeTrustedHost);
  if (normalized.some(value => !value)) {
    throw new TypeError('FILBOT_PACKET_LAB_TRUSTED_IPS accepts exact IPv4/IPv6 addresses and domain names only; no ports, URLs, CIDRs or wildcards');
  }
  return [...new Set(normalized)];
}

function isTrustedPacketLabServer(server, env = process.env) {
  const value = typeof server === 'string' ? server.trim() : '';
  let host;
  let portText;
  if (value.startsWith('[')) {
    const closing = value.indexOf(']');
    if (closing < 0 || value[closing + 1] !== ':') return false;
    host = value.slice(1, closing);
    portText = value.slice(closing + 2);
    if (net.isIP(host) !== 6) return false;
  } else {
    const separator = value.lastIndexOf(':');
    if (separator <= 0) return false;
    host = value.slice(0, separator);
    portText = value.slice(separator + 1);
    if (host.includes(':')) return false;
  }
  if (portText.length < 1 || portText.length > 5 ||
      [...portText].some(character => character < '0' || character > '9')) return false;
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
      ? 'A localhost stress stream may send 1024–134217728 total bytes'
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
      : 'Remote packet rate is limited to 1–20 packets per second; higher rates require an explicit loopback target');
  }
  const estimatedBytes = Buffer.byteLength(JSON.stringify(payload), 'utf8') + Buffer.byteLength(name, 'utf8') + 8;
  if (estimatedBytes > MAX_PACKET_BYTES) {
    throw new RangeError('A custom packet may not exceed 2000000 estimated bytes');
  }
  if (estimatedBytes > bytesPerSecond) {
    throw new RangeError('The selected bytes-per-second limit is lower than one packet');
  }
  const materializedPayload = {};
  for (const [key, value] of Object.entries(payload)) {
    materializedPayload[key] = materializeBinaryFields(value);
  }
  return {
    name, stage, payload: materializedPayload, bytesPerSecond, packetsPerSecond, estimatedBytes,
    durationMs, maxTotalPackets, maxTotalBytes,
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
  }

  _refreshWindow(now = Date.now()) {
    this.windowHistory = this.windowHistory.filter(sample => now - sample.at < 1000);
    this.windowBytes = this.windowHistory.reduce((total, sample) => total + sample.bytes, 0);
    this.windowPackets = this.windowHistory.length;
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
    try {
      // Mineflayer's protocol client performs state-specific packet lookup,
      // field validation, framing and encryption. This is not a raw TCP writer.
      client.write(spec.name, spec.payload);
    } catch (error) {
      throw new Error('Protocol rejected packet: ' + String(error && error.message || 'invalid packet').slice(0, 180));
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
      packetsThisSecond: this.windowPackets
    };
  }

  sendOnce(input) {
    if (this.timer) throw new Error('Stop the active packet stream before sending a one-off packet');
    const identity = this.getIdentity() || {};
    const spec = normalizePacketSpec(input, { isTrustedTarget: isTrustedPacketLabServer(identity.server, this.env) });
    return this._write(spec);
  }

  start(input) {
    const identity = this.getIdentity() || {};
    const spec = normalizePacketSpec(input, { isTrustedTarget: isTrustedPacketLabServer(identity.server, this.env) });
    if (spec.estimatedBytes > spec.maxTotalBytes) {
      throw new RangeError('Packet is larger than this stream\'s total-byte budget');
    }
    this.stop('replaced');
    this.spec = spec;
    this.streamStartedAt = Date.now();
    this.streamBytes = 0;
    this.streamPackets = 0;
    this.lastError = null;
    try {
      this._write(spec, true);
    } catch (error) {
      this.stop('start_failed');
      throw error;
    }
    if (this.streamPackets >= spec.maxTotalPackets || this.streamBytes >= spec.maxTotalBytes) {
      this.stop(this.streamPackets >= spec.maxTotalPackets ? 'packet_budget_reached' : 'byte_budget_reached');
      return this.status();
    }
    const intervalMs = Math.max(
      1000 / spec.packetsPerSecond,
      spec.estimatedBytes * 1000 / spec.bytesPerSecond
    );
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
    if (typeof this.timer.unref === 'function') this.timer.unref();
    if (typeof this.durationTimer.unref === 'function') this.durationTimer.unref();
    return this.status();
  }

  stop(reason = 'operator_stopped') {
    const wasRunning = Boolean(this.timer || this.durationTimer);
    const previousSpec = this.spec;
    if (this.timer) clearInterval(this.timer);
    if (this.durationTimer) clearTimeout(this.durationTimer);
    this.timer = null;
    this.durationTimer = null;
    if (previousSpec && this.streamStartedAt !== null) {
      this.lastStream = {
        packet: previousSpec.name,
        requestedStage: previousSpec.stage,
        startedAt: new Date(this.streamStartedAt).toISOString(),
        stoppedAt: new Date().toISOString(),
        elapsedMs: Date.now() - this.streamStartedAt,
        sentPackets: this.streamPackets,
        sentBytes: this.streamBytes,
        maxTotalPackets: previousSpec.maxTotalPackets,
        maxTotalBytes: previousSpec.maxTotalBytes,
        durationLimitMs: previousSpec.durationMs,
        stopReason: reason
      };
    }
    this.spec = null;
    this.streamStartedAt = null;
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
    const stream = this.spec ? {
      running: Boolean(this.timer || this.durationTimer),
      elapsedMs: this.streamStartedAt === null ? 0 : Date.now() - this.streamStartedAt,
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
      targetScope: isTrustedPacketLabServer(identity.server, this.env) ? 'trusted' : 'remote',
      maxBytesPerSecond: isTrustedPacketLabServer(identity.server, this.env) ? LOCAL_MAX_BYTES_PER_SECOND : REMOTE_MAX_BYTES_PER_SECOND,
      maxPacketsPerSecond: isTrustedPacketLabServer(identity.server, this.env) ? LOCAL_MAX_PACKETS_PER_SECOND : REMOTE_MAX_PACKETS_PER_SECOND,
      bytesPerSecond: this.spec ? this.spec.bytesPerSecond : null,
      packetsPerSecond: this.spec ? this.spec.packetsPerSecond : null,
      stream,
      lastStream: this.lastStream,
      sentBytes: this.sentBytes,
      sentPackets: this.sentPackets,
      bytesThisSecond: this.windowBytes,
      packetsThisSecond: this.windowPackets,
      lastSentAt: this.lastSentAt,
      lastError: this.lastError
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
  DEFAULT_STREAM_TOTAL_PACKETS,
  REMOTE_MAX_STREAM_TOTAL_PACKETS,
  LOCAL_MAX_STREAM_TOTAL_PACKETS,
  MAX_STREAM_TOTAL_PACKETS,
  DEFAULT_STREAM_TOTAL_BYTES,
  REMOTE_MAX_STREAM_TOTAL_BYTES,
  LOCAL_MAX_STREAM_TOTAL_BYTES,
  MAX_STREAM_TOTAL_BYTES,
  TRUSTED_PACKET_LAB_IP,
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
