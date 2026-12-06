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
    maxCatchupTicks: 4
  };
}

module.exports = { buildMineflayerOptions };
