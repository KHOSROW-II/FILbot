'use strict';

const DEFAULT_BYTES_PER_SECOND = 1024;
const MAX_BYTES_PER_SECOND = 8192;
const MAX_PACKET_BYTES = 2048;
const MAX_PACKETS_PER_SECOND = 5;

function inspectJson(value, depth = 0, counters = { nodes: 0 }) {
  counters.nodes += 1;
  if (counters.nodes > 512 || depth > 8) throw new TypeError('Packet payload is too complex');
  if (value === null || typeof value === 'boolean') return;
  if (typeof value === 'string') {
    if (Buffer.byteLength(value, 'utf8') > 1024) throw new TypeError('Packet strings must be at most 1024 bytes');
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
    if (decoded.length > 1024 || decoded.toString('base64') !== encoded) {
      throw new RangeError('Decoded binary packet fields may not exceed 1024 bytes');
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
    throw new RangeError('Packet bandwidth must be 128–8192 bytes per second');
  }
  if (!Number.isInteger(packetsPerSecond) || packetsPerSecond < 1 || packetsPerSecond > MAX_PACKETS_PER_SECOND) {
    throw new RangeError('Packet rate must be 1–5 packets per second');
  }
  const estimatedBytes = Buffer.byteLength(JSON.stringify(payload), 'utf8') + Buffer.byteLength(name, 'utf8') + 8;
  if (estimatedBytes > MAX_PACKET_BYTES) {
    throw new RangeError('A custom packet may not exceed 2048 estimated bytes');
  }
  if (estimatedBytes > bytesPerSecond) {
    throw new RangeError('The selected bytes-per-second limit is lower than one packet');
  }
  const materializedPayload = {};
  for (const [key, value] of Object.entries(payload)) {
    materializedPayload[key] = materializeBinaryFields(value);
  }
  return { name, payload: materializedPayload, bytesPerSecond, packetsPerSecond, estimatedBytes };
}

class CustomPacketSender {
  constructor(options = {}) {
    this.getClient = typeof options.getClient === 'function' ? options.getClient : () => null;
    this.isReady = typeof options.isReady === 'function' ? options.isReady : () => false;
    this.timer = null;
    this.spec = null;
    this.windowStartedAt = 0;
    this.windowBytes = 0;
    this.windowPackets = 0;
    this.rateConfigKey = '';
    this.byteTokens = 0;
    this.packetTokens = 0;
    this.lastTokenRefillAt = 0;
    this.sentBytes = 0;
    this.sentPackets = 0;
    this.lastSentAt = null;
    this.lastError = null;
  }

  _write(spec) {
    const client = this.getClient();
    if (!client || !this.isReady() || client.state !== 'play') {
      throw new Error('The selected bot must be connected and in Minecraft play state');
    }
    const now = Date.now();
    if (!this.windowStartedAt || now - this.windowStartedAt >= 1000) {
      this.windowStartedAt = now;
      this.windowBytes = 0;
      this.windowPackets = 0;
    }
    const rateConfigKey = spec.bytesPerSecond + ':' + spec.packetsPerSecond;
    if (!this.rateConfigKey) {
      this.rateConfigKey = rateConfigKey;
      this.byteTokens = spec.bytesPerSecond;
      this.packetTokens = spec.packetsPerSecond;
      this.byteTokenCapacity = spec.bytesPerSecond;
      this.packetTokenCapacity = spec.packetsPerSecond;
      this.lastTokenRefillAt = now;
    } else {
      const elapsedMs = Math.max(0, now - this.lastTokenRefillAt);
      // Refill using the rate that was active during the elapsed interval.
      // Changing the requested rate cannot mint a fresh full token bucket.
      this.byteTokens = Math.min(this.byteTokenCapacity,
        this.byteTokens + elapsedMs * this.byteTokenCapacity / 1000);
      this.packetTokens = Math.min(this.packetTokenCapacity,
        this.packetTokens + elapsedMs * this.packetTokenCapacity / 1000);
      this.lastTokenRefillAt = now;
      if (this.rateConfigKey !== rateConfigKey) {
        this.byteTokens = Math.min(this.byteTokens, spec.bytesPerSecond);
        this.packetTokens = Math.min(this.packetTokens, spec.packetsPerSecond);
        this.rateConfigKey = rateConfigKey;
        this.byteTokenCapacity = spec.bytesPerSecond;
        this.packetTokenCapacity = spec.packetsPerSecond;
      }
    }
    if (this.packetTokens < 1) {
      throw new Error('Packet rate limit reached; wait for the next token');
    }
    if (this.byteTokens < spec.estimatedBytes) {
      throw new Error('Packet bandwidth limit reached; wait for byte tokens');
    }
    try {
      // Mineflayer's protocol client performs state-specific packet lookup,
      // field validation, framing and encryption. This is not a raw TCP writer.
      client.write(spec.name, spec.payload);
    } catch (error) {
      throw new Error('Protocol rejected packet: ' + String(error && error.message || 'invalid packet').slice(0, 180));
    }
    this.byteTokens -= spec.estimatedBytes;
    this.packetTokens -= 1;
    this.windowBytes += spec.estimatedBytes;
    this.windowPackets += 1;
    this.sentBytes += spec.estimatedBytes;
    this.sentPackets += 1;
    this.lastSentAt = new Date(now).toISOString();
    this.lastError = null;
    return {
      packet: spec.name,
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
    return {
      running: Boolean(this.timer),
      packet: this.spec ? this.spec.name : null,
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
  inspectJson,
  materializeBinaryFields,
  normalizePacketSpec,
  CustomPacketSender
};
