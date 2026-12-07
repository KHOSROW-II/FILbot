'use strict';

function isMovementLifecycleReady(bot) {
  const position = bot && bot.entity && bot.entity.position;
  return Boolean(
    bot &&
    bot._client &&
    bot._client.state === 'play' &&
    bot.entity &&
    position &&
    [position.x, position.y, position.z].every(Number.isFinite) &&
    bot.isAlive !== false &&
    !bot.vehicle &&
    !bot.entity.vehicle
  );
}

function createMovementLifecycle(bot, onSuspend = () => {}, onResume = () => {}) {
  if (!bot || typeof bot.on !== 'function' || typeof bot.removeListener !== 'function' ||
      !bot._client || typeof bot._client.on !== 'function' ||
      typeof bot._client.removeListener !== 'function') {
    throw new TypeError('Movement lifecycle requires a Mineflayer bot and protocol client');
  }
  if (typeof onSuspend !== 'function') throw new TypeError('onSuspend must be a function');
  if (typeof onResume !== 'function') throw new TypeError('onResume must be a function');

  let active = true;
  let ready = false;
  let suspendedReason = null;

  function suspend(reason) {
    if (!active) return;
    ready = false;
    suspendedReason = reason;
    try { onSuspend(reason); } catch (_) {}
  }

  function onForcedMove() {
    if (!active) return;
    const nextReady = isMovementLifecycleReady(bot);
    if (nextReady && !ready && suspendedReason !== null) {
      try { onResume(suspendedReason); } catch (_) {}
      suspendedReason = null;
    }
    ready = nextReady;
  }

  const onMount = () => suspend('mount');
  const onDeath = () => suspend('death');
  const onRespawn = () => suspend('respawn');
  const onEnd = () => suspend('connection_end');
  const onStartConfiguration = () => suspend('configuration_transition');

  bot.on('forcedMove', onForcedMove);
  bot.on('mount', onMount);
  bot.on('death', onDeath);
  bot.on('respawn', onRespawn);
  bot.on('end', onEnd);
  bot._client.on('start_configuration', onStartConfiguration);

  return {
    isReady() {
      return active && ready && isMovementLifecycleReady(bot);
    },
    cleanup() {
      if (!active) return false;
      active = false;
      ready = false;
      suspendedReason = null;
      bot.removeListener('forcedMove', onForcedMove);
      bot.removeListener('mount', onMount);
      bot.removeListener('death', onDeath);
      bot.removeListener('respawn', onRespawn);
      bot.removeListener('end', onEnd);
      bot._client.removeListener('start_configuration', onStartConfiguration);
      return true;
    }
  };
}

module.exports = {
  isMovementLifecycleReady,
  createMovementLifecycle
};
