'use strict';

const MOVEMENT_PACKETS = new Set([
  'position',
  'position_look',
  'look',
  'flying'
]);

const HOOK = Symbol.for('filbot.movementTickEndCompatibility');

/**
 * Mirrors the vanilla client-tick boundary required by Minecraft 1.21.2+.
 *
 * Mineflayer versions that do not emit tick_end can otherwise send several
 * movement packets inside one server tick. Anti-cheat plugins may interpret
 * that packet sequence as invalid movement. Older protocols do not define
 * tick_end; the first unsupported write is caught and cached as unsupported.
 */
function installMovementTickEnd(client, onCompatibility = () => {}) {
  if (!client || typeof client.write !== 'function') {
    return { installed: false, reason: 'client_write_unavailable' };
  }

  if (client[HOOK]) {
    return { installed: false, alreadyInstalled: true, supported: client[HOOK].supported };
  }

  const originalWrite = client.write;
  const state = { supported: null };

  client.write = function writeWithTickEnd(name, packet) {
    const result = originalWrite.call(client, name, packet);

    if (MOVEMENT_PACKETS.has(name) && state.supported !== false) {
      try {
        originalWrite.call(client, 'tick_end', {});
        if (state.supported === null) {
          state.supported = true;
          onCompatibility(true);
        }
      } catch (error) {
        if (state.supported === null) {
          state.supported = false;
          onCompatibility(false, error);
        }
      }
    }

    return result;
  };

  Object.defineProperty(client, HOOK, {
    configurable: false,
    enumerable: false,
    writable: false,
    value: state
  });

  return { installed: true, state };
}

module.exports = {
  MOVEMENT_PACKETS,
  installMovementTickEnd
};
