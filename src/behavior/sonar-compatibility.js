'use strict';

const BOAT_GRAVITY = 0.03999999910593033;
const DEFAULT_MINIMUM_PACKETS = 2;
const HIGH_ALTITUDE_MIN = 3000;
const HIGH_ALTITUDE_MAX = 3500;

function toNotchianYaw(yaw) {
  return 180 - (yaw * 180 / Math.PI);
}

function toNotchianPitch(pitch) {
  return -(pitch * 180 / Math.PI);
}

function isRelativeY(flags) {
  if (flags && typeof flags === 'object') return Boolean(flags.y);
  if (typeof flags === 'number') return (flags & 0x02) !== 0;
  return false;
}

function isSonarHighAltitudeTeleport(packet) {
  return Boolean(packet) &&
    Number.isFinite(packet.y) &&
    packet.y >= HIGH_ALTITUDE_MIN && packet.y < HIGH_ALTITUDE_MAX &&
    !isRelativeY(packet.flags);
}

function classifyVehicle(vehicle, bot) {
  if (!vehicle) return null;
  let name = String(vehicle.name || vehicle.displayName || '').toLowerCase();
  if (!name && bot && bot.registry && bot.registry.entities && Number.isInteger(vehicle.entityType)) {
    const data = bot.registry.entities[vehicle.entityType];
    name = String(data && (data.name || data.displayName) || '').toLowerCase();
  }
  if (name.includes('boat')) return 'boat';
  if (name.includes('minecart')) return 'minecart';
  return null;
}

function readMinimumPackets(value) {
  const raw = value === undefined ? process.env.FILBOT_SONAR_MIN_VEHICLE_PACKETS : value;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_MINIMUM_PACKETS;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 20) {
    throw new RangeError('Sonar minimum vehicle packets must be an integer from 0 to 20.');
  }
  return parsed;
}

function attachSonarCompatibility(bot, options = {}) {
  if (!bot || typeof bot.on !== 'function' || !bot._client || typeof bot._client.on !== 'function') {
    throw new TypeError('A Mineflayer bot with an active protocol client is required.');
  }

  const client = bot._client;
  const version = String(options.version || bot.version || '1.20.4');
  const supported = version === '1.20.4';
  const minimumPackets = readMinimumPackets(options.minimumPackets);
  const tickIntervalMs = Number.isFinite(options.tickIntervalMs)
    ? Math.max(1, options.tickIntervalMs)
    : 50;
  const onEvent = typeof options.onEvent === 'function' ? options.onEvent : () => {};
  const onVerificationState = typeof options.onVerificationState === 'function'
    ? options.onVerificationState
    : () => {};

  let active = false;
  let phase = 'idle';
  let captchaPending = false;
  let protocolChecksPassed = false;
  let currentVehicle = null;
  let vehicleTimer = null;
  let destroyed = false;
  let originalSetQuickBarSlot = null;
  let wrappedSetQuickBarSlot = null;
  let quickBarPatchPending = false;
  const disposers = [];

  function emit(type, detail = {}) {
    try {
      onEvent({
        type,
        phase,
        version,
        supported,
        ...detail
      });
    } catch (_) {}
  }

  function reportState(reason) {
    try {
      onVerificationState({
        active,
        phase,
        reason,
        captchaPending,
        protocolChecksPassed,
        supported,
        version
      });
    } catch (_) {}
  }

  function listen(emitter, name, handler) {
    emitter.on(name, handler);
    disposers.push(() => emitter.removeListener(name, handler));
  }

  function activate(packet) {
    if (active || destroyed) return;
    active = true;
    phase = 'gravity';
    emit('verification_started', {
      trigger: 'high_altitude_position',
      y: packet.y
    });
    reportState('sonar_high_altitude_teleport');
  }

  function stopVehicleTimer() {
    if (vehicleTimer !== null) clearInterval(vehicleTimer);
    vehicleTimer = null;
  }

  function send(name, packet) {
    if (destroyed || client.state !== 'play' || typeof client.write !== 'function') return false;
    try {
      client.write(name, packet);
      return true;
    } catch (error) {
      emit('packet_write_failed', {
        packet: name,
        code: error && error.code ? String(error.code) : 'WRITE_ERROR'
      });
      return false;
    }
  }

  function patchInvalidHotbarProbe() {
    if (destroyed || quickBarPatchPending || typeof bot.setQuickBarSlot !== 'function') return false;
    originalSetQuickBarSlot = bot.setQuickBarSlot;
    wrappedSetQuickBarSlot = function sonarSafeSetQuickBarSlot(slot) {
      // Sonar deliberately sends -1 before its valid slot probe. Vanilla clients
      // ignore this invalid serverbound slot; Mineflayer 4.39.0 asserts instead.
      if (active && slot === -1) {
        emit('invalid_hotbar_probe_ignored', { slot });
        return undefined;
      }
      return originalSetQuickBarSlot.apply(this, arguments);
    };
    bot.setQuickBarSlot = wrappedSetQuickBarSlot;
    quickBarPatchPending = true;
    emit('invalid_hotbar_probe_guard_installed');
    return true;
  }

  function handlePosition(packet) {
    if (!active && isSonarHighAltitudeTeleport(packet)) activate(packet);
  }

  function handleAnimation(packet) {
    if (!active || captchaPending || !packet || !bot.entity) return;
    if (packet.entityId !== bot.entity.id || packet.animation !== 0) return;
    // Sonar sends an animation for the limbo player's own entity and expects the
    // normal main-hand arm-animation reply from a Java 1.20.4 client.
    send('arm_animation', { hand: 0 });
    emit('self_animation_echo');
  }

  function startVehicleLoop() {
    if (!active || !supported || !currentVehicle || currentVehicle.timerStarted ||
        currentVehicle.awaitingKeepAlive || captchaPending) return;
    currentVehicle.timerStarted = true;
    phase = currentVehicle.kind === 'boat' ? 'vehicle_boat' : 'vehicle_minecart';
    vehicleTimer = setInterval(sendVehicleCycle, tickIntervalMs);
    if (vehicleTimer && typeof vehicleTimer.unref === 'function') vehicleTimer.unref();
    emit('vehicle_cycle_started', {
      vehicle: currentVehicle.kind,
      entityId: currentVehicle.id,
      minimumPackets,
      requiredCycles: minimumPackets + 1
    });
  }

  function sendVehicleCycle() {
    const vehicle = currentVehicle;
    if (!active || !supported || !vehicle || captchaPending || client.state !== 'play') {
      stopVehicleTimer();
      return;
    }

    const player = bot.entity || {};
    const yaw = toNotchianYaw(Number.isFinite(player.yaw) ? player.yaw : 0);
    const pitch = toNotchianPitch(Number.isFinite(player.pitch) ? player.pitch : 0);
    const vehicleYaw = toNotchianYaw(Number.isFinite(vehicle.yaw) ? vehicle.yaw : 0);
    const vehiclePitch = toNotchianPitch(Number.isFinite(vehicle.pitch) ? vehicle.pitch : 0);

    // Sonar counts look/rotation before each vehicle input packet.
    if (!send('look', { yaw, pitch, onGround: false })) {
      stopVehicleTimer();
      return;
    }

    if (vehicle.kind === 'boat') {
      // Send vanilla-shaped idle paddles, then the boat's exact public Sonar
      // gravity sequence. The constant and operation order match VehicleHandler.
      vehicle.motion -= BOAT_GRAVITY;
      vehicle.y += vehicle.motion;
      if (!send('steer_boat', { leftPaddle: false, rightPaddle: false }) ||
          !send('vehicle_move', {
            x: vehicle.x,
            y: vehicle.y,
            z: vehicle.z,
            yaw: vehicleYaw,
            pitch: vehiclePitch
          })) {
        stopVehicleTimer();
        return;
      }
    }

    // 1.20.4 uses the legacy PlayerInput packet shape named steer_vehicle.
    if (!send('steer_vehicle', { sideways: 0, forward: 0, jump: 0 })) {
      stopVehicleTimer();
      return;
    }

    vehicle.cycles += 1;
    if (vehicle.cycles >= minimumPackets + 1) {
      stopVehicleTimer();
      emit('vehicle_cycles_submitted', {
        vehicle: vehicle.kind,
        entityId: vehicle.id,
        cycles: vehicle.cycles,
        boatY: vehicle.y
      });
    }
  }

  function handleMount() {
    if (!active || !supported || captchaPending) return;
    const entity = bot.vehicle;
    const kind = classifyVehicle(entity, bot);
    if (!kind || !entity || !entity.position ||
        !Number.isFinite(entity.position.x) ||
        !Number.isFinite(entity.position.y) ||
        !Number.isFinite(entity.position.z)) {
      emit('unsupported_vehicle_mount', {
        entityId: entity && entity.id !== undefined ? entity.id : null,
        vehicleName: entity && (entity.name || entity.displayName) || null
      });
      return;
    }

    stopVehicleTimer();
    currentVehicle = {
      id: entity.id,
      kind,
      x: entity.position.x,
      y: entity.position.y,
      z: entity.position.z,
      yaw: Number.isFinite(entity.yaw) ? entity.yaw : 0,
      pitch: Number.isFinite(entity.pitch) ? entity.pitch : 0,
      motion: 0,
      cycles: 0,
      timerStarted: false,
      awaitingKeepAlive: true
    };
    phase = kind === 'boat' ? 'waiting_boat_keep_alive' : 'waiting_minecart_keep_alive';
    emit('vehicle_mounted', {
      vehicle: kind,
      entityId: entity.id,
      x: currentVehicle.x,
      y: currentVehicle.y,
      z: currentVehicle.z
    });
  }

  function handleKeepAlive() {
    if (!active || !currentVehicle || !currentVehicle.awaitingKeepAlive || captchaPending) return;
    currentVehicle.awaitingKeepAlive = false;
    // The standard protocol stack handles the keep-alive echo. Starting on the
    // next 50 ms cadence preserves the challenge's packet order.
    startVehicleLoop();
  }

  function updatePlayerPosition(x, y, z) {
    const position = bot.entity && bot.entity.position;
    if (!position || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    if (typeof position.set === 'function') position.set(x, y, z);
    else Object.assign(position, { x, y, z });
    bot.entity.onGround = false;
  }

  function handleVehicleGone(entity) {
    const vehicle = currentVehicle;
    if (!active || !vehicle || !entity || entity.id !== vehicle.id) return;

    stopVehicleTimer();
    currentVehicle = null;
    const exit = { x: vehicle.x, y: vehicle.y, z: vehicle.z, kind: vehicle.kind };
    if (vehicle.kind === 'boat') {
      phase = 'air_after_boat';
    } else {
      phase = 'air_after_minecart';
    }

    // Let Mineflayer clear bot.vehicle before sending the normal post-dismount
    // player position packet expected by Sonar.
    setImmediate(() => {
      if (destroyed || client.state !== 'play') return;
      updatePlayerPosition(exit.x, exit.y, exit.z);
      if (!send('position', { x: exit.x, y: exit.y, z: exit.z, onGround: false })) return;

      emit('vehicle_dismounted', {
        vehicle: exit.kind,
        x: exit.x,
        y: exit.y,
        z: exit.z
      });

      if (exit.kind === 'minecart') {
        protocolChecksPassed = !captchaPending;
        phase = captchaPending ? 'captcha_required' : 'protocol_checks_passed';
        if (protocolChecksPassed) {
          emit('protocol_checks_passed', {
            version,
            nextStep: 'Sonar disconnects successful 1.20.4 verifications and expects a reconnect.'
          });
        }
        reportState('sonar_vehicle_checks_finished');
      }
    });
  }

  function handlePacket(data, metadata) {
    if (!active || !metadata || typeof metadata.name !== 'string') return;
    if (metadata.name === 'keep_alive') {
      handleKeepAlive();
      return;
    }
    if (['map', 'map_data'].includes(metadata.name)) {
      captchaPending = true;
      protocolChecksPassed = false;
      stopVehicleTimer();
      phase = 'captcha_required';
      emit('human_captcha_required', {
        packet: metadata.name,
        automatedAnswering: false
      });
      reportState('sonar_map_captcha');
    }
  }

  function onInjectAllowed() {
    setImmediate(patchInvalidHotbarProbe);
  }

  listen(client, 'position', handlePosition);
  listen(client, 'animation', handleAnimation);
  listen(client, 'packet', handlePacket);
  listen(bot, 'mount', handleMount);
  listen(bot, 'entityGone', handleVehicleGone);
  listen(bot, 'inject_allowed', onInjectAllowed);
  listen(bot, 'end', () => {
    stopVehicleTimer();
    active = false;
  });

  // createBot() can be called after Mineflayer already emitted inject_allowed
  // in custom test harnesses; the later event also retries the patch.
  setImmediate(patchInvalidHotbarProbe);

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    stopVehicleTimer();
    for (const dispose of disposers.splice(0).reverse()) {
      try { dispose(); } catch (_) {}
    }
    if (originalSetQuickBarSlot && bot.setQuickBarSlot === wrappedSetQuickBarSlot) {
      bot.setQuickBarSlot = originalSetQuickBarSlot;
    }
    currentVehicle = null;
  }

  return {
    destroy,
    isActive: () => active,
    wasVerificationPassed: () => protocolChecksPassed && !captchaPending,
    getState: () => ({
      active,
      phase,
      supported,
      version,
      captchaPending,
      protocolChecksPassed,
      minimumPackets,
      vehicle: currentVehicle ? {
        id: currentVehicle.id,
        kind: currentVehicle.kind,
        cycles: currentVehicle.cycles,
        y: currentVehicle.y
      } : null
    })
  };
}

module.exports = {
  BOAT_GRAVITY,
  DEFAULT_MINIMUM_PACKETS,
  isSonarHighAltitudeTeleport,
  classifyVehicle,
  attachSonarCompatibility
};
