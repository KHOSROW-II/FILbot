'use strict';

const DEFAULT_BYTES_PER_SECOND = 1024;
const MAX_BYTES_PER_SECOND = 2_000_000;
const MAX_PACKET_BYTES = 2_000_000;
const MAX_PACKETS_PER_SECOND = 20;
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

function normalizePacketSpec(input = {}) {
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
  if (!Number.isInteger(bytesPerSecond) || bytesPerSecond < 128 || bytesPerSecond > MAX_BYTES_PER_SECOND) {
    throw new RangeError('Packet bandwidth must be 128–2000000 bytes per second');
  }
  if (!Number.isInteger(packetsPerSecond) || packetsPerSecond < 1 || packetsPerSecond > MAX_PACKETS_PER_SECOND) {
    throw new RangeError('Packet rate must be 1–20 packets per second');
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
  return { name, stage, payload: materializedPayload, bytesPerSecond, packetsPerSecond, estimatedBytes };
}

class CustomPacketSender {
  constructor(options = {}) {
    this.getClient = typeof options.getClient === 'function' ? options.getClient : () => null;
    this.isReady = typeof options.isReady === 'function' ? options.isReady : () => false;
    this.getIdentity = typeof options.getIdentity === 'function' ? options.getIdentity : () => ({});
    this.isIdentitySubmitted = typeof options.isIdentitySubmitted === 'function' ? options.isIdentitySubmitted : () => false;
    this.timer = null;
    this.spec = null;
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

  _write(spec) {
    const client = this.getClient();
    const actualStage = client && String(client.state || '').toLowerCase();
    if (!client || !this.isReady() || !['login', 'configuration', 'play'].includes(actualStage)) {
      throw new Error('The selected bot must have an active Minecraft login, configuration or play connection');
    }
    if (spec.stage !== 'auto' && spec.stage !== actualStage) {
      throw new Error('Packet stage mismatch: selected ' + spec.stage + ', current protocol state is ' + actualStage);
    }
    if (actualStage === 'login' && this.isIdentitySubmitted() !== true) {
      throw new Error('Waiting for Mineflayer to submit the configured bot username in login_start');
    }
    const identity = this.getIdentity() || {};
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
    this.lastSentAt = new Date(now).toISOString();
    this.lastError = null;
    return {
      packet: spec.name,
      protocolState: actualStage,
      username: typeof identity.username === 'string' ? identity.username : null,
      server: typeof identity.server === 'string' ? identity.server : null,
      estimatedBytes: spec.estimatedBytes,
      bytesThisSecond: this.windowBytes,
      packetsThisSecond: this.windowPackets
    };
  }

  sendOnce(input) {
    const spec = normalizePacketSpec(input);
    return this._write(spec);
  }

  start(input) {
    const spec = normalizePacketSpec(input);
    this.stop();
    this.spec = spec;
    this.lastError = null;
    this._write(spec);
    const intervalMs = Math.max(
      1000 / spec.packetsPerSecond,
      spec.estimatedBytes * 1000 / spec.bytesPerSecond
    );
    this.timer = setInterval(() => {
      try {
        this._write(spec);
      } catch (error) {
        this.lastError = String(error && error.message || 'Packet stream failed').slice(0, 200);
        if (!this.isReady() || !/rate limit reached|bandwidth limit reached/iu.test(this.lastError)) this.stop();
      }
    }, Math.ceil(intervalMs));
    if (typeof this.timer.unref === 'function') this.timer.unref();
    return this.status();
  }

  stop() {
    const wasRunning = Boolean(this.timer);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.spec = null;
    return { stopped: true, wasRunning };
  }

  status() {
    this._refreshWindow();
    return {
      running: Boolean(this.timer),
      packet: this.spec ? this.spec.name : null,
      stage: this.spec ? this.spec.stage : null,
      username: (this.getIdentity() || {}).username || null,
      server: (this.getIdentity() || {}).server || null,
      bytesPerSecond: this.spec ? this.spec.bytesPerSecond : null,
      packetsPerSecond: this.spec ? this.spec.packetsPerSecond : null,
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
  MAX_BYTES_PER_SECOND,
  MAX_PACKET_BYTES,
  MAX_PACKETS_PER_SECOND,
  ALLOWED_PROTOCOL_STAGES,
  inspectJson,
  materializeBinaryFields,
  normalizePacketSpec,
  CustomPacketSender
};
