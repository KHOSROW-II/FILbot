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
  // Mineflayer physics reads entity.flying. This may be a local prediction
  // immediately after a vanilla flight toggle; server abilities packets
  // overwrite it when the authoritative state changes.
  if (bot.entity && typeof bot.entity.flying === 'boolean') {
    return bot.entity.flying;
  }
  return Boolean(bot.abilities && bot.abilities.flying);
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
    // Serverbound Player Abilities carries the client's flying intent. Vanilla
    // predicts this locally so physics switches immediately; the server's next
    // clientbound abilities packet remains authoritative and can overwrite it.
    bot._client.write('abilities', {
      flags: desired ? SERVERBOUND_FLYING_FLAG : 0
    });
    if (bot.entity) {
      bot.entity.flying = desired;
      if (bot.abilities && Number.isFinite(bot.abilities.flyingSpeed)) {
        bot.entity.flyingSpeed = bot.abilities.flyingSpeed;
      }
    }
    bot._filbotFlightPrediction = {
      flying: desired,
      requestedAt: Date.now(),
      lastServerAbilitiesAt: Number.isFinite(bot._filbotLastAbilitiesAt)
        ? bot._filbotLastAbilitiesAt : null
    };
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
