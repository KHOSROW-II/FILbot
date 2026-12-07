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

function getBotFlyingState(bot) {
  // Flight is an authoritative server ability, not a local movement prediction.
  // Until the ability packet is observed, treat the state as unknown/off.
  if (!bot || bot._filbotAbilitiesKnown !== true ||
      !bot.abilities || typeof bot.abilities.flying !== 'boolean') {
    return false;
  }
  return bot.abilities.flying;
}

function requestCreativeFlight(bot, enabled, options = {}) {
  const desired = Boolean(enabled);
  if (desired && !isCreativeFlightAllowed(bot)) {
    return { ok: false, changed: false, reason: 'creative_flight_not_allowed' };
  }

  const current = getBotFlyingState(bot);
  if (!options.force && current === desired) {
    return { ok: true, changed: false, flying: current, requestedFlying: desired };
  }

  if (!bot || !bot._client || typeof bot._client.write !== 'function') {
    return { ok: false, changed: false, reason: 'protocol_client_unavailable' };
  }

  try {
    // Send only the requested flying flag. Do not change the physics entity or
    // the last server-reported ability; Mineflayer physics changes mode only
    // after the clientbound abilities packet updates authoritative state.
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
      requestedFlying: desired
    };
  } catch (error) {
    return { ok: false, changed: false, reason: 'packet_write_failed', error };
  }
}

module.exports = {
  SERVERBOUND_FLYING_FLAG,
  isCreativeFlightAllowed,
  getBotFlyingState,
  requestCreativeFlight
};
