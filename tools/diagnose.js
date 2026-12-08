#!/usr/bin/env node
'use strict';

try { require('../src/bootstrap/environment').loadEnvironment(); }
catch (error) { console.error(error.message); process.exit(2); }

// Basic, non-invasive DNS + TCP reachability diagnostic.
// It does not attempt to evade network restrictions or change source IP.

const dns = require('dns').promises;
const net = require('net');
const {
  ALLOWLIST_ENVIRONMENT_VARIABLE,
  authorizeServer,
  formatAuthorizationFailure,
  formatServerEndpoint
} = require('../src/behavior/server-authorization');

const host = process.argv[2];
const port = process.argv[3] === undefined ? 25565 : Number(process.argv[3]);
const timeoutMs = 7000;

if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Usage: node tools/diagnose.js <host> [port]');
  process.exit(2);
}

let authorization;
try {
  authorization = authorizeServer(host, port, process.env[ALLOWLIST_ENVIRONMENT_VARIABLE]);
} catch (error) {
  console.error(`Invalid ${ALLOWLIST_ENVIRONMENT_VARIABLE} configuration: ${error.message}`);
  process.exit(2);
}
if (!authorization.allowed) {
  console.error(formatAuthorizationFailure(authorization));
  process.exit(3);
}
const targetHost = authorization.target.host;
const targetPort = authorization.target.port;

(async () => {
  console.log(`Target: ${formatServerEndpoint(authorization.target)}`);
  try {
    const records = await dns.lookup(targetHost, { all: true });
    console.log('DNS:');
    for (const record of records) {
      console.log(`  ${record.address} (IPv${record.family})`);
    }
  } catch (error) {
    console.error(`DNS_FAILED: ${error.code || ''} ${error.message}`);
    process.exit(1);
  }

  const started = Date.now();
  const socket = net.createConnection({ host: targetHost, port: targetPort });
  let finished = false;

  const timer = setTimeout(() => {
    if (finished) return;
    finished = true;
    console.error(`TCP_TIMEOUT after ${timeoutMs}ms`);
    socket.destroy();
    process.exitCode = 1;
  }, timeoutMs);

  socket.once('connect', () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    console.log(`TCP_CONNECTED in ${Date.now() - started}ms`);
    console.log('Meaning: DNS and TCP reachability succeeded. Minecraft login/plugin checks are still untested.');
    socket.end();
  });

  socket.once('error', error => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    console.error(`TCP_ERROR: ${error.code || error.name}: ${error.message}`);
    console.error('This alone cannot prove an IP/ASN block. Compare from another network and inspect the server/network edge logs.');
    process.exitCode = 1;
  });
})();
