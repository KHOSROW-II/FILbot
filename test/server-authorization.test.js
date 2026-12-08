'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  ALLOWLIST_ENVIRONMENT_VARIABLE,
  authorizeServer,
  parseAllowedServers,
  parseServerEndpoint
} = require('../src/behavior/server-authorization');

function runNode(script, args, allowlist = '') {
  return spawnSync(process.execPath, [path.resolve(__dirname, '..', script), ...args], {
    encoding: 'utf8',
    timeout: 10000,
    env: { ...process.env, [ALLOWLIST_ENVIRONMENT_VARIABLE]: allowlist }
  });
}

test('an unset or empty allowlist denies every server', () => {
  assert.deepEqual(parseAllowedServers(undefined), []);
  assert.deepEqual(parseAllowedServers('  '), []);
  assert.equal(authorizeServer('mc.example.net', 25565, '').allowed, false);
  assert.equal(authorizeServer('mc.example.net', 25565, '').reason, 'allowlist_not_configured');
});

test('allowlist matching is exact by host and port, with case and trailing-dot normalization', () => {
  const allowlist = parseAllowedServers('MC.Example.NET., localhost');
  assert.equal(authorizeServer('mc.example.net', 25565, 'MC.Example.NET.').allowed, true);
  assert.equal(authorizeServer('localhost', 25565, 'MC.Example.NET., localhost').allowed, true);
  assert.equal(authorizeServer('sub.mc.example.net', 25565, 'mc.example.net').allowed, false);
  assert.equal(authorizeServer('mc.example.net', 25566, 'mc.example.net').allowed, false);
  assert.equal(authorizeServer('mc.example.net', 25566, 'mc.example.net:25566').allowed, true);
  assert.equal(allowlist.length, 2);
});

test('the explicitly authorized live endpoint matches only its exact host and port', () => {
  const allowlist = 'mc.gameup.ir:25565';
  assert.equal(authorizeServer('MC.GAMEUP.IR.', 25565, allowlist).allowed, true);
  assert.equal(authorizeServer('mc.gameup.ir', 25566, allowlist).allowed, false);
  assert.equal(authorizeServer('sub.mc.gameup.ir', 25565, allowlist).allowed, false);
});

test('bracketed IPv6 endpoints parse and equivalent IPv6 spellings match', () => {
  const allowlist = parseAllowedServers('[0:0:0:0:0:0:0:1]:25566, ::1');
  assert.deepEqual(allowlist, [
    { host: '::1', port: 25566 },
    { host: '::1', port: 25565 }
  ]);
  assert.equal(authorizeServer('::1', 25566, '[::1]:25566').allowed, true);
  assert.deepEqual(parseServerEndpoint('[::1]'), { host: '::1', port: 25565 });
});

test('wildcards, malformed entries, and invalid ports fail closed', () => {
  for (const value of [
    '*',
    '*.example.net',
    'mc.example.net:0',
    'mc.example.net:65536',
    'mc.example.net:not-a-port',
    'mc.example.net,,localhost'
  ]) {
    assert.throws(() => parseAllowedServers(value), undefined, value);
  }
});

test('bot startup refuses an unlisted target before creating a connection or dashboard', () => {
  const result = runNode('src/scripts/connect.js', [
    'mc.example.net', '25565', 'FILbot', '1.20.4'
  ], 'other.example.net:25565');
  assert.equal(result.error, undefined);
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stderr, /not listed in FILBOT_ALLOWED_SERVERS/);
  assert.doesNotMatch(result.stderr, /Minecraft login accepted/);
});

test('diagnostic mode refuses unlisted targets before DNS or TCP activity', () => {
  const result = runNode('tools/diagnose.js', ['192.0.2.1', '25565']);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stderr, /No authorized servers are configured/);
  assert.doesNotMatch(result.stdout, /DNS:/);
  assert.doesNotMatch(result.stdout, /TCP_CONNECTED/);
});
