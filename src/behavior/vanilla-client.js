'use strict';

const DEFAULT_MAX_EVENTS = 256;
const DEFAULT_SAMPLE_INTERVAL_MS = 250;
const MOVEMENT_PACKET_NAMES = new Set(['position', 'position_look', 'look', 'flying']);
const CHAT_PACKET_NAMES = new Set(['chat', 'chat_message', 'chat_command', 'chat_command_signed', 'chat_preview']);

// Persist packet names and safe state metadata only. Packet payloads are never retained.

function finiteVector(vector) {
  if (!vector || !Number.isFinite(vector.x) || !Number.isFinite(vector.y) || !Number.isFinite(vector.z)) {
    return null;
  }
  return { x: vector.x, y: vector.y, z: vector.z };
}

function summarizePacketValue(value, depth = 0, fieldName = '') {
  if (value === null || value === undefined) return value === null ? null : { type: 'undefined' };
  if (typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') {
    const safeIdentifier = /^(channel|locale|brand|dimension|username)$/i.test(fieldName);
    return safeIdentifier
      ? { type: 'string', length: value.length, value: value.slice(0, 80) }
      : { type: 'string', length: value.length };
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return { type: 'binary', bytes: value.byteLength };
  if (Array.isArray(value)) {
    return {
      type: 'array',
      length: value.length,
      sample: depth < 2 ? value.slice(0, 4).map(item => summarizePacketValue(item, depth + 1, fieldName)) : undefined
    };
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).slice(0, 32);
    const fields = {};
    for (const key of keys) {
      if (/^(?:pass(?:word)?|token|secret|authorization|cookie|chat|message|text|signature|profile|publickey|privatekey|session)$/i.test(key)) {
        fields[key] = '[redacted]';
      } else if (depth < 2) {
        fields[key] = summarizePacketValue(value[key], depth + 1, key);
      } else {
        fields[key] = { type: typeof value[key] };
      }
    }
    return { type: 'object', keys, fields, truncatedKeys: Math.max(0, Object.keys(value).length - keys.length) };
  }
  return { type: typeof value };
}

function extractComponentText(value, depth = 0) {
  if (depth > 16 || value === null || value === undefined) return '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) ||
        (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') return extractComponentText(parsed, depth + 1);
      } catch (_) {}
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => extractComponentText(item, depth + 1)).filter(Boolean).join('');
  }
  if (typeof value !== 'object') return '';

  // minecraft-protocol can expose chat components as typed NBT nodes:
  // { type: 'compound', value: { text: '...', extra: { type: 'list', value: ... } } }.
  // Unwrap these nodes before applying the regular chat-component rules.
  if (typeof value.type === 'string' && Object.prototype.hasOwnProperty.call(value, 'value')) {
    return extractComponentText(value.value, depth + 1);
  }

  const parts = [];
  if (value.text !== undefined) {
    const text = extractComponentText(value.text, depth + 1);
    if (text) parts.push(text);
  }
  if (value.translate !== undefined) {
    const translate = extractComponentText(value.translate, depth + 1);
    if (translate) parts.push('[' + translate + ']');
  }
  if (value.with !== undefined) {
    const withText = extractComponentText(value.with, depth + 1);
    if (withText) parts.push(withText);
  }
  if (value.extra !== undefined) {
    const extraText = extractComponentText(value.extra, depth + 1);
    if (extraText) parts.push(extraText);
  }
  return parts.join('');
}

function summarizeDisconnectReason(reason) {
  const extracted = extractComponentText(reason).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  const maxLength = 2000;
  return {
    format: Array.isArray(reason) ? 'array' : (reason === null ? 'null' : typeof reason),
    text: extracted.slice(0, maxLength),
    truncated: extracted.length > maxLength,
    textLength: extracted.length,
    structure: summarizePacketValue(reason)
  };
}

function summarizePacket(name, params) {
  const shape = summarizePacketValue(params);
  return {
    shape,
    summaryBytes: (() => {
      try { return Buffer.byteLength(JSON.stringify(shape)); } catch (_) { return null; }
    })()
  };
}

function topCounts(counts, limit = 8) {
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));
}

class VanillaClientRuntime {
  constructor(bot, options = {}) {
    if (!bot || typeof bot.on !== 'function' || !bot._client || typeof bot._client.on !== 'function') {
      throw new TypeError('A Mineflayer bot with an active protocol client is required.');
    }

    this.bot = bot;
    this.client = bot._client;
    this.now = typeof options.now === 'function' ? options.now : Date.now;
    this.maxEvents = Math.max(16, Math.min(2048, Number(options.maxEvents) || DEFAULT_MAX_EVENTS));
    this.sampleIntervalMs = Math.max(0, Number.isFinite(options.sampleIntervalMs)
      ? options.sampleIntervalMs
      : DEFAULT_SAMPLE_INTERVAL_MS);
    this.startedAt = this.now();
    this.lifecycleStage = 'connecting';
    // Mineflayer injects its internal plugins after protocol version detection.
    // On ordinary createBot() calls this happens on inject_allowed, not here.
    this.physicsInitialized = Boolean(bot.physics || typeof bot.physicsEnabled === 'boolean');
    this.protocolState = this.client.state || 'unknown';
    this.inboundCounts = Object.create(null);
    this.outboundCounts = Object.create(null);
    this.events = [];
    this.disposers = [];
    this.lastSampleAt = -Infinity;
    this.onPhysicsReady = typeof options.onPhysicsReady === 'function' ? options.onPhysicsReady : null;
    this.onEvent = typeof options.onEvent === 'function' ? options.onEvent : null;
    this.onPacket = typeof options.onPacket === 'function' ? options.onPacket : null;
    this.lastSample = null;
    this.lastServerPositionCorrection = null;
    this.lastOutboundMovement = null;
    this.physicsTicks = 0;
    this.movementEvents = 0;
    this.forcedMoves = 0;
    this.mountEvents = 0;
    this.lastMovementAt = null;
    this.lastErrorCode = null;
    this.playStartedAt = null;
    this.playInboundCounts = Object.create(null);
    this.playOutboundCounts = Object.create(null);
    this.worldInitializationObserved = false;
    this.playWindowReported = false;
    this.loginStartUsername = null;
    this.destroyed = false;

    this._wrapClientWrite();
    this._attachProtocolListeners();
    this._attachBotListeners();
    this._record('runtime', 'attached', this.protocolState, 'Mineflayer native physics monitoring enabled');
  }

  _record(kind, name, state, detail = null) {
    const elapsedMs = Math.max(0, this.now() - this.startedAt);
    const event = { elapsedMs, kind, name, state: state || 'unknown', detail };
    this.events.push(event);
    if (this.onEvent) {
      try { this.onEvent({ ...event }); } catch (_) {}
    }
    if (this.events.length > this.maxEvents) {
      this.events.splice(0, this.events.length - this.maxEvents);
    }
  }

  _recordPacket(direction, name, state, params) {
    if (typeof name !== 'string' || !name) return;
    const counts = direction === 'inbound' ? this.inboundCounts : this.outboundCounts;
    counts[name] = (counts[name] || 0) + 1;
    const effectiveState = state || this.client.state || 'unknown';
    if (effectiveState === 'play' && this.playStartedAt !== null) {
      const playCounts = direction === 'inbound' ? this.playInboundCounts : this.playOutboundCounts;
      playCounts[name] = (playCounts[name] || 0) + 1;
      if (direction === 'inbound' && ['login', 'respawn', 'position', 'update_view_position', 'chunk_data'].includes(name)) {
        this.worldInitializationObserved = true;
      }
    }
    if (direction === 'outbound' && name === 'login_start' &&
        params && typeof params.username === 'string') {
      this.loginStartUsername = params.username;
    }

    // Record every packet name, not just a hand-picked subset. Never store raw params/payloads.
    const packetDetail = summarizePacket(name, params);
    const packetElapsedMs = Math.max(0, this.now() - this.startedAt);
    if (direction === 'inbound' && name === 'position') {
      this.lastServerPositionCorrection = { elapsedMs: packetElapsedMs, detail: packetDetail };
    } else if (direction === 'outbound' && MOVEMENT_PACKET_NAMES.has(name)) {
      this.lastOutboundMovement = { elapsedMs: packetElapsedMs, name, detail: packetDetail };
    }
    if (direction === 'inbound' && (name === 'disconnect' || name === 'kick_disconnect') &&
        params && Object.prototype.hasOwnProperty.call(params, 'reason')) {
      packetDetail.disconnectReason = summarizeDisconnectReason(params.reason);
    }
    this._record(direction, name, effectiveState, packetDetail);

    if (direction === 'inbound' && name === 'success' &&
        this.loginStartUsername !== null &&
        params && typeof params.username === 'string' &&
        params.username.toLowerCase() !== this.loginStartUsername.toLowerCase()) {
      this._record('diagnostic', 'login_username_mismatch', effectiveState, {
        clientUsername: this.loginStartUsername,
        serverUsername: params.username
      });
    }

    if (direction === 'inbound' && name === 'kick_disconnect' && effectiveState === 'play') {
      this._recordPlayWindow('server_kick_packet');
    }
  }

  _listen(emitter, eventName, listener) {
    emitter.on(eventName, listener);
    this.disposers.push(() => emitter.removeListener(eventName, listener));
  }

  _wrapClientWrite() {
    const client = this.client;
    const originalWrite = client.write;
    if (typeof originalWrite !== 'function') return;

    const hadOwnWrite = Object.prototype.hasOwnProperty.call(client, 'write');
    const originalDescriptor = hadOwnWrite ? Object.getOwnPropertyDescriptor(client, 'write') : null;
    const runtime = this;
    const wrappedWrite = function monitoredWrite(name, params) {
      runtime._recordPacket('outbound', name, client.state, params);
      try {
        const result = originalWrite.call(this, name, params);
        if (CHAT_PACKET_NAMES.has(name) && runtime.onPacket) {
          const message = params && (typeof params.message === 'string' ? params.message
            : typeof params.command === 'string' ? params.command : null);
          try {
            runtime.onPacket({
              name,
              state: client.state || 'unknown',
              messageLength: typeof message === 'string' ? message.length : null
            });
          } catch (_) {}
        }
        return result;
      } catch (error) {
        runtime._record('packet', 'outbound_write_error', client.state, {
          packet: typeof name === 'string' ? name : 'unknown',
          code: error && error.code ? String(error.code) : 'WRITE_ERROR'
        });
        throw error;
      }
    };

    client.write = wrappedWrite;
    this.disposers.push(() => {
      if (client.write !== wrappedWrite) return;
      if (hadOwnWrite) Object.defineProperty(client, 'write', originalDescriptor);
      else delete client.write;
    });
  }

  _attachProtocolListeners() {
    this._listen(this.bot, 'inject_allowed', () => {
      this.physicsInitialized = true;
      const available = Boolean(this.bot.physics);
      this._record('runtime', 'physics_plugin_initialized', this.client.state,
        available ? 'Mineflayer physics plugin ready' : 'Mineflayer physics plugin did not expose bot.physics');
      if (typeof this.onPhysicsReady === 'function') {
        this.onPhysicsReady(this.getSnapshot());
      }
    });

    this._listen(this.client, 'state', (nextState, previousState) => {
      this.protocolState = nextState || this.client.state || 'unknown';
      this._record('state', 'protocol', this.protocolState,
        (previousState || 'unknown') + ' -> ' + this.protocolState);
      if (this.protocolState === 'play' && this.playStartedAt === null) {
        this.playStartedAt = this.now();
        this._record('diagnostic', 'play_window_started', 'play', {
          previousState: previousState || 'unknown'
        });
      }
    });

    this._listen(this.client, 'packet', (data, metadata) => {
      if (!metadata) return;
      this._recordPacket('inbound', metadata.name, metadata.state || this.client.state, data);
    });

    const socket = this.client.socket;
    if (socket && typeof socket.on === 'function') {
      this._listen(socket, 'connect', () => this._record('socket', 'connect', this.client.state, {
        remoteAddress: socket.remoteAddress || null,
        remotePort: socket.remotePort || null,
        localAddress: socket.localAddress || null,
        localPort: socket.localPort || null
      }));
      this._listen(socket, 'timeout', () => this._record('socket', 'timeout', this.client.state));
      this._listen(socket, 'close', hadError => this._record('socket', 'close', this.client.state, { hadError: Boolean(hadError) }));
      this._listen(socket, 'error', error => this._record('socket', 'error', this.client.state, {
        code: error && error.code ? String(error.code) : 'SOCKET_ERROR',
        message: error && error.message ? String(error.message).slice(0, 240) : 'Socket error'
      }));
    }

    this._listen(this.client, 'start_configuration', () => {
      this._record('state', 'start_configuration', this.client.state, 'Client entered configuration transition');
    });
  }

  _attachBotListeners() {
    this._listen(this.bot, 'login', () => {
      this.lifecycleStage = 'login_accepted';
      this._record('lifecycle', 'login', this.client.state);
    });

    this._listen(this.bot, 'spawn', () => {
      this.lifecycleStage = 'spawned';
      this._record('lifecycle', 'spawn', this.client.state);
      this._samplePhysics(true);
    });

    this._listen(this.bot, 'respawn', () => {
      this.lifecycleStage = 'respawning';
      this._record('lifecycle', 'respawn', this.client.state);
    });

    this._listen(this.bot, 'physicsTick', () => this._samplePhysics(false));

    this._listen(this.bot, 'move', () => {
      this.movementEvents += 1;
      this.lastMovementAt = this.now();
    });

    this._listen(this.bot, 'forcedMove', () => {
      this.forcedMoves += 1;
      const entity = this.bot.entity || {};
      this._record('movement', 'forced_move', this.client.state, {
        position: finiteVector(entity.position),
        velocity: finiteVector(entity.velocity),
        yaw: Number.isFinite(entity.yaw) ? entity.yaw : null,
        pitch: Number.isFinite(entity.pitch) ? entity.pitch : null,
        onGround: typeof entity.onGround === 'boolean' ? entity.onGround : null,
        serverPositionCorrection: this.lastServerPositionCorrection,
        responseMovement: this.lastOutboundMovement
      });
    });

    this._listen(this.bot, 'mount', () => {
      this.mountEvents += 1;
      this._record('vehicle', 'mount', this.client.state);
    });

    this._listen(this.bot, 'dismount', () => {
      this.mountEvents += 1;
      this._record('vehicle', 'dismount', this.client.state);
    });

    this._listen(this.bot, 'death', () => {
      this._record('lifecycle', 'death', this.client.state);
    });

    this._listen(this.bot, 'kicked', reason => {
      this.lifecycleStage = 'kicked';
      // Keep the kick component's structure, but never persist arbitrary server text.
      this._record('lifecycle', 'kicked', this.client.state, { disconnectReason: summarizeDisconnectReason(reason) });
      this._recordPlayWindow('bot_kicked_event');
    });

    this._listen(this.bot, 'error', error => {
      this.lifecycleStage = 'error';
      this.lastErrorCode = error && (error.code || error.name)
        ? String(error.code || error.name)
        : 'Error';
      this._record('lifecycle', 'error', this.client.state, { code: this.lastErrorCode, message: error && error.message ? String(error.message).slice(0, 240) : null });
    });

    this._listen(this.bot, 'end', reason => {
      this.lifecycleStage = 'disconnected';
      this._record('lifecycle', 'end', this.client.state, reason ? String(reason).slice(0, 100) : null);
    });
  }


  _recordPlayWindow(trigger) {
    if (this.playWindowReported || this.playStartedAt === null) return;
    this.playWindowReported = true;
    const top = counts => Object.entries(counts)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 20)
      .map(([name, packets]) => ({ name, packets }));
    this._record('diagnostic', 'play_window_summary', 'play', {
      trigger,
      elapsedSincePlayMs: Math.max(0, this.now() - this.playStartedAt),
      inboundPackets: Object.values(this.playInboundCounts).reduce((sum, count) => sum + count, 0),
      outboundPackets: Object.values(this.playOutboundCounts).reduce((sum, count) => sum + count, 0),
      inboundTop: top(this.playInboundCounts),
      outboundTop: top(this.playOutboundCounts),
      worldInitializationObserved: this.worldInitializationObserved
    });
  }

  _samplePhysics(force) {
    this.physicsTicks += 1;
    const sampledAt = this.now();
    if (!force && sampledAt - this.lastSampleAt < this.sampleIntervalMs) return;
    this.lastSampleAt = sampledAt;

    const entity = this.bot && this.bot.entity;
    const position = finiteVector(entity && entity.position);
    const velocity = finiteVector(entity && entity.velocity);
    let worldBlockLoaded = null;
    if (position && typeof this.bot.blockAt === 'function') {
      try {
        worldBlockLoaded = this.bot.blockAt(position, false) !== null;
      } catch (_) {
        worldBlockLoaded = null;
      }
    }

    this.lastSample = {
      elapsedMs: Math.max(0, sampledAt - this.startedAt),
      position,
      velocity,
      onGround: entity && typeof entity.onGround === 'boolean' ? entity.onGround : null,
      worldBlockLoaded
    };
    this._record('physics', 'sample', this.client.state, { ...this.lastSample });
  }

  getSnapshot() {
    const physicsAvailable = Boolean(this.bot && this.bot.physics);
    const physicsEnabled = this.bot && typeof this.bot.physicsEnabled === 'boolean'
      ? this.bot.physicsEnabled
      : null;
    const physicsInitialization = !this.physicsInitialized
      ? 'pending'
      : (physicsAvailable ? 'ready' : 'unavailable');

    return {
      lifecycleStage: this.lifecycleStage,
      protocolState: this.client && this.client.state ? this.client.state : this.protocolState,
      elapsedMs: Math.max(0, this.now() - this.startedAt),
      physics: {
        engineAvailable: physicsAvailable,
        initialization: physicsInitialization,
        enabled: physicsEnabled,
        ticks: this.physicsTicks,
        movementEvents: this.movementEvents,
        forcedMoves: this.forcedMoves,
        mountEvents: this.mountEvents,
        lastMovementAgoMs: this.lastMovementAt === null
          ? null
          : Math.max(0, this.now() - this.lastMovementAt),
        lastSample: this.lastSample ? { ...this.lastSample } : null
      },
      packets: {
        inboundTotal: Object.values(this.inboundCounts).reduce((sum, count) => sum + count, 0),
        outboundTotal: Object.values(this.outboundCounts).reduce((sum, count) => sum + count, 0),
        inboundTop: topCounts(this.inboundCounts),
        outboundTop: topCounts(this.outboundCounts)
      },
      lastErrorCode: this.lastErrorCode
    };
  }

  getRecentEvents(limit = 20) {
    const safeLimit = Math.max(0, Math.min(this.events.length, Number(limit) || 0));
    if (safeLimit === 0) return [];
    return this.events.slice(-safeLimit).map(event => ({ ...event }));
  }

  formatReport(options = {}) {
    const snapshot = this.getSnapshot();
    const sample = snapshot.physics.lastSample;
    const position = sample && sample.position
      ? [sample.position.x, sample.position.y, sample.position.z].map(value => value.toFixed(3)).join(', ')
      : 'not available';
    const velocity = sample && sample.velocity
      ? [sample.velocity.x, sample.velocity.y, sample.velocity.z].map(value => value.toFixed(4)).join(', ')
      : 'not available';
    const ground = sample && sample.onGround !== null ? String(sample.onGround) : 'unknown';
    const blockLoaded = sample && sample.worldBlockLoaded !== null ? String(sample.worldBlockLoaded) : 'unknown';
    const packetList = items => items.length
      ? items.map(item => item.name + ':' + item.count).join(', ')
      : 'none observed';

    const lines = [
      'Lifecycle: ' + snapshot.lifecycleStage,
      'Protocol state: ' + snapshot.protocolState,
      'Mineflayer physics: initialization=' + snapshot.physics.initialization +
        ', engine=' + (snapshot.physics.engineAvailable ? 'available' : 'not exposed') +
        ', enabled=' + (snapshot.physics.enabled === null ? 'unknown' : snapshot.physics.enabled),
      'Physics ticks: ' + snapshot.physics.ticks + '; movement events: ' +
        snapshot.physics.movementEvents + '; forced moves: ' + snapshot.physics.forcedMoves,
      'Last position: ' + position + '; velocity: ' + velocity +
        '; onGround=' + ground + '; blockLoaded=' + blockLoaded,
      'Packets in (' + snapshot.packets.inboundTotal + '): ' + packetList(snapshot.packets.inboundTop),
      'Packets out (' + snapshot.packets.outboundTotal + '): ' + packetList(snapshot.packets.outboundTop)
    ];

    if (snapshot.lastErrorCode) lines.push('Last client error: ' + snapshot.lastErrorCode);

    const requestedTrace = options.traceLimit === undefined ? 12 : Number(options.traceLimit);
    const traceLimit = Number.isFinite(requestedTrace)
      ? Math.max(0, Math.min(30, requestedTrace))
      : 0;
    if (traceLimit > 0) {
      lines.push('Recent protocol events:');
      for (const event of this.getRecentEvents(traceLimit)) {
        const detailText = event.detail && typeof event.detail === 'object'
          ? JSON.stringify(event.detail)
          : event.detail;
        const detail = detailText ? ' (' + detailText + ')' : '';
        lines.push('  +' + event.elapsedMs + 'ms ' + event.kind + ' ' +
          event.state + ' ' + event.name + detail);
      }
    }

    return lines.join('\n');
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const dispose of this.disposers.splice(0).reverse()) {
      try { dispose(); } catch (_) {}
    }
  }
}

function attach(bot, options) {
  return new VanillaClientRuntime(bot, options);
}

module.exports = { VanillaClientRuntime, attach };
