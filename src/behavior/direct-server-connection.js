'use strict';

const net = require('node:net');

function createDirectServerConnector(host, port, connectSocket = net.connect) {
  if (typeof host !== 'string' || !host) {
    throw new TypeError('server host must be a non-empty string');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RangeError('server port must be an integer from 1 to 65535');
  }
  if (typeof connectSocket !== 'function') {
    throw new TypeError('socket connector must be a function');
  }

  // Providing this callback to minecraft-protocol intentionally bypasses its
  // implicit SRV lookup, which could replace the allowlisted host and port.
  return function connectDirectlyToServer(client) {
    if (!client || typeof client.setSocket !== 'function') {
      throw new TypeError('Minecraft protocol client must expose setSocket');
    }
    client.setSocket(connectSocket(port, host));
  };
}

module.exports = { createDirectServerConnector };
