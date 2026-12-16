'use strict';

const { createDirectServerConnector } = require('../behavior/direct-server-connection');
const { createProxyServerConnector, parseProxyUrl } = require('../behavior/proxy-connector');

// Mineflayer's built-in error logger writes raw Error objects to stdout.
// Blessed owns the terminal, so FILbot reports errors through its own handler.
function buildMineflayerOptions({ host, port, username, version, proxyUrl = process.env.FILBOT_PROXY_URL }) {
  const normalizedProxyUrl = String(proxyUrl || '').trim();
  if (normalizedProxyUrl) parseProxyUrl(normalizedProxyUrl);
  return {
    host,
    port,
    username,
    // minecraft-protocol's default may replace this endpoint via SRV lookup.
    connect: normalizedProxyUrl
      ? createProxyServerConnector(normalizedProxyUrl, host, port)
      : createDirectServerConnector(host, port),
    version,
    // Explicitly request normal public chat; commands-only/hidden mode can
    // make commands work while ordinary player messages disappear.
    chat: 'enabled',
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
