#!/usr/bin/env node
'use strict';

// Basic, non-invasive DNS + TCP reachability diagnostic.
// It does not attempt to evade network restrictions or change source IP.

const dns = require('dns').promises;
const net = require('net');

const host = process.argv[2];
const port = Number.parseInt(process.argv[3] || '25565', 10);
const timeoutMs = 7000;

if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Usage: node tools/diagnose.js <host> [port]');
  process.exit(2);
}

(async () => {
  console.log(`Target: ${host}:${port}`);
  try {
    const records = await dns.lookup(host, { all: true });
    console.log('DNS:');
    for (const record of records) {
      console.log(`  ${record.address} (IPv${record.family})`);
    }
  } catch (error) {
    console.error(`DNS_FAILED: ${error.code || ''} ${error.message}`);
    process.exit(1);
  }

  const started = Date.now();
  const socket = net.createConnection({ host, port });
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
