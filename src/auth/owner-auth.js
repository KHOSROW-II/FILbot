'use strict';

const crypto = require('node:crypto');
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const CODE_MESSAGE = /^code\s*:\s*(\d{6})$/iu;

function extractPlayerChatBody(formattedText, sender) {
  if (typeof formattedText !== 'string' || formattedText.length > 2048 || !PLAYER.test(sender || '')) return null;
  const text = formattedText
    .replace(/§[0-9a-fk-orx]/giu, '')
    .replace(/[\r\n\t]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!text || /[\x00-\x1f\x7f]/u.test(text)) return null;
  const header = new RegExp('^(?:\\[[^\\]\\r\\n]{1,48}\\]\\s*){0,4}(?:<' + sender + '>\\s*|' + sender + '\\s*[:：»›|?\\-–—>]+\\s*)', 'iu');
  const match = header.exec(text);
  return match ? text.slice(match[0].length).trim() : null;
}

function extractMentionedOwnerAuthBody(formattedText, sender, botUsername) {
  if (!PLAYER.test(sender || '') || !PLAYER.test(botUsername || '') ||
      typeof formattedText !== 'string' || formattedText.length > 2048) return null;
  // Mineflayer's message.toString() commonly contains only the message body,
  // while some servers expose a fully formatted "[rank] Name » body" string.
  // The protocol sender is resolved independently from the player-chat packet,
  // so do not require a duplicated sender header in the component text.
  const body = extractPlayerChatBody(formattedText, sender) ?? formattedText
    .replace(/§[0-9a-fk-orx]/giu, '')
    .replace(/[\r\n\t]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!body || /[\x00-\x1f\x7f]/u.test(body)) return null;
  const mention = new RegExp('^@' + botUsername + '(?=\\s|$)\\s*', 'iu');
  const match = mention.exec(body);
  return match ? body.slice(match[0].length).trim() : null;
}

function generateOwnerCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function assertOwnerCode(value) {
  if (typeof value !== 'string' || !/^\d{6}$/u.test(value)) {
    throw new TypeError('Owner auth code must contain exactly six digits');
  }
  return value;
}

function createOwnerAuth({ code = generateOwnerCode(), codeGenerator = generateOwnerCode } = {}) {
  let currentCode = assertOwnerCode(code);
  if (typeof codeGenerator !== 'function') throw new TypeError('Owner auth code generator must be a function');
  let active = true;
  let owner = null;

  function regenerate() {
    const nextCode = assertOwnerCode(codeGenerator());
    currentCode = nextCode;
    active = true;
    owner = null;
    return snapshot();
  }

  function authenticateMessage({ sender, uuid, formattedText, botUsername } = {}) {
    const body = extractMentionedOwnerAuthBody(formattedText, sender, botUsername);
    if (!body) return { status: 'not_auth_message' };
    const match = CODE_MESSAGE.exec(body);
    if (!match) return { status: /^code\s*:/iu.test(body) ? 'invalid_format' : 'not_auth_message' };
    if (!PLAYER.test(sender || '') || typeof uuid !== 'string' || !uuid) return { status: 'invalid_sender' };
    if (!active) return { status: 'inactive' };
    const supplied = Buffer.from(match[1]);
    const expected = Buffer.from(currentCode);
    if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return { status: 'invalid_code' };
    owner = Object.freeze({ username: sender, uuid: uuid.toLowerCase() });
    active = false;
    return { status: 'authenticated', owner: { ...owner } };
  }

  function isOwner({ sender, uuid } = {}) {
    return Boolean(owner && typeof sender === 'string' && typeof uuid === 'string' &&
      owner.username.toLowerCase() === sender.toLowerCase() && owner.uuid === uuid.toLowerCase());
  }

  function snapshot() {
    return { code: currentCode, status: active ? 'Active' : 'Inactive', authenticated: Boolean(owner),
      owner: owner ? { ...owner } : null };
  }

  function display() {
    const state = snapshot();
    return 'Code: ' + state.code + ' [' + state.status + ']' +
      (state.owner ? ' | Authenticated: ' + state.owner.username : ' | Owner: not authenticated');
  }

  return Object.freeze({ authenticateMessage, isOwner, snapshot, display, regenerate });
}

function shouldAcceptOwnerOnlyChat({
  ownerOnly = false,
  isPlayerMessage = false,
  sender = null,
  isAuthenticatedOwnerOnline
} = {}) {
  if (ownerOnly !== true || isPlayerMessage !== true) return true;
  if (!PLAYER.test(sender || '') || typeof isAuthenticatedOwnerOnline !== 'function') return false;
  try {
    return isAuthenticatedOwnerOnline(sender) === true;
  } catch (_) {
    return false;
  }
}

module.exports = { createOwnerAuth, shouldAcceptOwnerOnlyChat, extractPlayerChatBody, extractMentionedOwnerAuthBody };
