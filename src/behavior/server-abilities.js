'use strict';

const HOOK = Symbol.for('filbot.serverAbilities');
const FLAG_INVULNERABLE = 0x01;
const FLAG_FLYING = 0x02;
const FLAG_MAY_FLY = 0x04;
const FLAG_INSTANT_BUILD = 0x08;

function decodeServerAbilities(packet) {
  if (!packet || typeof packet !== 'object' || !Number.isInteger(packet.flags)) return null;
  return {
    invulnerable: (packet.flags & FLAG_INVULNERABLE) !== 0,
    flying: (packet.flags & FLAG_FLYING) !== 0,
    mayFly: (packet.flags & FLAG_MAY_FLY) !== 0,
    instantBuild: (packet.flags & FLAG_INSTANT_BUILD) !== 0,
    flyingSpeed: Number.isFinite(packet.flyingSpeed) ? packet.flyingSpeed : 0.05,
    walkingSpeed: Number.isFinite(packet.walkingSpeed) ? packet.walkingSpeed : 0.1
  };
}

function installServerAbilities(bot) {
  if (!bot || typeof bot.on !== 'function' || !bot._client ||
      typeof bot._client.on !== 'function' || typeof bot._client.removeListener !== 'function') {
    throw new TypeError('Server abilities tracker requires a Mineflayer bot with a protocol client');
  }
  if (bot[HOOK]) {
    return { installed: false, alreadyInstalled: true, cleanup: bot[HOOK].cleanup };
  }

  // Mineflayer 4.39.0 has no built-in abilities plugin. Keep an explicit
  // unknown marker until the server actually sends its authoritative packet.
  bot.abilities = bot.abilities && typeof bot.abilities === 'object'
    ? bot.abilities
    : {
        invulnerable: false, flying: false, mayFly: false, instantBuild: false,
        flyingSpeed: 0.05, walkingSpeed: 0.1
      };
  bot._filbotAbilitiesKnown = false;
  bot._filbotLastAbilitiesAt = 0;
  bot._filbotFlightRequest = null;

  const syncEntity = () => {
    if (!bot.entity || !bot.abilities || !bot._filbotAbilitiesKnown) return;
    // This is the authoritative server snapshot. A subsequent client flight
    // toggle may optimistically change entity.flying (vanilla behavior); any
    // later server abilities packet always wins and can revoke that state.
    bot.entity.flying = bot.abilities.flying;
    bot.entity.flyingSpeed = bot.abilities.flyingSpeed;
  };
  const onSpawn = () => syncEntity();
  const onPacket = (packet, metadata) => {
    if (!metadata || metadata.name !== 'abilities') return;
    const abilities = decodeServerAbilities(packet);
    if (!abilities) return;
    bot.abilities = abilities;
    bot._filbotAbilitiesKnown = true;
    bot._filbotLastAbilitiesAt = Date.now();
    // Clientbound abilities is the authority for physics state. It also ends
    // any outstanding local flight request without assuming it was accepted.
    bot._filbotFlightRequest = null;
    syncEntity();
    bot.emit('abilities', abilities);
  };

  bot._client.on('packet', onPacket);
  bot.on('spawn', onSpawn);

  const state = { active: true, cleanup: null };
  const cleanup = () => {
    if (!state.active) return false;
    state.active = false;
    bot._client.removeListener('packet', onPacket);
    bot.removeListener('spawn', onSpawn);
    if (bot[HOOK] === state) {
      try { delete bot[HOOK]; } catch (_) {}
    }
    return true;
  };
  state.cleanup = cleanup;
  Object.defineProperty(bot, HOOK, {
    configurable: true, enumerable: false, writable: false, value: state
  });
  syncEntity();

  return { installed: true, cleanup };
}

module.exports = {
  HOOK,
  FLAG_INVULNERABLE,
  FLAG_FLYING,
  FLAG_MAY_FLY,
  FLAG_INSTANT_BUILD,
  decodeServerAbilities,
  installServerAbilities
};
