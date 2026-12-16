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

test('a per-bot store imports the old shared settings once and then becomes independent', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-chat-context-legacy-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const legacyFilePath = path.join(directory, 'shared.json');
  const firstPath = path.join(directory, 'bot-a', 'settings.json');
  const secondPath = path.join(directory, 'bot-b', 'settings.json');
  await fs.writeFile(legacyFilePath, JSON.stringify({ ...DEFAULT_CHAT_CONTEXT_SETTINGS, gameContext: false }));

  const first = createChatContextSettings({ filePath: firstPath, legacyFilePath });
  const second = createChatContextSettings({ filePath: secondPath, legacyFilePath });
  assert.equal(first.get().gameContext, false);
  assert.equal(second.get().gameContext, false);
  assert.equal(await fs.readFile(firstPath, 'utf8').then(value => JSON.parse(value).gameContext), false);

  await first.set('gameContext', true);
  const restartedFirst = createChatContextSettings({ filePath: firstPath, legacyFilePath });
  const restartedSecond = createChatContextSettings({ filePath: secondPath, legacyFilePath });
  assert.equal(restartedFirst.get().gameContext, true);
  assert.equal(restartedSecond.get().gameContext, false);
});

test('malformed persisted chat-context data falls back to safe defaults', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-chat-context-invalid-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'settings.json');
  await fs.writeFile(filePath, '{not-json');
  const store = createChatContextSettings({ filePath });
  assert.deepEqual(store.get(), { ...DEFAULT_CHAT_CONTEXT_SETTINGS, playerProfile: false });
});
