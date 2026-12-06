'use strict';

// Mineflayer's built-in error logger writes raw Error objects to stdout.
// Blessed owns the terminal, so FILbot reports errors through its own handler.
function buildMineflayerOptions({ host, port, username, version }) {
  return {
    host,
    port,
    username,
    version,
    hideErrors: true,
    logErrors: false,
    physicsEnabled: true,
    // Never replay several missed movement ticks in one event-loop turn.
    // Under local stalls Mineflayer drops elapsed whole ticks instead of
    // emitting a burst of catch-up movement packets.
    maxCatchupTicks: 1
  };
}

module.exports = { buildMineflayerOptions };
