'use strict';

const MOVEMENT_PACKETS = new Set([
  'position',
  'position_look',
  'look',
  'flying'
]);

const FEATURE = 'sendsClientTickEndPacket';
const HOOK = Symbol.for('filbot.movementTickEndCompatibility');

/**
 * Append the vanilla Client Tick End packet only when minecraft-data confirms
 * that the negotiated protocol defines it (Minecraft 1.21.2+).
 *
 * Older protocols do not define this packet. Sending it anyway can make the
 * remote Netty decoder reject the connection before normal movement starts.
 */
function installMovementTickEnd(bot, onCompatibility = () => {}) {
  const client = bot && bot._client;
  if (!client || typeof client.write !== 'function') {
    return { installed: false, supported: false, reason: 'client_write_unavailable' };
  }

  if (!bot || typeof bot.supportFeature !== 'function') {
    return { installed: false, supported: false, reason: 'protocol_features_unavailable' };
  }

  let supported = false;
  try {
    supported = bot.supportFeature(FEATURE) === true;
  } catch (error) {
    return { installed: false, supported: false, reason: 'protocol_feature_check_failed', error };
  }

  if (!supported) {
    onCompatibility(false);
    return { installed: false, supported: false, reason: 'packet_not_supported_by_protocol' };
  }

  if (client[HOOK]) {
    return {
      installed: false,
      alreadyInstalled: true,
      supported: client[HOOK].supported,
      cleanup: client[HOOK].cleanup
    };
  }

  const originalWrite = client.write;
  const state = { supported: true, active: true, wrappedWrite: null, cleanup: null };

  const cleanup = () => {
    if (!state.active) return;
    state.active = false;
    if (client.write === state.wrappedWrite) client.write = originalWrite;
    try { delete client[HOOK]; } catch (_) {}
  };
  state.cleanup = cleanup;

  const wrappedWrite = function writeWithTickEnd(name, packet) {
    const result = originalWrite.call(client, name, packet);

    if (state.active && MOVEMENT_PACKETS.has(name)) {
      try {
        originalWrite.call(client, 'tick_end', {});
      } catch (error) {
        state.supported = false;
        cleanup();
        onCompatibility(false, error);
      }
    }

    return result;
  };

  state.wrappedWrite = wrappedWrite;
  client.write = wrappedWrite;
  Object.defineProperty(client, HOOK, {
    configurable: true,
    enumerable: false,
    writable: false,
    value: state
  });

  onCompatibility(true);
  return { installed: true, supported: true, cleanup, state };
}

module.exports = {
  MOVEMENT_PACKETS,
  FEATURE,
  installMovementTickEnd
};
