'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  tokenizeFlags, parseAgentFlags, normalizeBotConfig
} = require('../src/web/bot-fleet');

test('agent flags support quoted values without invoking a shell', () => {
  assert.deepEqual(tokenizeFlags('--profile "cool-boy" --chat-mode ai --owner-only'), [
    '--profile', 'cool-boy', '--chat-mode', 'ai', '--owner-only'
  ]);
  assert.deepEqual(parseAgentFlags('--profile "cool-boy" --chat-mode ai --owner-only'), [
    '--profile', 'cool-boy', '--chat-mode', 'ai', '--owner-only'
  ]);
});

test('agent flag parser rejects unknown flags and malformed quoting', () => {
  assert.throws(() => parseAgentFlags('--profile man; touch /tmp/pwned'), /Unsupported agent flag/);
  assert.throws(() => parseAgentFlags('--profile "man'), /Unclosed quote/);
  assert.throws(() => parseAgentFlags('--auth-password secret'), /Unsupported agent flag/);
});

test('bot configuration requires an exact allowlisted server', () => {
  const env = { FILBOT_ALLOWED_SERVERS: 'mc.example.net:25565' };
  const bot = normalizeBotConfig({
    host: 'mc.example.net',
    port: 25565,
    username: 'Bot_2',
    version: '1.20.4',
    agentFlags: '--profile man --chat-mode ai'
  }, { env, root: process.cwd() });
  assert.equal(bot.host, 'mc.example.net');
  assert.equal(bot.username, 'Bot_2');
  assert.deepEqual(bot.agentFlags, ['--profile', 'man', '--chat-mode', 'ai']);
  assert.throws(() => normalizeBotConfig({
    host: 'other.example.net', port: 25565, username: 'Bot_3', version: '1.20.4'
  }, { env }), /not listed/);
});

test('bot configuration validates username, version and auth options', () => {
  const options = { env: { FILBOT_ALLOWED_SERVERS: 'mc.example.net:25565' }, root: process.cwd() };
  const base = { host: 'mc.example.net', port: 25565, username: 'Bot', version: '1.20.4' };
  assert.throws(() => normalizeBotConfig({ ...base, username: 'too-long-username-123' }, options), /Username/);
  assert.throws(() => normalizeBotConfig({ ...base, version: 'latest' }, options), /version/);
  assert.throws(() => normalizeBotConfig({ ...base, forceAuthMode: 'login' }, options), /requires auto-auth/);
});
