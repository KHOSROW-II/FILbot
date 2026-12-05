'use strict';

const LOCAL_COMMANDS = [
  'chat ',
  'cmd ',
  '/cmd ',
  '.move ',
  'stop',
  '.players',
  '.follow ',
  '.unfollow',
  '.item ',
  '.plugins',
  '.file ',
  '.help',
  '.exit'
];

const MOVEMENT_DIRECTIONS = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'];

function parseServerCommandInput(value) {
  const match = /^(\/?cmd)(?:\s+(.*))?$/i.exec(String(value || ''));
  if (!match || match[2] === undefined) return null;

  const prefix = `${match[1]} `;
  let query = match[2];
  if (!query.startsWith('/')) query = `/${query}`;
  if (query === '/') query = '/';
  return { prefix, query };
}

function getLocalCompletions(value, playerNames = [], fileNames = []) {
  const current = String(value || '');
  const lower = current.toLowerCase();

  const moveMatch = /^(\.move\s+)(.*)$/i.exec(current);
  if (moveMatch) {
    return MOVEMENT_DIRECTIONS
      .filter(item => item.startsWith(moveMatch[2].toLowerCase()))
      .map(item => moveMatch[1] + item);
  }

  const followMatch = /^(\.follow\s+)(.*)$/i.exec(current);
  if (followMatch) {
    return playerNames
      .filter(name => name.toLowerCase().startsWith(followMatch[2].toLowerCase()))
      .map(name => followMatch[1] + name);
  }

  const fileMatch = /^(\.file\s+)(.*)$/i.exec(current);
  if (fileMatch) {
    return fileNames
      .filter(name => name.toLowerCase().startsWith(fileMatch[2].toLowerCase()))
      .map(name => fileMatch[1] + name);
  }

  return LOCAL_COMMANDS.filter(item => item.toLowerCase().startsWith(lower));
}

function normalizeServerSuggestions(result, prefix) {
  if (!Array.isArray(result)) return [];
  return result
    .map(entry => typeof entry === 'string' ? entry : entry && entry.match)
    .filter(match => typeof match === 'string' && match.length > 0)
    .map(match => prefix + match);
}

module.exports = {
  LOCAL_COMMANDS,
  MOVEMENT_DIRECTIONS,
  parseServerCommandInput,
  getLocalCompletions,
  normalizeServerSuggestions
};
