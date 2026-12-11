'use strict';

const { flattenChatComponentText } = require('../behavior/chat-component-text');
const { inspectChatText } = require('./bounded-chat-text');
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;

function extractPublicPlayerMessage({ message, fallbackText, player } = {}) {
  if (typeof player !== 'string' || !PLAYER.test(player)) return null;
  let text = '';
  try {
    const component = message && typeof message === 'object' && message.json ? message.json : message;
    const inspected = inspectChatText(component);
    text = inspected.text || flattenChatComponentText(component);
  } catch (_) {}
  if (!text || text === '[object Object]') text = typeof fallbackText === 'string' ? fallbackText : '';
  text = text.replace(/§[0-9a-fk-orx]/giu, '').replace(/[\r\n\t]+/gu, ' ').replace(/\s+/gu, ' ').trim();
  const header = new RegExp('^(?:\\[[^\\]\\r\\n]{1,48}\\]\\s*){0,3}(?:<' + player +
    '>\\s*|' + player + '\\s*[:：»›|?\\-–—>]+\\s*)', 'iu');
  text = text.replace(header, '').trim();
  return text && text.length <= 256 ? text : null;
}

module.exports = { extractPublicPlayerMessage };
