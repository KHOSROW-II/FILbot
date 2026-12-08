'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const dns = require('node:dns');
const tcpDns = require('minecraft-protocol/src/client/tcp_dns');
const { buildMineflayerOptions } = require('../src/terminal/mineflayer-options');

test('Mineflayer connects to the allowlisted host and port without following SRV records', t => {
  const target = { host: 'mc.srv-test.example', port: 25565 };
  const socket = { testSocket: true };
  const socketConnections = [];
  const srvLookups = [];

  t.mock.method(net, 'connect', (port, host) => {
    socketConnections.push({ host, port });
    return socket;
  });
  t.mock.method(dns, 'resolveSrv', (name, callback) => {
    srvLookups.push(name);
    callback(null, [{ name: 'unlisted.srv-target.example', port: 25566 }]);
  });

  const options = buildMineflayerOptions({
    ...target,
    username: 'FILbot',
    version: '1.20.4'
  });
  const client = {
    socket: null,
    setSocket(value) { this.socket = value; }
  };

  // This is the same resolver setup and connection callback sequence used by
  // minecraft-protocol's createClient(). A custom options.connect prevents its
  // default tcp_dns callback from replacing the authorized endpoint.
  tcpDns(client, options);
  options.connect(client);

  assert.equal(options.chat, 'enabled');
  assert.deepEqual(srvLookups, []);
  assert.deepEqual(socketConnections, [{ host: target.host, port: target.port }]);
  assert.equal(client.socket, socket);
});
