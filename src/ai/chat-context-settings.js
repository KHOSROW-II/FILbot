'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_CHAT_CONTEXT_SETTINGS = Object.freeze({
  conversationHistory: true,
  socialMemory: true,
  gameContext: true,
  capabilities: true,
  botAffect: true
});
const CHAT_CONTEXT_SETTING_KEYS = Object.freeze(Object.keys(DEFAULT_CHAT_CONTEXT_SETTINGS));

function normalizeChatContextSettings(value) {
  const result = { ...DEFAULT_CHAT_CONTEXT_SETTINGS };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const key of CHAT_CONTEXT_SETTING_KEYS) {
    if (typeof value[key] === 'boolean') result[key] = value[key];
  }
  return result;
}

function createChatContextSettings({ filePath = path.resolve(process.cwd(), 'data/ai/chat-context-settings.json') } = {}) {
  if (typeof filePath !== 'string' || !filePath.trim() || filePath.length > 2048) {
    throw new TypeError('Invalid AI chat-context settings path');
  }
  filePath = path.resolve(filePath);
  let settings = { ...DEFAULT_CHAT_CONTEXT_SETTINGS };
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    settings = normalizeChatContextSettings(parsed);
  } catch (error) {
    if (!error || error.code !== 'ENOENT') {
      // Invalid or partially-written settings must never prevent the bot from
      // starting; safe defaults are used until an operator saves valid values.
      settings = { ...DEFAULT_CHAT_CONTEXT_SETTINGS };
    }
  }

  function get() {
    return { ...settings, playerProfile: false };
  }

  async function set(key, enabled) {
    if (!CHAT_CONTEXT_SETTING_KEYS.includes(key) || typeof enabled !== 'boolean') {
      throw new TypeError('Invalid AI chat-context setting');
    }
    const next = { ...settings, [key]: enabled };
    const directory = path.dirname(filePath);
    const temporary = filePath + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
    await fsp.mkdir(directory, { recursive: true, mode: 0o700 });
    try {
      await fsp.writeFile(temporary, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await fsp.rename(temporary, filePath);
      try { await fsp.chmod(filePath, 0o600); } catch (_) {}
      settings = next;
      return get();
    } catch (error) {
      try { await fsp.unlink(temporary); } catch (_) {}
      throw error;
    }
  }

  return Object.freeze({ get, set, filePath });
}

module.exports = {
  DEFAULT_CHAT_CONTEXT_SETTINGS,
  CHAT_CONTEXT_SETTING_KEYS,
  normalizeChatContextSettings,
  createChatContextSettings
};
