'use strict';

const { isCreativeGameMode } = require('./follow-movement');

const SERVERBOUND_FLYING_FLAG = 0x02;

function isCreativeFlightAllowed(bot) {
  return Boolean(
    bot &&
    isCreativeGameMode(bot.game && bot.game.gameMode) &&
    bot._filbotAbilitiesKnown === true &&
    bot.abilities &&
    bot.abilities.mayFly === true
  );
}

function getServerReportedFlyingState(bot) {
  if (!bot || bot._filbotAbilitiesKnown !== true ||
      !bot.abilities || typeof bot.abilities.flying !== 'boolean') {
    return null;
  }
  return bot.abilities.flying;
}

function getBotFlyingState(bot) {
  // Preserve the last server-reported toggle separately from local physics.
  const serverReported = getServerReportedFlyingState(bot);
  return serverReported === null ? false : serverReported;
}

function getEffectiveFlyingState(bot) {
  // Physics follows the client's effective toggle state. It stays off until the
  // server has granted mayFly, and clientbound abilities packets overwrite it.
  if (getServerReportedFlyingState(bot) === null) return false;
  if (bot.entity && typeof bot.entity.flying === 'boolean') return bot.entity.flying;
  return getBotFlyingState(bot);
}

function requestCreativeFlight(bot, enabled, options = {}) {
  const desired = Boolean(enabled);
  if (desired && !isCreativeFlightAllowed(bot)) {
    return { ok: false, changed: false, reason: 'creative_flight_not_allowed' };
  }

  const current = getEffectiveFlyingState(bot);
  if (!options.force && current === desired) {
    return {
      ok: true,
      changed: false,
      flying: current,
      requestedFlying: desired,
      appliedLocally: Boolean(bot && bot.entity && bot.entity.flying === desired)
    };
  }

  if (!bot || !bot._client || typeof bot._client.write !== 'function') {
    return { ok: false, changed: false, reason: 'protocol_client_unavailable' };
  }

  const entity = bot.entity || null;
  const previousEntityFlying = entity ? entity.flying : undefined;
  let updatedEntity = false;
  try {
    // Vanilla applies the flight toggle locally and sends this serverbound
    // packet; accepted toggles are not required to be echoed by the server.
    // Only mirror that client behavior after the server has granted mayFly,
    // and keep bot.abilities untouched as the last server-reported state.
    if (entity) {
      entity.flying = desired;
      updatedEntity = true;
    }
    bot._client.write('abilities', {
      flags: desired ? SERVERBOUND_FLYING_FLAG : 0
    });
    bot._filbotFlightRequest = {
      flying: desired,
      requestedAt: Date.now()
    };
    return {
      ok: true,
      changed: true,
      flying: current,
      requestedFlying: desired,
      appliedLocally: Boolean(entity && entity.flying === desired)
    };
  } catch (error) {
    if (updatedEntity) {
      try {
        if (typeof previousEntityFlying === 'boolean') entity.flying = previousEntityFlying;
        else delete entity.flying;
      } catch (_) {}
    }
    return { ok: false, changed: false, reason: 'packet_write_failed', error };
  }
}

module.exports = {
  SERVERBOUND_FLYING_FLAG,
  isCreativeFlightAllowed,
  getServerReportedFlyingState,
  getBotFlyingState,
  getEffectiveFlyingState,
  requestCreativeFlight
};
