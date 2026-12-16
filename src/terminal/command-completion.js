'use strict';

const LOCAL_COMMANDS = [
  'clean',
  '.clean',
  'clear',
  '.clear',
  'chat ',
  'cmd ',
  '/cmd ',
  '.move ',
  'stop',
  '.players',
  '.entities',
  'agent ',
  'ai ',
  'player analyzer full focus on',
  'player analyzer full focus off',
  'player analyzer full focus status',
  '.player analyzer full focus on',
  '.player analyzer full focus off',
  '.player analyzer full focus status',
  '.follow ',
  '.unfollow',
  '.item ',
  '.plugins',
  '.file ',
  '.help',
  'reconnect',
  '.reconnect',
  'restart',
  '.restart',
  '.exit'
];

const MOVEMENT_DIRECTIONS = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'];

function parseServerCommandInput(value) {
  const current = String(value || '');

  // Keep the legacy wrapper, but also accept native Minecraft-style input
  // such as "/creative" and "/gamemode creative".
  const wrapped = /^(\/?cmd)\s+(.*)$/i.exec(current);
  const direct = current.startsWith('/') ? { wrapper: '', query: current } : null;
  const parsed = wrapped
    ? { wrapper: `${wrapped[1]} `, query: wrapped[2] }
    : direct;

  if (!parsed) return null;

  let query = parsed.query;
  if (!query.startsWith('/')) query = `/${query}`;

  // Minecraft suggestion packets replace only the current token. Preserve
  // the command prefix (and, for wrapped input, the "cmd " UI prefix).
  const lastSpace = query.lastIndexOf(' ');
  const replacementPrefix = lastSpace >= 0
    ? query.slice(0, lastSpace + 1)
    : '/';
  return {
    prefix: parsed.wrapper + replacementPrefix,
    query
  };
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
    .map(match => {
      // The leading slash is part of the user's command prefix, not normally
      // part of Brigadier's replacement token.
      const token = prefix.endsWith('/') && match.startsWith('/') ? match.slice(1) : match;
      return prefix + token;
    });
}

module.exports = {
  LOCAL_COMMANDS,
  MOVEMENT_DIRECTIONS,
  parseServerCommandInput,
  getLocalCompletions,
  normalizeServerSuggestions
};
