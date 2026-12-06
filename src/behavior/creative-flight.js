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
  if (!bot) return false;
  if (bot.abilities && typeof bot.abilities.flying === 'boolean') {
    return bot.abilities.flying;
  }
  return Boolean(bot.entity && bot.entity.flying);
}

function requestCreativeFlight(bot, enabled, options = {}) {
  const desired = Boolean(enabled);
  if (!isCreativeFlightAllowed(bot)) {
    return { ok: false, changed: false, reason: 'creative_flight_not_allowed' };
  }

  const current = getBotFlyingState(bot);
  if (!options.force && current === desired) {
    return { ok: true, changed: false, flying: current };
  }

  if (!bot._client || typeof bot._client.write !== 'function') {
    return { ok: false, changed: false, reason: 'protocol_client_unavailable' };
  }

  try {
    // This is the protocol action emitted by the vanilla client after the
    // Creative double-tap of Jump. It asks the server to toggle flight; it
    // does not change coordinates, velocity, gravity, or local abilities.
    bot._client.write('abilities', {
      flags: desired ? SERVERBOUND_FLYING_FLAG : 0
    });
    return { ok: true, changed: true, flying: desired };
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
