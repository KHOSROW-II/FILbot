'use strict';

const { EventEmitter } = require('node:events');
const { createStructuredLogger } = require('./structured-logger');

const OUTBOUND_MOVEMENT_PACKETS = new Set(['position', 'position_look', 'look', 'flying', 'entity_action']);
const TARGET_MOVEMENT_PACKETS = new Set(['entity_move_look', 'rel_entity_move', 'entity_teleport', 'entity_head_rotation', 'entity_look']);

function finiteVector(value) {
  if (!value || ![value.x, value.y, value.z].every(Number.isFinite)) return null;
  return { x: value.x, y: value.y, z: value.z };
}
function finiteNumber(value) { return Number.isFinite(value) ? value : null; }
function snapshotAbilities(value, known = false) {
  if (!value || typeof value !== 'object') return { known: Boolean(known), mayFly: null, flying: null, invulnerable: null, instantBuild: null };
  const snapshot = { known: Boolean(known) };
  for (const key of ['mayFly', 'flying', 'invulnerable', 'instantBuild']) {
    snapshot[key] = typeof value[key] === 'boolean' ? value[key] : null;
  }
  return snapshot;
}
function wrapRadians(value) { return Math.atan2(Math.sin(value), Math.cos(value)); }
function radiansToDegrees(value) { return Number.isFinite(value) ? value * (180 / Math.PI) : null; }
function angleSnapshot(value) {
  if (!Number.isFinite(value)) return null;
  const degrees = radiansToDegrees(value);
  return { radians: value, degrees, normalizedDegrees: ((degrees % 360) + 360) % 360 };
}
function viewForward(yaw, pitch) {
  if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return null;
  const horizontal = Math.cos(pitch);
  return { x: -Math.sin(yaw) * horizontal, y: Math.sin(pitch), z: -Math.cos(yaw) * horizontal };
}
function movementHeading(velocity) {
  if (!velocity || ![velocity.x, velocity.z].every(Number.isFinite) || Math.hypot(velocity.x, velocity.z) < 0.015) return null;
  return Math.atan2(-velocity.x, -velocity.z);
}
function safePacket(packet, fields) {
  if (!packet || typeof packet !== 'object') return null;
  const result = {};
  for (const field of fields) {
    const value = packet[field];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === null) {
      result[field] = value;
    } else if (value && typeof value === 'object' && !Buffer.isBuffer(value)) {
      const nested = {};
      for (const [key, nestedValue] of Object.entries(value)) {
        if (typeof nestedValue === 'string' || typeof nestedValue === 'number' || typeof nestedValue === 'boolean' || nestedValue === null) nested[key] = nestedValue;
      }
      result[field] = nested;
    }
  }
  return result;
}

class MovementLogger {
  constructor(options = {}) {
    if (!options.bot || !options.bot._client) throw new TypeError('MovementLogger requires a Mineflayer bot with a protocol client');
    this.bot = options.bot;
    this.client = options.bot._client;
    this.getContext = typeof options.getContext === 'function' ? options.getContext : () => null;
    this.logger = options.logger || createStructuredLogger({ directory: options.directory, defaultLevel: options.defaultLevel || 'INFO' });
    this.ownsLogger = !options.logger;
    this.getBinding = typeof options.getBinding === 'function' ? options.getBinding : () => ({});
    this.sampleMs = options.sampleMs === undefined ? 250 : options.sampleMs;
    this.packetLevel = options.packetLevel || 'DEBUG';
    if (!['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL'].includes(this.packetLevel)) throw TypeError('Invalid movement packet level');
    if (!Number.isInteger(this.sampleMs) || this.sampleMs < 0 || this.sampleMs > 60000) throw TypeError('Invalid movement sample interval');
    this.lastSampleAt = -Infinity; this.omittedSamples = 0; this.pendingPhysicsSample = false; this.generation = 0;
    this.now = typeof options.now === 'function' ? options.now : Date.now;
    this.stream = null; this.filePath = null; this.active = false; this.closed = false; this.writeFailed = false;
    this.sequence = 0; this.startedAt = 0; this.target = null; this.targetEntityId = null; this.lastSample = null;
    this.originalClientWrite = null; this.wrappedClientWrite = null;
    this.physicsListener = null; this.packetListener = null; this.forcedMoveListener = null;
  }

  _write(type, detail = {}) {
    if (!this.active || typeof type !== 'string' || !/^[a-z][a-z0-9_]{0,60}$/u.test(type)) return false;
    const level = ['target_packet', 'outbound_movement_packet'].includes(type) ? this.packetLevel.toLowerCase() : 'info';
    const context = { movementSequence: ++this.sequence, elapsedMs: Math.max(0, this.now() - this.startedAt),
      omittedSamples: this.omittedSamples, movement: detail };
    const accepted = this.logger.child('movement', this.getBinding())[level]('MOVEMENT_' + type.toUpperCase(), context);
    if (accepted) this.omittedSamples = 0;
    return accepted;
  }

  _getContext() {
    try { return this.getContext() || null; }
    catch (error) { return { active: Boolean(this.target), error: String(error && error.message ? error.message : error).slice(0, 160) }; }
  }

  _capturePhysicsSample() {
    if (!this.active) return;
    const context = this._getContext();
    const entity = this.bot.entity || {};
    const targetPlayer = this.target && this.bot.players ? this.bot.players[this.target] : null;
    const target = targetPlayer && targetPlayer.entity;
    const position = finiteVector(entity.position);
    const velocity = finiteVector(entity.velocity);
    const targetPosition = finiteVector(target && target.position);
    const yaw = finiteNumber(entity.yaw);
    const pitch = finiteNumber(entity.pitch);
    const headYaw = finiteNumber(entity.headYaw);
    const heading = movementHeading(velocity);
    const horizontalSpeed = velocity ? Math.hypot(velocity.x, velocity.z) : null;
    let targetBearing = null; let targetDistance = null;
    if (position && targetPosition) {
      const dx = targetPosition.x - position.x, dy = targetPosition.y - position.y, dz = targetPosition.z - position.z;
      targetBearing = Math.atan2(-dx, -dz); targetDistance = Math.hypot(dx, dy, dz);
    }

    const now = this.now();
    let delta = null;
    if (this.lastSample && position) {
      const dtMs = Math.max(0, now - this.lastSample.at);
      const dx = position.x - this.lastSample.position.x, dy = position.y - this.lastSample.position.y, dz = position.z - this.lastSample.position.z;
      const yawDelta = Number.isFinite(yaw) && Number.isFinite(this.lastSample.yaw) ? wrapRadians(yaw - this.lastSample.yaw) : null;
      const pitchDelta = Number.isFinite(pitch) && Number.isFinite(this.lastSample.pitch) ? pitch - this.lastSample.pitch : null;
      const headYawDelta = Number.isFinite(headYaw) && Number.isFinite(this.lastSample.headYaw) ? wrapRadians(headYaw - this.lastSample.headYaw) : null;
      delta = {
        intervalMs: dtMs, position: { x: dx, y: dy, z: dz },
        displacementSpeed: dtMs > 0 ? Math.hypot(dx, dy, dz) / (dtMs / 1000) : null,
        yawRadians: yawDelta, yawDegrees: radiansToDegrees(yawDelta),
        yawRateDegreesPerSecond: dtMs > 0 && yawDelta !== null ? radiansToDegrees(yawDelta) * 1000 / dtMs : null,
        pitchDegrees: radiansToDegrees(pitchDelta), headYawDegrees: radiansToDegrees(headYawDelta)
      };
    }

    const getControl = name => { try { return Boolean(this.bot.getControlState(name)); } catch (_) { return null; } };
    const controls = Object.fromEntries(['forward','back','left','right','jump','sprint','sneak'].map(name => [name, getControl(name)]));
    const bodyToMovementDelta = yaw !== null && heading !== null ? wrapRadians(heading - yaw) : null;
    const bodyToTargetDelta = yaw !== null && targetBearing !== null ? wrapRadians(targetBearing - yaw) : null;
    const physics = this.bot.physics || {};

    this._write('physics_tick', {
      context,
      bot: {
        entityId: Number.isInteger(entity.id) ? entity.id : null,
        gameMode: this.bot.game ? this.bot.game.gameMode ?? null : null,
        abilities: snapshotAbilities(this.bot.abilities, this.bot._filbotAbilitiesKnown === true),
        position, velocity, horizontalSpeed,
        bodyYaw: angleSnapshot(yaw), pitch: { radians: pitch, degrees: radiansToDegrees(pitch) },
        headYaw: angleSnapshot(headYaw), headYawAvailable: headYaw !== null, viewForward: viewForward(yaw, pitch),
        onGround: typeof entity.onGround === 'boolean' ? entity.onGround : null,
        flying: typeof entity.flying === 'boolean' ? entity.flying : null,
        isInWater: Boolean(entity.isInWater), isInLava: Boolean(entity.isInLava), isInWeb: Boolean(entity.isInWeb),
        isCollidedHorizontally: typeof entity.isCollidedHorizontally === 'boolean' ? entity.isCollidedHorizontally : null,
        isCollidedVertically: typeof entity.isCollidedVertically === 'boolean' ? entity.isCollidedVertically : null,
        controls,
        physicsTurnRates: { yawSpeed: finiteNumber(physics.yawSpeed), pitchSpeed: finiteNumber(physics.pitchSpeed) }
      },
      target: target ? {
        username: this.target, entityId: Number.isInteger(target.id) ? target.id : this.targetEntityId,
        position: targetPosition, velocity: finiteVector(target.velocity), bodyYaw: angleSnapshot(target.yaw),
        headYaw: angleSnapshot(target.headYaw), onGround: null,
        onGroundField: typeof target.onGround === 'boolean' ? target.onGround : null,
        groundStateReliable: false,
        sprinting: context && context.target ? context.target.sprinting : null,
        gameMode: targetPlayer.gamemode ?? null, distance: targetDistance
      } : { username: this.target, entityId: this.targetEntityId, unavailable: true },
      geometry: {
        velocityHeading: angleSnapshot(heading),
        bodyToMovementDeltaDegrees: radiansToDegrees(bodyToMovementDelta),
        targetBearing: angleSnapshot(targetBearing),
        bodyToTargetDeltaDegrees: radiansToDegrees(bodyToTargetDelta),
        displacementSincePreviousTick: delta
      },
      pathfinder: context && context.pathfinder ? context.pathfinder : null
    });
    if (position) this.lastSample = { at: now, position, yaw, pitch, headYaw };
  }

  _onPhysicsTick() {
    if (!this.active) return;
    const time = this.now();
    if (this.pendingPhysicsSample || (time >= this.lastSampleAt && time - this.lastSampleAt < this.sampleMs)) { this.omittedSamples++; return; }
    this.lastSampleAt = time; this.pendingPhysicsSample = true;
    const generation = this.generation;
    queueMicrotask(() => {
      if (generation !== this.generation) return;
      this.pendingPhysicsSample = false; this._capturePhysicsSample();
    });
  }

  _onInboundPacket(packet, metadata) {
    if (!this.active || !metadata || !metadata.name) return;
    const name = metadata.name;
    if (name === 'abilities') {
      this._write('server_abilities_packet', {
        state: metadata.state || null,
        packet: safePacket(packet, ['flags', 'flyingSpeed', 'walkingSpeed', 'fovModifier'])
      });
      return;
    }
    if (name === 'position') {
      this._write('server_position_correction', {
        state: metadata.state || null,
        packet: safePacket(packet, ['x','y','z','yaw','pitch','flags','teleportId','velocityX','velocityY','velocityZ','velocity'])
      });
      return;
    }
    if (!TARGET_MOVEMENT_PACKETS.has(name) || !packet || packet.entityId !== this.targetEntityId) return;
    const fields = name === 'entity_head_rotation' ? ['entityId','headYaw'] :
      ['entityId','dX','dY','dZ','yaw','pitch','x','y','z','onGround'];
    const values = safePacket(packet, fields) || {};
    if (name === 'entity_head_rotation' && Number.isFinite(packet.headYaw)) values.headYawDegrees = packet.headYaw * (360 / 256);
    this._write('target_packet', { name, state: metadata.state || null, packet: values });
  }

  _onOutboundPacket(name, packet) {
    if (!this.active) return;
    if (name === 'abilities') {
      this._write('client_abilities_request', {
        packet: safePacket(packet, ['flags']),
        localFlying: this.bot.entity && typeof this.bot.entity.flying === 'boolean'
          ? this.bot.entity.flying : null,
        serverReportedFlying: this.bot.abilities && typeof this.bot.abilities.flying === 'boolean'
          ? this.bot.abilities.flying : null,
        mayFly: this.bot.abilities && typeof this.bot.abilities.mayFly === 'boolean'
          ? this.bot.abilities.mayFly : null
      });
      return;
    }
    if (name === 'teleport_confirm') {
      this._write('teleport_confirm', {
        packet: safePacket(packet, ['teleportId'])
      });
      return;
    }
    if (OUTBOUND_MOVEMENT_PACKETS.has(name)) {
      this._write('outbound_movement_packet', {
        name, packet: safePacket(packet, ['x','y','z','yaw','pitch','onGround','time','flags','entityId','actionId','jumpBoost'])
      });
    }
  }

  start(options = {}) {
    if (this.active) this.stop('restarted');
    this.stream = new EventEmitter();
    this.stream.destroyed = false;
    this.lastSampleAt = -Infinity; this.omittedSamples = 0; this.pendingPhysicsSample = false; this.generation++;
    this.sequence = 0; this.startedAt = this.now(); this.target = typeof options.target === 'string' ? options.target : null;
    this.targetEntityId = Number.isInteger(options.targetEntityId) ? options.targetEntityId : null;
    this.lastSample = null; this.closed = false; this.writeFailed = false; this.active = true;
    this._write('movement_session_start', { target: this.target, targetEntityId: this.targetEntityId,
      protocolState: this.client.state || 'unknown',
      gameMode: this.bot.game ? this.bot.game.gameMode ?? null : null,
      abilities: snapshotAbilities(this.bot.abilities, this.bot._filbotAbilitiesKnown === true) });
    this.filePath = this.logger.status().subsystems.movement.file;

    this.physicsListener = () => this._onPhysicsTick();
    this.packetListener = (packet, metadata) => this._onInboundPacket(packet, metadata);
    this.forcedMoveListener = () => {
      const currentPosition = finiteVector(this.bot.entity && this.bot.entity.position);
      const previousPosition = this.lastSample && this.lastSample.position;
      const correctionDistance = currentPosition && previousPosition
        ? Math.hypot(
            currentPosition.x - previousPosition.x,
            currentPosition.y - previousPosition.y,
            currentPosition.z - previousPosition.z
          )
        : null;
      this._write('server_forced_move', {
        context: this._getContext(),
        previousPosition: previousPosition || null,
        currentPosition,
        correctionDistance
      });
      if (currentPosition) {
        this.lastSample = {
          at: this.now(),
          position: currentPosition,
          yaw: finiteNumber(this.bot.entity && this.bot.entity.yaw),
          pitch: finiteNumber(this.bot.entity && this.bot.entity.pitch),
          headYaw: finiteNumber(this.bot.entity && this.bot.entity.headYaw)
        };
      }
    };
    this.bot.on('physicsTick', this.physicsListener);
    this.bot.on('forcedMove', this.forcedMoveListener);
    this.client.on('packet', this.packetListener);

    this.originalClientWrite = this.client.write;
    const logger = this;
    this.wrappedClientWrite = function movementLoggedWrite(name, packet) {
      logger._onOutboundPacket(name, packet);
      return logger.originalClientWrite.call(this, name, packet);
    };
    this.client.write = this.wrappedClientWrite;
    return this.filePath;
  }

  setTargetEntityId(entityId) {
    if (!Number.isInteger(entityId) || entityId < 0) return false;
    const changed = this.targetEntityId !== entityId;
    this.targetEntityId = entityId;
    if (changed) {
      this._write('movement_target_bound', {
        target: this.target,
        targetEntityId: entityId
      });
    }
    return true;
  }

  record(type, detail = {}) { return this._write(type, detail); }

  recordLook(details) {
    if (!this.active) return false;
    const angleDegrees = angle => angle && Number.isFinite(angle.yaw) ? radiansToDegrees(angle.yaw) : null;
    return this._write('look_request', {
      ...details, requestedDegrees: angleDegrees(details && details.requested),
      actualDegrees: angleDegrees(details && details.actual), context: this._getContext()
    });
  }

  _detach() {
    if (this.physicsListener) this.bot.removeListener('physicsTick', this.physicsListener);
    if (this.forcedMoveListener) this.bot.removeListener('forcedMove', this.forcedMoveListener);
    if (this.packetListener) this.client.removeListener('packet', this.packetListener);
    if (this.wrappedClientWrite && this.client.write === this.wrappedClientWrite) this.client.write = this.originalClientWrite;
    this.physicsListener = null; this.forcedMoveListener = null; this.packetListener = null;
    this.wrappedClientWrite = null; this.originalClientWrite = null;
  }

  stop(reason = 'follow_stopped') {
    if (!this.active) return this.filePath;
    this._write('movement_session_end', { reason });
    this.active = false; this.generation++; this.pendingPhysicsSample = false; this._detach();
    const stream = this.stream;
    this.finished = this.logger.flush()
      .then(() => { stream.emit('finish'); }, () => { this.writeFailed = true; stream.emit('finish'); });
    this.closed = true;
    return this.filePath;
  }

  destroy() { this.stop('destroyed'); this._detach(); if (this.ownsLogger) void this.logger.close().catch(() => { this.writeFailed = true; }); }
}

module.exports = { MovementLogger, OUTBOUND_MOVEMENT_PACKETS, TARGET_MOVEMENT_PACKETS, finiteVector, angleSnapshot, viewForward, movementHeading, snapshotAbilities };
