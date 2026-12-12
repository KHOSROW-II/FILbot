'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  DEFAULT_CHAT_CONTEXT_SETTINGS,
  normalizeChatContextSettings,
  createChatContextSettings
} = require('../src/ai/chat-context-settings');

test('chat-context settings default to enabled context except player-profile transfer', () => {
  assert.deepEqual(normalizeChatContextSettings(null), { ...DEFAULT_CHAT_CONTEXT_SETTINGS });
  assert.equal(Object.hasOwn(DEFAULT_CHAT_CONTEXT_SETTINGS, 'playerProfile'), false);
});

test('chat-context settings persist atomically and reject unknown or non-boolean switches', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-chat-context-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'settings.json');
  const store = createChatContextSettings({ filePath });
  assert.equal(store.get().conversationHistory, true);
  assert.equal(store.get().playerProfile, false);

  const updated = await store.set('conversationHistory', false);
  assert.equal(updated.conversationHistory, false);
  assert.equal(updated.playerProfile, false);
  assert.equal(await fs.stat(filePath).then(stat => stat.mode & 0o077), 0);

  const reopened = createChatContextSettings({ filePath });
  assert.equal(reopened.get().conversationHistory, false);
  assert.equal(reopened.get().socialMemory, true);
  await assert.rejects(reopened.set('playerProfile', true), /Invalid AI chat-context setting/);
  await assert.rejects(reopened.set('gameContext', 'off'), /Invalid AI chat-context setting/);
});

test('malformed persisted chat-context data falls back to safe defaults', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-chat-context-invalid-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'settings.json');
  await fs.writeFile(filePath, '{not-json');
  const store = createChatContextSettings({ filePath });
  assert.deepEqual(store.get(), { ...DEFAULT_CHAT_CONTEXT_SETTINGS, playerProfile: false });
});
