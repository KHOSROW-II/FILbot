'use strict';

const PLAYER_NAME = /^[A-Za-z0-9_]{1,16}$/u;
const { flattenChatComponentText } = require('../behavior/chat-component-text');
const DEFAULT_RANK_PRIORITIES = Object.freeze({
  OWNER: 1200, FOUNDER: 1200, ROOT: 1150, COOWNER: 1100,
  ADMIN: 1000, ADMINISTRATOR: 1000, HEADADMIN: 1050, MANAGER: 950,
  SUPREME: 900, SUPREMEPLUS: 925, SRMOD: 850, MODERATOR: 800, MOD: 800,
  HELPER: 700, SUPPORT: 650, STAFF: 650,
  MVP: 500, VIP: 450, PREMIUM: 400, ELITE: 400,
  MEMBER: 100, PLAYER: 50, DEFAULT: 0, GUEST: 0
});

function normalizeRankKey(value) {
  return String(value || '').replace(/§[0-9a-fk-orx]/giu, '').replace(/[\[\]{}]/gu, '')
    .normalize('NFKC').toUpperCase().replace(/[^A-Z0-9+]/gu, '');
}

function parseRankPriorityOverrides(value) {
  const output = {};
  if (typeof value !== 'string' || !value.trim()) return output;
  for (const entry of value.split(',')) {
    const match = /^\s*([A-Za-z0-9+ _-]{1,48})\s*=\s*(-?\d{1,6})\s*$/u.exec(entry);
    if (!match) continue;
    const key = normalizeRankKey(match[1]);
    const priority = Number(match[2]);
    if (key && Number.isSafeInteger(priority)) output[key] = priority;
  }
  return output;
}

function rankPriorityFor(rank, overrides = null) {
  const key = normalizeRankKey(rank);
  if (!key) return { value: null, source: 'unknown' };
  const custom = overrides && Object.hasOwn(overrides, key) ? overrides[key] : undefined;
  if (Number.isSafeInteger(custom)) return { value: custom, source: 'configured' };
  if (Object.hasOwn(DEFAULT_RANK_PRIORITIES, key)) {
    return { value: DEFAULT_RANK_PRIORITIES[key], source: 'built_in_heuristic' };
  }
  return { value: null, source: 'unknown' };
}

const TOOL = (name, description) => ({
  type: 'function',
  function: {
    name,
    description,
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false }
  }
});

const READ_TOOLS = Object.freeze([
  TOOL('inspect_world', 'Read the live Minecraft world snapshot: bot location and state, health, hunger, inventory, nearby players/entities, nearby blocks, and the block in view. Use for questions or paraphrases such as "where are you?", "what are you carrying?", "check your inventory", "what is around us?", "who is nearby?", "give me your status", or "look around". Read-only; never changes the world.'),
  TOOL('server_command_suggestions', 'Use only when a player explicitly asks to list or search available server commands. Suggestions are optional and informational; never use tab completion to validate a requested command or as a prerequisite to execution. An empty or unavailable result does not mean a command cannot be run.'),
  TOOL('list_players', 'List every online player with the tab-list display name and rank prefix when the server exposes it through player displayName, scoreboard team prefix, or visible chat prefix. Include rankSource and report unknown when no prefix is visible. This is read-only and does not infer permissions or private data.'),
  TOOL('inspect_inventory', 'Read only the bot inventory: item names, stack counts, slots, total item count, empty inventory slots, and held item. Use for inventory or equipment questions instead of sending the full world snapshot.')
]);
const LOCATE_PLAYER_TOOL = Object.freeze({
  type: 'function',
  function: {
    name: 'locate_player',
    description: 'Find one online player in the current server roster. Returns their visible coordinates and distance when the entity is loaded, plus any rank prefix visible in the tab list. Does not teleport or track them.',
    parameters: {
      type: 'object',
      properties: { player: { type: 'string', minLength: 1, maxLength: 16 } },
      required: ['player'],
      additionalProperties: false
    }
  }
});
const NAVIGATE_TOOL = Object.freeze({
  type: 'function',
  function: {
    name: 'navigate_to',
    description: 'Navigate to a requested block coordinate using the local Mineflayer A* pathfinder. Coordinates must be within 64 blocks of the bot. This uses locally observed chunks and normal player movement; it does not issue server commands, teleport, break blocks, or place blocks.',
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'integer', minimum: -30000000, maximum: 30000000 },
        y: { type: 'integer', minimum: -64, maximum: 320 },
        z: { type: 'integer', minimum: -30000000, maximum: 30000000 }
      },
      required: ['x', 'y', 'z'],
      additionalProperties: false
    }
  }
});
const FIND_BLOCKS_TOOL = Object.freeze({
  type: 'function',
  function: {
    name: 'find_nearby_blocks',
    description: 'Search the currently loaded world around the bot for a named block (for example oak_log, chest, iron_ore). Bounded read-only search; radius is 1–16 blocks and at most 16 matches are returned. This does not load chunks or modify blocks.',
    parameters: {
      type: 'object',
      properties: {
        block: { type: 'string', minLength: 1, maxLength: 64 },
        radius: { type: 'integer', minimum: 1, maximum: 16 },
        count: { type: 'integer', minimum: 1, maximum: 16 }
      },
      required: ['block'],
      additionalProperties: false
    }
  }
});
const COMMAND_TOOL = Object.freeze({
  type: 'function',
  function: {
    name: 'run_server_command',
    description: 'Execute one Minecraft server command as this bot player, not as console, when the requesting player clearly asks for one. The runtime Owner-only/Public access policy decides who may use this tool. Send the command with the bot account’s normal server permissions. Do not query tab completion or server_command_suggestions first; a missing or empty suggestions list never blocks execution. Never claim permission is missing unless the application returns not_authorized or the Minecraft server explicitly rejects the command.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', minLength: 1, maxLength: 256, description: 'A single Minecraft command, with or without the leading slash.' }
      },
      required: ['command'],
      additionalProperties: false
    }
  }
});
const SOCIAL_TOOL = Object.freeze({
  type: 'function',
  function: {
    name: 'start_social_conversation',
    description: 'Send one short, natural, public first-contact message to another online player when any player asks to socialize or make friends. Choose a player other than the requester and bot, or set target="auto" for an eligible online player. Set continueOnSilence=true only for a general meet-people request; after 20 seconds without a response the runtime may make at most one further attempt with a different eligible player. Leave it false for a named target or one-off message. Opt-outs and cooldowns are enforced.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', minLength: 1, maxLength: 16, description: 'Online player name, or auto to choose an eligible player other than the requester and bot.' },
        message: { type: 'string', minLength: 1, maxLength: 160 },
        continueOnSilence: { type: 'boolean', description: 'True only for a general friend-making request, not a named target or one-off message.' }
      },
      required: ['target', 'message'],
      additionalProperties: false
    }
  }
});
const REQUEST_TPA_TOOL = TOOL('request_tpa', 'Send a standard /tpa request from the bot account to the player who asked. This is a narrow, supported player action available to every online player; it does not grant arbitrary command execution.');
const GREET_HIGHEST_RANKED_TOOL = TOOL('greet_highest_ranked_player', 'Find the highest-ranked online player using the visible rank prefix and the configured rank priority order, then send one short greeting. If rank coverage or ordering is insufficient, report that instead of guessing.');
const SEND_PLAYER_MESSAGE_TOOL = Object.freeze({
  type: 'function',
  function: {
    name: 'send_player_message',
    description: 'Send one short, user-requested public message to a specific online player using the server mention format. Available to all players. Does not send commands, impersonate the target, or continue unsolicited conversations.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', minLength: 1, maxLength: 16 },
        message: { type: 'string', minLength: 1, maxLength: 140 }
      },
      required: ['target', 'message'],
      additionalProperties: false
    }
  }
});
const BUILD_TOOL = Object.freeze({
  type: 'function',
  function: {
    name: 'build_blocks',
    description: 'Place a small structure in Creative mode using only safe full-cube blocks and empty target positions. This tool never destroys or replaces blocks. Provide at most 64 blocks; each x/y/z is an integer offset from the bot current block position (x/z within 8 blocks; y from -1 to +4). Plan the complete layout yourself; do not tell the player how to build it instead. Use ordinary blocks such as oak_planks, stone, glass, bricks or cobblestone. Avoid enclosing players, blocking exits, hazardous blocks, and protected areas. Check the world first and verify the result.',
    parameters: {
      type: 'object',
      properties: {
        blocks: {
          type: 'array', minItems: 1, maxItems: 64,
          items: {
            type: 'object',
            properties: {
              block: { type: 'string', minLength: 1, maxLength: 64 },
              x: { type: 'integer', minimum: -8, maximum: 8 },
              y: { type: 'integer', minimum: -1, maximum: 4 },
              z: { type: 'integer', minimum: -8, maximum: 8 }
            },
            required: ['block', 'x', 'y', 'z'],
            additionalProperties: false
          }
        }
      },
      required: ['blocks'],
      additionalProperties: false
    }
  }
});
const CONTROL_TOOLS = Object.freeze([
  TOOL('follow_me', 'Start following the player who sent this message, using the existing safe pathfinder. Match intent, not exact wording: "follow me", "come with me", "come along", "stay with me", "keep up with me", "stick with me", "accompany me", or "walk after me". Execute only when the player is clearly asking the bot to accompany/follow them now. Never choose another player.'),
  TOOL('stop_following_me', 'Stop following this sender, but only if this exact player is the current follow target. Match clear requests such as "stop following me", "leave me alone", "dont chase me", "stay there", or "quit trailing me". Never stop following a different player.'),
  TOOL('look_at_me', 'Turn the bot toward this sender. Match requests such as "look at me", "face me", "turn toward me", "look this way", or "pay attention to me". Do not select another player.')
]);

function componentText(value, maxLength = 96) {
  if (value === null || value === undefined) return null;
  let text = null;
  try {
    if (typeof value === 'string') text = value;
    else if (typeof value.toString === 'function') {
      const rendered = value.toString();
      if (typeof rendered === 'string' && rendered !== '[object Object]') text = rendered;
    }
  } catch (_) {}
  if (!text) {
    try { text = flattenChatComponentText(value); } catch (_) {}
  }
  if (typeof text !== 'string') return null;
  text = text.replace(/§[0-9a-fk-orx]/giu, '').replace(/[\x00-\x1f\x7f]/gu, '').replace(/\s+/gu, ' ').trim();
  return text ? text.slice(0, maxLength) : null;
}

function playerTeam(bot, username) {
  const direct = bot && bot.teamMap && bot.teamMap[username];
  if (direct) return direct;
  const teams = Object.values(bot && bot.teams || {});
  return teams.find(team => Array.isArray(team && team.members) &&
    team.members.some(member => typeof member === 'string' && member.toLowerCase() === username.toLowerCase())) || null;
}

function playerRankDetails(bot, player, rankPriorities = null) {
  const username = player && player.username;
  const team = PLAYER_NAME.test(username || '') ? playerTeam(bot, username) : null;
  const teamPrefix = componentText(team && team.prefix, 64);
  const teamSuffix = componentText(team && team.suffix, 64);
  const listScoreboard = bot && bot.scoreboard && bot.scoreboard.list;
  const scoreboardItem = listScoreboard && listScoreboard.itemsMap && listScoreboard.itemsMap[username];
  const scoreboardDisplayName = componentText(scoreboardItem && scoreboardItem.displayName, 96);
  let displayName = scoreboardDisplayName || componentText(player && player.displayName, 96);
  if (!displayName && team && typeof team.displayName === 'function') {
    try { displayName = componentText(team.displayName(username), 96); } catch (_) {}
  }
  let displayPrefix = null, displaySuffix = null;
  if (displayName) {
    const normalizedName = String(username || '').toLowerCase();
    const nameIndex = displayName.toLowerCase().indexOf(normalizedName);
    if (nameIndex > 0) {
      const rawPrefix = displayName.slice(0, nameIndex).replace(/[|»›:]+\s*$/u, '').trim();
      displayPrefix = rawPrefix.slice(0, 64) || null;
    }
    if (nameIndex >= 0) {
      const afterName = displayName.slice(nameIndex + normalizedName.length).trim();
      const bracket = /^\[[^\]]{1,40}\]/u.exec(afterName);
      if (bracket) displaySuffix = bracket[0];
    } else {
      const bracket = /^\[[^\]]{1,40}\]/u.exec(displayName);
      if (bracket) displayPrefix = bracket[0];
    }
  }
  const teamParts = [teamPrefix, teamSuffix].filter(Boolean);
  const observedChatPrefix = bot && bot._filbotChatRankPrefixes instanceof Map
    ? bot._filbotChatRankPrefixes.get(String(username || '').toLowerCase()) || null : null;
  const rank = teamParts.length ? teamParts.join(' ') : displayPrefix || displaySuffix || observedChatPrefix || 'unknown';
  const rankSource = teamPrefix && teamSuffix ? 'scoreboard_team_prefix_suffix'
    : teamPrefix ? 'scoreboard_team_prefix'
      : teamSuffix ? 'scoreboard_team_suffix'
        : displayPrefix || displaySuffix
          ? (scoreboardDisplayName ? 'scoreboard_list_display_name' : 'tab_list_display_name')
          : observedChatPrefix ? 'chat_message_prefix' : 'unknown';
  const rankOrder = rankPriorityFor(rank, rankPriorities);
  return {
    rank, rankSource, rankPriority: rankOrder.value, rankPrioritySource: rankOrder.source, displayName,
    team: componentText(team && (team.team || team.name), 64),
    teamPrefix, teamSuffix
  };
}

function observePlayerChatPrefix(bot, username, formattedMessage) {
  if (!bot || !PLAYER_NAME.test(username || '') || formattedMessage === null || formattedMessage === undefined) return null;
  const rendered = componentText(formattedMessage, 320);
  if (!rendered) return null;
  const nameIndex = rendered.toLowerCase().indexOf(username.toLowerCase());
  if (nameIndex < 1 || nameIndex > 64) return null;
  const afterName = rendered.slice(nameIndex + username.length);
  if (!/^\s*(?::|»|›|\||\?)\s*/u.test(afterName)) return null;
  const prefix = rendered.slice(0, nameIndex).trim().replace(/[|»›:?]+$/u, '').trim();
  if (!prefix || prefix.length > 48 || /[\r\n\x00-\x1f\x7f]/u.test(prefix)) return null;
  if (!bot._filbotChatRankPrefixes || !(bot._filbotChatRankPrefixes instanceof Map)) {
    Object.defineProperty(bot, '_filbotChatRankPrefixes', { configurable: true, enumerable: false, writable: true, value: new Map() });
  }
  const cache = bot._filbotChatRankPrefixes;
  cache.set(username.toLowerCase(), prefix);
  while (cache.size > 256) cache.delete(cache.keys().next().value);
  return prefix;
}

function inspectInventory(bot) {
  if (!bot || !bot.inventory || typeof bot.inventory.items !== 'function') {
    return { status: 'unavailable', reason: 'inventory_unavailable' };
  }
  let items = [];
  try {
    items = bot.inventory.items().filter(item => item && typeof item.name === 'string' &&
      Number.isSafeInteger(item.count) && item.count > 0).slice(0, 48)
      .map(item => ({
        name: safeName(item.name),
        count: Math.min(2304, item.count),
        slot: Number.isInteger(item.slot) && item.slot >= 0 ? item.slot : null
      }));
  } catch (_) {
    return { status: 'unavailable', reason: 'inventory_read_failed' };
  }
  const slots = Array.isArray(bot.inventory.slots) ? bot.inventory.slots.slice(9, 45) : null;
  const held = bot.heldItem;
  return {
    status: 'ok',
    stackCount: items.length,
    totalItems: items.reduce((total, item) => total + item.count, 0),
    emptySlots: slots ? slots.filter(item => !item).length : null,
    heldItem: held ? { name: safeName(held.name), count: Number.isSafeInteger(held.count) ? held.count : null } : null,
    items
  };
}

function listOnlinePlayers(bot, rankPriorities = null) {
  if (!bot || !bot.players || typeof bot.players !== 'object') return { status: 'unavailable', reason: 'player_roster_unavailable' };
  const players = Object.values(bot.players)
    .filter(player => player && PLAYER_NAME.test(player.username || '') &&
      player.username.toLowerCase() !== String(bot.username || '').toLowerCase())
    .sort((a, b) => a.username.localeCompare(b.username))
    .map(player => {
      const rank = playerRankDetails(bot, player, rankPriorities);
      const gamemode = Number.isInteger(player.gamemode)
        ? (['survival', 'creative', 'adventure', 'spectator'][player.gamemode] || 'unknown')
        : 'unknown';
      return {
        name: player.username,
        rank: rank.rank,
        rankSource: rank.rankSource,
        rankPriority: rank.rankPriority,
        rankPrioritySource: rank.rankPrioritySource,
        displayName: rank.displayName,
        team: rank.team,
        teamPrefix: rank.teamPrefix,
        teamSuffix: rank.teamSuffix,
        visible: Boolean(player.entity && player.entity.position),
        position: player.entity && player.entity.position ? position(player.entity.position) : null,
        distance: player.entity && player.entity.position && bot.entity && bot.entity.position
          ? distance(bot.entity.position, player.entity.position) : null,
        gamemode,
        ping: Number.isFinite(player.ping) && player.ping >= 0 ? Math.round(player.ping) : null
      };
    });
  return { status: 'ok', onlineCount: players.length, players, ranksMayBeUnknown: players.some(player => player.rank === 'unknown') };
}

function round(value, places = 2) {
  if (!Number.isFinite(value)) return null;
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
}
function position(value) {
  if (!value || ![value.x, value.y, value.z].every(Number.isFinite)) return null;
  return { x: round(value.x), y: round(value.y), z: round(value.z) };
}
function distance(a, b) {
  if (!a || !b) return null;
  return round(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
}
function safeName(value) {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/[\x00-\x1f\x7f]/gu, '').slice(0, 64);
  return clean || null;
}
function gameMode(bot) {
  const value = bot && bot.game && bot.game.gameMode;
  if (typeof value === 'number') return ['survival', 'creative', 'adventure', 'spectator'][value] || 'unknown';
  return ['survival', 'creative', 'adventure', 'spectator'].includes(value) ? value : 'unknown';
}
function blockSummary(block) {
  if (!block) return null;
  return { name: safeName(block.name), position: position(block.position), diggable: block.diggable === true };
}
function inspectWorld(bot, rankPriorities = null) {
  if (!bot || !bot.entity || !bot.entity.position) return { status: 'unavailable', reason: 'not_spawned' };
  const self = bot.entity.position;
  const selfPosition = position(self);
  const items = [];
  try {
    for (const item of (bot.inventory && typeof bot.inventory.items === 'function' ? bot.inventory.items() : []).slice(0, 48)) {
      if (!item || typeof item.name !== 'string' || !Number.isSafeInteger(item.count) || item.count < 1) continue;
      items.push({ name: safeName(item.name), count: Math.min(2304, item.count) });
    }
  } catch (_) {}

  const players = [];
  try {
    for (const player of Object.values(bot.players || {})) {
      if (!player || player.username === bot.username || !PLAYER_NAME.test(player.username || '')) continue;
      const playerPosition = player.entity && player.entity.position;
      players.push({
        name: player.username,
        ...playerRankDetails(bot, player, rankPriorities),
        visible: Boolean(playerPosition),
        distance: playerPosition ? distance(self, playerPosition) : null,
        position: playerPosition ? position(playerPosition) : null
      });
    }
  } catch (_) {}
  players.sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity));

  const entities = [];
  try {
    for (const entity of Object.values(bot.entities || {})) {
      if (!entity || entity === bot.entity || !entity.position || entity.username) continue;
      const d = distance(self, entity.position);
      if (d === null || d > 24) continue;
      entities.push({
        name: safeName(entity.name || entity.type || (typeof entity.displayName === 'string' ? entity.displayName : 'unknown')),
        type: safeName(entity.type || 'unknown'),
        distance: d,
        relative: {
          x: round(entity.position.x - self.x),
          y: round(entity.position.y - self.y),
          z: round(entity.position.z - self.z)
        }
      });
    }
  } catch (_) {}
  entities.sort((a, b) => a.distance - b.distance);

  let lookingAt = null;
  try {
    if (typeof bot.blockAtCursor === 'function') lookingAt = blockSummary(bot.blockAtCursor(6));
  } catch (_) {}
  let groundBlock = null;
  try {
    if (typeof self.offset === 'function' && typeof bot.blockAt === 'function') {
      groundBlock = blockSummary(bot.blockAt(self.offset(0, -0.1, 0)));
    }
  } catch (_) {}

  const nearbyBlocks = {};
  try {
    if (typeof self.offset === 'function' && typeof bot.blockAt === 'function') {
      const baseX = Math.floor(self.x), baseY = Math.floor(self.y), baseZ = Math.floor(self.z);
      for (let dx = -2; dx <= 2; dx++) {
        for (let dy = -1; dy <= 2; dy++) {
          for (let dz = -2; dz <= 2; dz++) {
            const block = bot.blockAt(self.offset(baseX + dx - self.x, baseY + dy - self.y, baseZ + dz - self.z));
            if (!block || !block.name || block.name === 'air' || block.name === 'cave_air' || block.name === 'void_air') continue;
            nearbyBlocks[block.name] = (nearbyBlocks[block.name] || 0) + 1;
          }
        }
      }
    }
  } catch (_) {}

  const time = bot.time && typeof bot.time === 'object' ? {
    day: Number.isSafeInteger(bot.time.day) ? bot.time.day : null,
    timeOfDay: Number.isFinite(bot.time.timeOfDay) ? bot.time.timeOfDay : null
  } : null;
  const abilities = bot.abilities && typeof bot.abilities === 'object' ? {
    mayFly: bot.abilities.mayFly === true,
    flying: bot.abilities.flying === true
  } : null;

  return {
    status: 'ok',
    self: {
      name: safeName(bot.username),
      position: selfPosition,
      onGround: bot.entity.onGround === true,
      inWater: bot.entity.isInWater === true,
      gameMode: gameMode(bot),
      dimension: safeName(bot.game && bot.game.dimension),
      health: Number.isFinite(bot.health) ? round(bot.health) : null,
      food: Number.isFinite(bot.food) ? round(bot.food) : null,
      oxygen: Number.isFinite(bot.oxygenLevel) ? round(bot.oxygenLevel) : null,
      abilities
    },
    weather: { raining: bot.isRaining === true, thunder: round(bot.thunderState || 0) },
    time,
    inventory: items,
    // This is the online roster, not just entities currently in render distance.
    // Visibility and coordinates are explicitly nullable.
    players: players.slice(0, 64),
    entities: entities.slice(0, 24),
    blocks: {
      lookingAt,
      underfoot: groundBlock,
      nearbyCounts: Object.entries(nearbyBlocks).sort((a, b) => b[1] - a[1]).slice(0, 24)
        .map(([name, count]) => ({ name: safeName(name), count }))
    }
  };
}

function createGameTools({
  getBot,
  isReady = () => false,
  canControl = () => false,
  canRunCommands = () => false,
  canUseTool = ({ name, sender, bound }) =>
    name !== 'run_server_command' || canRunCommands({ sender, bound }),
  getFollowTarget = () => null,
  followPlayer = () => {},
  stopMovement = () => {},
  canSocialize = () => false,
  canBuild = () => false,
  navigateTo = async () => ({ status: 'unavailable' }),
  rankPriorities = null,
  sendPublicMessage = () => false,
  sendServerCommand = null,
  withBuildLock = async operation => operation(),
  isSocialOptedOut = async () => false,
  getSocialPreference = async () => null,
  noteAffect = () => {},
  onSocialNoResponse = () => {},
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  socialReplyTimeoutMs = 20000
} = {}) {
  if (typeof getBot !== 'function' || typeof isReady !== 'function' ||
      typeof canControl !== 'function' || typeof canRunCommands !== 'function' || typeof canUseTool !== 'function' || typeof getFollowTarget !== 'function' ||
      typeof followPlayer !== 'function' || typeof stopMovement !== 'function' ||
      typeof canSocialize !== 'function' || typeof canBuild !== 'function' || typeof navigateTo !== 'function' ||
      typeof sendPublicMessage !== 'function' || (sendServerCommand !== null && typeof sendServerCommand !== 'function') || typeof withBuildLock !== 'function' || typeof isSocialOptedOut !== 'function' || typeof getSocialPreference !== 'function' ||
      typeof noteAffect !== 'function' || typeof onSocialNoResponse !== 'function' || typeof now !== 'function' ||
      typeof setTimer !== 'function' || typeof clearTimer !== 'function' ||
      !Number.isInteger(socialReplyTimeoutMs) || socialReplyTimeoutMs < 1000 || socialReplyTimeoutMs > 120000) {
    throw new TypeError('Invalid game tool runtime');
  }

  const socialCooldowns = new Map();
  const playerMessageCooldowns = new Map();
  const tpaCooldowns = new Map();
  const socialPending = new Map();
  let socialGlobalAt = 0;
  let closed = false;

  function toolAccessAllowed(name, sender, bound = false) {
    try {
      return canUseTool({ name, sender, bound, isOwner: canRunCommands({ sender, bound }) }) === true;
    } catch (_) {
      return false;
    }
  }

  function definitions({ sender, bound = false, message = '' } = {}) {
    // The catalog remains request-scoped. It is not broadcast into chat; these
    // patterns only expose local tools relevant to the current natural-language intent.
    const text = typeof message === 'string' ? message.normalize('NFKC').toLowerCase() : '';
    const isOwner = canRunCommands({ sender, bound });
    const canAccessTool = name => toolAccessAllowed(name, sender, bound);
    const tpaCommand = /(?:^|[\s"'])\/{1,2}tpa\s+@?([a-z0-9_]{1,16})(?=$|[\s"'])/iu.exec(text);
    const directTpa = /(?:\b(?:send|make|request|issue)\b.{0,55}\b(?:tpa|teleport\s+request)\b.{0,55}\b(?:to me|to myself|for me|to you)\b|\b(?:tpa|teleport)\s+request\b.{0,55}\b(?:to me|for me)\b|درخواست\s*(?:تی\s*پی|تلپورت).{0,45}(?:به\s*من|برام)|(?:تی\s*پی|tpa)\s*(?:بده|بفرست).{0,35}(?:من|خودم))/iu.test(text) ||
      Boolean(tpaCommand && typeof sender === 'string' && tpaCommand[1].toLowerCase() === sender.toLowerCase());
    if (directTpa) return [REQUEST_TPA_TOOL];

    if (/(?:\b(?:say\s+(?:hi|hello)|greet|send\s+(?:a\s+)?greeting)\b.{0,90}\b(?:highest|top|most\s+senior|highest[- ]ranked)\b|\b(?:highest|top|most\s+senior|highest[- ]ranked)\b.{0,90}\b(?:say\s+(?:hi|hello)|greet)\b|به\s*(?:بالاترین|ارشدترین)\s*رنک.{0,50}(?:سلام|سلام\s*کن))/iu.test(text)) {
      return [GREET_HIGHEST_RANKED_TOOL];
    }

    const commandDiscussion = /^(?:(?:what does|what is|explain|describe|how does|how do i use|tell me about)\s+)?\/{1,2}[a-z][a-z0-9:_-]*(?:\s+do)?[?!. ]*$/iu.test(text) ||
      /^(?:این\s+)?(?:دستور|کامند)\s+.{1,48}(?:چیست|چیه|چیکار\s+می‌کند|چه\s+کاری\s+می‌کند)[؟?!. ]*$/u.test(text);
    const commandIntent = !commandDiscussion && (
      /(?:^|[\s:"'])\/{1,2}[a-z][a-z0-9:_-]*/iu.test(text) ||
      /\b(?:run|execute|send|issue|try|use|perform)\b.{0,70}\b(?:server\s+)?commands?\b|\b(?:commands?|slash\s+commands?)\b.{0,70}\b(?:run|execute|send|issue|try|use)\b/iu.test(text) ||
      /\b(?:accept|approve)\s+(?:(?:my|the|this)\s+)?(?:tpa|teleport(?:ation)?)\s+requests?\b/iu.test(text) ||
      /(?:دستور|کامند).{0,80}(?:اجرا|بزن|ارسال|امتحان|استفاده)|(?:اجرا|بزن|ارسال|امتحان|استفاده).{0,80}(?:دستور|کامند)/u.test(text)
    );
    // Owners often describe the desired server-side change without saying "command".
    // Expose the command tool for these action verbs so the model can translate intent
    // into a command; never expose it to non-owners.
    const naturalServerAction = !commandDiscussion && (
      /\b(?:teleport|tp|summon|spawn|warp|home|fly|gamemode|game\s*mode|weather|time|difficulty|effect|enchant|kick|ban|mute|unmute|whitelist|op|deop|restart|heal|feed)\b/iu.test(text) ||
      /\b(?:set|change|switch|toggle|enable|disable|clear|grant)\b.{0,48}\b(?:gamemode|game\s*mode|mode|difficulty|weather|time|spawn|home|fly|effect|enchant|permission|operator|op|inventory|creative|survival|adventure|spectator)\b/iu.test(text) ||
      /\bgive\s+(?:me|[a-z0-9_]{1,16})\s+(?:\d+\s+)?(?:diamond(?:s)?|iron(?:_ingot| ingot)?|gold(?:_ingot| ingot)?|emerald(?:s)?|netherite|stone|cobblestone|oak_planks|bread|food|blocks?|items?|tools?)\b/iu.test(text) ||
      /\bmake\s+(?:me\s+)?(?:creative|survival|adventure|spectator|op|operator|night|day)\b/iu.test(text) ||
      /\b(?:stop\s+(?:the\s+)?server|send\s+me\s+(?:to|into)\s+(?:spawn|home|warp))\b/iu.test(text) ||
      /(?:تغییر\s*(?:بده|کن)|عوض\s*کن|تلپورت\s*کن|اسپاون\s*کن|فعال\s*کن|غیرفعال\s*کن|روشن\s*کن|خاموش\s*کن|قرار\s*بده|تنظیم\s*کن|ریست\s*کن|بن\s*کن|کیک\s*کن|اپ\s*کن|اوپی\s*کن|کریتیو\s*کن|سروایول\s*کن|ببر.{0,32}(?:اسپاون|اسپان|خانه|مختصات))/u.test(text)
    );
    if ((commandIntent || naturalServerAction) && canAccessTool(COMMAND_TOOL.function.name)) return [COMMAND_TOOL];
    if (/(?:\b(?:list|show|search|display)\s+(?:server\s+)?commands?\b|\b(?:available|server)\s+commands?\b|\bwhat\s+commands?\b|(?:server\s+)?command\s+(?:list|suggestions)|(?:لیست|فهرست)\s+(?:دستور(?:ها|های|ات)?|کامند(?:ها|های)?)|(?:دستور(?:ها|های|ات)?|کامند(?:ها|های)?)\s+(?:سرور|موجود)|چه\s+(?:دستور|کامند)(?:هایی|اتی)?\s*(?:داریم|هست(?:ن)?|داری|دارید|می(?:تونی|توانی))?|(?:دستور|کامند)(?:ها|های|ات)?\s*(?:رو|را)\s*(?:از\s+سرور\s+)?(?:لیست|بگیر|نمایش\s+بده))/iu.test(text)) return [READ_TOOLS[1]];
    if (/(?:\b(?:friend|friends|social|talk to|meet people|make friends)\b|دوست|آشنا شو|با پلیر|با بازیکن)/iu.test(text)) return [SOCIAL_TOOL];
    if (/(?:\b(?:send|message|tell|text)\b.{0,45}\b(?:to|player)\s+@?[a-z0-9_]{1,16}\b|\b(?:say|tell)\s+(?:hi|hello)\s+to\s+@?[a-z0-9_]{1,16}\b|به\s+@?[a-z0-9_]{1,16}\s+(?:پیام|سلام)\b)/iu.test(text)) {
      return [SEND_PLAYER_MESSAGE_TOOL];
    }
    if (/(?:\b(?:follow|come with|accompany|stop following|unfollow|look at me|face me)\b|دنبالم|همراهم|دنبالم نیا|نگام کن|به من نگاه)/iu.test(text)) {
      if (/stop following|unfollow|دنبالم نیا|دیگه دنبالم نیا/iu.test(text)) return [CONTROL_TOOLS[1]];
      if (/look at me|face me|نگام کن|به من نگاه/iu.test(text)) return [CONTROL_TOOLS[2]];
      return [CONTROL_TOOLS[0]];
    }
    if (/(?:\b(?:go to|walk to|navigate to|move to)\s+(?:coordinates?|\d)|(?:برو|حرکت کن)\s+(?:به\s+)?(?:مختصات|\d)|مختصات\s+\d)/iu.test(text)) {
      const bot = getBot();
      if (bot && bot.pathfinder && typeof bot.pathfinder.goto === 'function') return [NAVIGATE_TOOL];
    }
    let buildAllowed = false;
    try { buildAllowed = canBuild({ sender, bound }) === true; } catch (_) {}
    if (buildAllowed) {
      const bot = getBot();
      if (gameMode(bot) === 'creative' && bot && bot.creative &&
          typeof bot.creative.setInventorySlot === 'function' && typeof bot.placeBlock === 'function') return [BUILD_TOOL];
    }
    if (/(?:\b(?:where is|where's|locate)\s+[a-z0-9_]{1,16}\b|\bfind\s+(?!nearby\b|blocks?\b|ores?\b|logs?\b|chests?\b)[a-z0-9_]{1,16}\b|کجاست|موقعیت\s+\S+)/iu.test(text)) return [LOCATE_PLAYER_TOOL];
    if (/(?:\b(?:find|locate|search for)\s+(?:nearby\s+)?(?:blocks?|ores?|logs?|chests?)\b|بلوک پیدا کن|سنگ معدن پیدا کن|چوب پیدا کن)/iu.test(text)) return [FIND_BLOCKS_TOOL];
    if (/(?:\b(?:inventory|items|what are you carrying|what do you have|gear|equipment)\b|اینونتوری|موجودی|وسایل|چی داری)/iu.test(text)) return [READ_TOOLS[3]];
    if (/(?:\b(?:players|online|roster|rank|ranks|ranked|highest rank|top rank|list players|who is online|who's online)\b|پلیر|بازیکن|رنک|رتبه|آنلاین|لیست افراد)/iu.test(text)) return [READ_TOOLS[2]];
    if (/(?:\b(?:where|location|position|coordinates|inventory|health|food|status|look around|nearby|what do you see)\b|کجایی|موقعیت|مختصات|اینونتوری|موجودی|سلامتی|اطراف|وضعیت)/iu.test(text)) return [READ_TOOLS[0]];
    return [];
  }

  function notePublicMessage(sender) {
    if (typeof sender !== 'string' || !PLAYER_NAME.test(sender)) return false;
    const key = sender.toLowerCase(), pending = socialPending.get(key);
    if (!pending) return false;
    clearTimer(pending.timer);
    socialPending.delete(key);
    try { noteAffect('social_success', { player: sender }); } catch (_) {}
    return true;
  }

  function armSocialNoResponse(target, initiator, continueOnSilence = false) {
    const key = target.toLowerCase();
    const previous = socialPending.get(key);
    if (previous) clearTimer(previous.timer);
    const timer = setTimer(() => {
      const current = socialPending.get(key);
      if (!current || current.timer !== timer || closed) return;
      socialPending.delete(key);
      try { noteAffect('social_no_response', { player: target }); } catch (_) {}
      if (current.continueOnSilence) {
        try { Promise.resolve(onSocialNoResponse({ target: current.target, initiator: current.initiator })).catch(() => {}); }
        catch (_) {}
      }
    }, socialReplyTimeoutMs);
    socialPending.set(key, { timer, at: now(), target, initiator, continueOnSilence });
  }

  async function queuePlayerMessage({ target, message, sender, signal = null } = {}) {
    if (signal && signal.aborted) return { status: 'cancelled' };
    if (typeof target !== 'string' || !PLAYER_NAME.test(target) ||
        typeof message !== 'string' || !message.trim() || message.length > 140 ||
        /[\\r\\n\\x00-\\x1f\\x7f]/u.test(message) || message.trim().startsWith('/')) {
      return { status: 'invalid_arguments' };
    }
    const bot = getBot();
    const row = Object.values(bot && bot.players || {}).find(player =>
      player && PLAYER_NAME.test(player.username || '') &&
      player.username.toLowerCase() === target.toLowerCase());
    if (!row) return { status: 'player_offline' };
    if (row.username.toLowerCase() === String(bot.username || '').toLowerCase()) return { status: 'invalid_target' };
    let optedOut = false;
    try { optedOut = await isSocialOptedOut(row.username); }
    catch (_) { return { status: 'privacy_check_unavailable' }; }
    if (optedOut) return { status: 'target_opted_out' };
    const time = now(), key = row.username.toLowerCase(), previous = playerMessageCooldowns.get(key) || 0;
    if (!Number.isFinite(time) || (previous && (time < previous || time - previous < 15000))) {
      return { status: 'cooldown', retryAfterMs: 15000 };
    }
    if (signal && signal.aborted) return { status: 'cancelled' };
    let queued = false;
    try {
      queued = Boolean(sendPublicMessage('@' + row.username + ' ' + message.trim(), {
        onFailure: () => playerMessageCooldowns.delete(key)
      }));
    } catch (_) {}
    if (!queued) return { status: 'send_failed' };
    playerMessageCooldowns.delete(key);
    playerMessageCooldowns.set(key, time);
    while (playerMessageCooldowns.size > 64) playerMessageCooldowns.delete(playerMessageCooldowns.keys().next().value);
    return { status: 'queued', target: row.username, message: message.trim(), delivery: 'unconfirmed' };
  }

  function highestRankedPlayer(bot) {
    const roster = listOnlinePlayers(bot, rankPriorities);
    if (roster.status !== 'ok' || !roster.players.length) return { status: 'roster_unavailable' };
    const known = roster.players.filter(player => Number.isSafeInteger(player.rankPriority));
    const unknownRankCount = roster.players.length - known.length;
    if (!known.length) return { status: 'rank_order_unavailable', unknownRankCount: roster.players.length };
    // A player with an unknown rank could outrank every known player. Never
    // claim "highest" or greet a partial-coverage guess.
    if (unknownRankCount > 0) {
      return { status: 'rank_coverage_incomplete', knownRankCount: known.length, unknownRankCount };
    }
    known.sort((a, b) => b.rankPriority - a.rankPriority ||
      (a.distance === null ? Infinity : a.distance) - (b.distance === null ? Infinity : b.distance) ||
      a.name.localeCompare(b.name));
    return {
      status: 'ok',
      player: known[0],
      unknownRankCount: 0,
      rankOrderSource: known[0].rankPrioritySource
    };
  }

  async function buildBlocks(bot, blocks, sender, signal = null) {
    if (gameMode(bot) !== 'creative') return { status: 'not_creative' };
    if (!bot.creative || typeof bot.creative.setInventorySlot !== 'function' ||
        typeof bot.equip !== 'function' || typeof bot.placeBlock !== 'function' ||
        typeof bot.blockAt !== 'function' || !bot.registry || !bot.registry.blocksByName ||
        !bot.registry.itemsByName) return { status: 'build_api_unavailable' };
    if (!Array.isArray(blocks) || blocks.length < 1 || blocks.length > 64) return { status: 'invalid_blueprint' };

    const seen = new Set(), normalized = [];
    // Collision shape alone is not enough: reject interactive and non-full-cube blocks.
    const safeBlock = /^(?:stone|cobblestone|mossy_cobblestone|stone_bricks|mossy_stone_bricks|cracked_stone_bricks|bricks|smooth_stone|deepslate_bricks|blackstone|polished_blackstone_bricks|quartz_block|smooth_quartz|glass|terracotta|white_terracotta|orange_terracotta|yellow_terracotta|red_terracotta|brown_terracotta|oak_planks|spruce_planks|birch_planks|jungle_planks|acacia_planks|dark_oak_planks|mangrove_planks|cherry_planks|bamboo_planks|crimson_planks|warped_planks|(?:white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|cyan|purple|blue|brown|green|red|black)_concrete|(?:white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|cyan|purple|blue|brown|green|red|black)_wool|(?:white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|cyan|purple|blue|brown|green|red|black)_stained_glass)$/u;
    for (const entry of blocks) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
          Object.keys(entry).sort().join(',') !== 'block,x,y,z' ||
          typeof entry.block !== 'string' || !/^[a-z0-9_]{1,64}$/u.test(entry.block) ||
          !Number.isInteger(entry.x) || entry.x < -8 || entry.x > 8 ||
          !Number.isInteger(entry.y) || entry.y < -1 || entry.y > 4 ||
          !Number.isInteger(entry.z) || entry.z < -8 || entry.z > 8) return { status: 'invalid_blueprint' };
      const key = entry.x + ',' + entry.y + ',' + entry.z;
      if (seen.has(key)) return { status: 'duplicate_position' };
      seen.add(key);
      const blockDef = bot.registry.blocksByName[entry.block];
      const itemDef = bot.registry.itemsByName[entry.block];
      if (!safeBlock.test(entry.block) || !blockDef || blockDef.boundingBox !== 'block' || !itemDef) {
        return { status: 'unsupported_block', block: entry.block };
      }
      normalized.push({ ...entry });
    }

    const Vec3 = require('vec3').Vec3;
    const basePosition = bot.entity.position;
    const base = new Vec3(Math.floor(basePosition.x), Math.floor(basePosition.y), Math.floor(basePosition.z));
    const directions = [
      { x: 0, y: -1, z: 0 }, { x: 0, y: 1, z: 0 },
      { x: -1, y: 0, z: 0 }, { x: 1, y: 0, z: 0 },
      { x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: 1 }
    ];
    const horizontal = [{ x: -1, z: 0 }, { x: 1, z: 0 }, { x: 0, z: -1 }, { x: 0, z: 1 }];
    const airNames = new Set(['air', 'cave_air', 'void_air']);
    const normalizedName = block => String(block && block.name || '').replace(/^minecraft:/u, '');
    const isAir = block => Boolean(block && (airNames.has(normalizedName(block)) || block.boundingBox === 'empty'));

    function cellOccupiedByOtherPlayer(point) {
      for (const row of Object.values(bot.players || {})) {
        const entity = row && row.entity;
        if (!entity || entity === bot.entity || !entity.position) continue;
        const p = entity.position;
        if (p.x + 0.3 > point.x && p.x - 0.3 < point.x + 1 &&
            p.y + 1.8 > point.y && p.y < point.y + 2 &&
            p.z + 0.3 > point.z && p.z - 0.3 < point.z + 1) return true;
      }
      return false;
    }

    function targetHasPlayerInside(target) {
      const entities = Object.values(bot.players || {}).map(row => row && row.entity).filter(Boolean);
      if (bot.entity) entities.push(bot.entity);
      return entities.some(entity => {
        const p = entity && entity.position;
        return p && p.x >= target.x - 0.35 && p.x <= target.x + 1.35 &&
          p.y >= target.y - 0.1 && p.y <= target.y + 1.9 &&
          p.z >= target.z - 0.35 && p.z <= target.z + 1.35;
      });
    }

    function distanceToTargetFromEye(point) {
      const p = bot.entity && bot.entity.position;
      if (!p) return Infinity;
      const eyeHeight = Number.isFinite(bot.entity.height) ? bot.entity.height * 0.9 : 1.62;
      return Math.hypot(p.x - (point.x + 0.5), p.y + eyeHeight - (point.y + 0.5), p.z - (point.z + 0.5));
    }

    function findApproach(target, support, face) {
      const candidates = [];
      const add = (x, y, z) => {
        if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) return;
        const key = x + ',' + y + ',' + z;
        if (!candidates.some(candidate => candidate.key === key)) candidates.push({ key, point: new Vec3(x, y, z) });
      };
      if (face.y === 0) add(support.position.x - face.x, support.position.y, support.position.z - face.z);
      for (const offset of horizontal) {
        add(support.position.x + offset.x, support.position.y, support.position.z + offset.z);
        add(support.position.x + offset.x, support.position.y + 1, support.position.z + offset.z);
      }
      const origin = bot.entity.position;
      const viable = [];
      for (const candidate of candidates) {
        const point = candidate.point;
        if (point.x === target.x && point.y === target.y && point.z === target.z) continue;
        const feet = bot.blockAt(point);
        const head = bot.blockAt(point.offset(0, 1, 0));
        const floor = bot.blockAt(point.offset(0, -1, 0));
        if (!isAir(feet) || !isAir(head) || !floor || floor.boundingBox !== 'block') continue;
        if (cellOccupiedByOtherPlayer(point)) continue;
        const eyeHeight = Number.isFinite(bot.entity.height) ? bot.entity.height * 0.9 : 1.62;
        const reach = Math.hypot(
          point.x + 0.5 - (target.x + 0.5),
          point.y + eyeHeight - (target.y + 0.5),
          point.z + 0.5 - (target.z + 0.5)
        );
        if (reach > 4.5) continue;
        viable.push({
          point,
          distance: Math.hypot(origin.x - (point.x + 0.5), origin.y - point.y, origin.z - (point.z + 0.5))
        });
      }
      viable.sort((a, b) => a.distance - b.distance);
      return viable[0] || null;
    }

    async function waitForBlockUpdate(target, expectedName, timeoutMs = 2500) {
      const matches = () => {
        try {
          const block = bot.blockAt(target);
          return Boolean(block && normalizedName(block) === expectedName);
        } catch (_) { return false; }
      };
      if (matches()) return true;
      if (signal && signal.aborted) return false;
      return new Promise(resolve => {
        let settled = false, pollTimer = null, timeoutTimer = null;
        const finish = result => {
          if (settled) return;
          settled = true;
          if (pollTimer) clearInterval(pollTimer);
          if (timeoutTimer) clearTimeout(timeoutTimer);
          if (typeof bot.removeListener === 'function') bot.removeListener('blockUpdate', onUpdate);
          if (signal) signal.removeEventListener('abort', onAbort);
          resolve(Boolean(result));
        };
        const onUpdate = (_oldBlock, newBlock) => {
          const p = newBlock && newBlock.position;
          if (p && p.x === target.x && p.y === target.y && p.z === target.z && matches()) finish(true);
        };
        const onAbort = () => finish(false);
        if (typeof bot.on === 'function') bot.on('blockUpdate', onUpdate);
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        pollTimer = setInterval(() => { if (matches()) finish(true); }, 50);
        timeoutTimer = setTimeout(() => finish(matches()), timeoutMs);
        if (pollTimer && typeof pollTimer.unref === 'function') pollTimer.unref();
        if (timeoutTimer && typeof timeoutTimer.unref === 'function') timeoutTimer.unref();
      });
    }

    normalized.sort((a, b) => a.y - b.y || a.x - b.x || a.z - b.z);
    const placed = [], skipped = [];
    const Item = require('prismarine-item')(bot.version);

    for (const entry of normalized) {
      if (signal && signal.aborted) return { status: placed.length ? 'partial_cancelled' : 'cancelled', placed, skipped };
      const target = base.offset(entry.x, entry.y, entry.z);
      let current = bot.blockAt(target);
      if (!current || typeof current.name !== 'string') return { status: placed.length ? 'partial' : 'world_unavailable', placed, skipped };
      if (normalizedName(current) === entry.block) { skipped.push(entry); continue; }
      if (!airNames.has(normalizedName(current))) {
        return { status: placed.length ? 'partial' : 'target_occupied', placed, skipped, blockedAt: entry };
      }
      if (targetHasPlayerInside(target)) {
        return { status: placed.length ? 'partial' : 'player_in_way', placed, skipped, blockedAt: entry };
      }

      const supportedFaces = [];
      for (const direction of directions) {
        const reference = bot.blockAt(target.offset(-direction.x, -direction.y, -direction.z));
        if (reference && reference.boundingBox === 'block' && reference.position) {
          supportedFaces.push({ support: reference, face: new Vec3(direction.x, direction.y, direction.z) });
        }
      }
      if (!supportedFaces.length) return { status: placed.length ? 'partial' : 'no_support', placed, skipped, blockedAt: entry };

      const approaches = supportedFaces.map(value => ({
        ...value,
        approach: findApproach(target, value.support, value.face)
      })).filter(value => value.approach);
      approaches.sort((a, b) => a.approach.distance - b.approach.distance);
      if (!approaches.length) {
        return { status: placed.length ? 'partial' : 'no_safe_approach', placed, skipped, blockedAt: entry };
      }

      const chosen = approaches[0];
      const currentPosition = bot.entity.position;
      const currentEyeHeight = Number.isFinite(bot.entity.height) ? bot.entity.height * 0.9 : 1.62;
      const currentReach = Math.hypot(
        currentPosition.x - (target.x + 0.5),
        currentPosition.y + currentEyeHeight - (target.y + 0.5),
        currentPosition.z - (target.z + 0.5)
      );
      if (currentReach > 4.5 || chosen.approach.distance > 1.25) {
        if (signal && signal.aborted) return { status: placed.length ? 'partial_cancelled' : 'cancelled', placed, skipped };
        let navigation;
        try {
          navigation = await navigateTo({
            x: chosen.approach.point.x,
            y: chosen.approach.point.y,
            z: chosen.approach.point.z,
            sender,
            signal
          });
        } catch (_) {
          navigation = { status: 'navigation_failed' };
        }
        if (!navigation || navigation.status !== 'reached') {
          return {
            status: placed.length ? 'partial' : 'navigation_failed',
            placed, skipped, blockedAt: entry,
            navigationStatus: navigation && navigation.status || 'unavailable'
          };
        }
      }

      if (signal && signal.aborted) return { status: placed.length ? 'partial_cancelled' : 'cancelled', placed, skipped };
      current = bot.blockAt(target);
      if (!current || !airNames.has(normalizedName(current))) {
        return { status: placed.length ? 'partial' : 'target_occupied', placed, skipped, blockedAt: entry };
      }
      if (targetHasPlayerInside(target)) {
        return { status: placed.length ? 'partial' : 'player_in_way', placed, skipped, blockedAt: entry };
      }
      if (distanceToTargetFromEye(target) > 4.5) {
        return { status: placed.length ? 'partial' : 'out_of_reach', placed, skipped, blockedAt: entry };
      }
      const liveSupport = bot.blockAt(chosen.support.position);
      if (!liveSupport || liveSupport.boundingBox !== 'block') {
        return { status: placed.length ? 'partial' : 'no_support', placed, skipped, blockedAt: entry };
      }

      try {
        const item = new Item(bot.registry.itemsByName[entry.block].id, 64, 0);
        await bot.creative.setInventorySlot(36, item);
        await bot.equip(item, 'hand');
        await bot.placeBlock(liveSupport, chosen.face);
      } catch (_) {
        return { status: placed.length ? 'partial' : 'placement_failed', placed, skipped, blockedAt: entry };
      }
      const verified = await waitForBlockUpdate(target, entry.block);
      if (!verified) {
        return { status: signal && signal.aborted ? 'partial_cancelled' : (placed.length ? 'partial' : 'verification_failed'),
          placed, skipped, blockedAt: entry };
      }
      placed.push(entry);
    }
    return { status: 'completed', placed, skipped, count: placed.length, verified: true };
  }
  async function execute({ name, arguments: args = {}, sender, bound = false, signal = null, message = '' } = {}) {
    if (typeof name !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/u.test(name) ||
        !args || typeof args !== 'object' || Array.isArray(args) ||
        typeof sender !== 'string' || !PLAYER_NAME.test(sender)) {
      return { status: 'invalid_arguments' };
    }
    if (!toolAccessAllowed(name, sender, bound)) return { status: 'not_authorized' };
    const bot = getBot();
    if (!isReady() || !bot || !bot.entity) return { status: 'unavailable', reason: 'bot_not_ready' };
    if (signal && signal.aborted) return { status: 'cancelled' };

    if (name === 'navigate_to') {
      if (Object.keys(args).sort().join(',') !== 'x,y,z' ||
          !Number.isInteger(args.x) || args.x < -30000000 || args.x > 30000000 ||
          !Number.isInteger(args.y) || args.y < -64 || args.y > 320 ||
          !Number.isInteger(args.z) || args.z < -30000000 || args.z > 30000000) {
        return { status: 'invalid_arguments' };
      }
      const origin = bot.entity.position;
      const targetDistance = Math.hypot(args.x - origin.x, args.y - origin.y, args.z - origin.z);
      if (!Number.isFinite(targetDistance) || targetDistance > 64) return { status: 'out_of_range', maxDistance: 64 };
      if (signal && signal.aborted) return { status: 'cancelled' };
      try {
        return await navigateTo({ x: args.x, y: args.y, z: args.z, sender, signal });
      } catch (_) {
        return { status: 'navigation_failed' };
      }
    }

    if (name === 'request_tpa') {
      if (Object.keys(args).length !== 0) return { status: 'invalid_arguments' };
      const requester = Object.values(bot.players || {}).find(row =>
        row && PLAYER_NAME.test(row.username || '') && row.username.toLowerCase() === sender.toLowerCase());
      if (!requester) return { status: 'requester_not_online' };
      const time = now(), key = requester.username.toLowerCase(), previous = tpaCooldowns.get(key) || 0;
      if (!Number.isFinite(time) || (previous && (time < previous || time - previous < 30000))) {
        return { status: 'cooldown', retryAfterMs: 30000 };
      }
      if (signal && signal.aborted) return { status: 'cancelled' };
      const command = '/tpa ' + requester.username;
      let queued = false;
      try {
        queued = typeof sendServerCommand === 'function'
          ? Boolean(sendServerCommand(command))
          : typeof bot.chat === 'function' ? (bot.chat(command), true) : false;
      } catch (_) {}
      if (!queued) return { status: 'send_failed' };
      tpaCooldowns.delete(key);
      tpaCooldowns.set(key, time);
      while (tpaCooldowns.size > 64) tpaCooldowns.delete(tpaCooldowns.keys().next().value);
      return { status: 'queued', target: requester.username, command, delivery: 'unconfirmed' };
    }

    if (name === 'send_player_message') {
      if (Object.keys(args).sort().join(',') !== 'message,target' ||
          typeof args.target !== 'string' || !PLAYER_NAME.test(args.target)) return { status: 'invalid_arguments' };
      return queuePlayerMessage({ target: args.target, message: args.message, sender, signal });
    }

    if (name === 'greet_highest_ranked_player') {
      if (Object.keys(args).length !== 0) return { status: 'invalid_arguments' };
      const selected = highestRankedPlayer(bot);
      if (selected.status !== 'ok') return selected;
      const player = selected.player;
      const result = await queuePlayerMessage({
        target: player.name,
        message: 'Hi!',
        sender,
        signal
      });
      return {
        ...result,
        rank: player.rank,
        rankSource: player.rankSource,
        rankPriority: player.rankPriority,
        rankPrioritySource: selected.rankOrderSource,
        unknownRankCount: selected.unknownRankCount
      };
    }

    if (name === 'start_social_conversation') {
      // Public social feature: per-target opt-outs and cooldowns are the safety boundary.
      const argumentKeys = Object.keys(args).sort().join(',');
      if (!['message,target', 'continueOnSilence,message,target'].includes(argumentKeys) ||
          typeof args.target !== 'string' || !PLAYER_NAME.test(args.target) ||
          (Object.hasOwn(args, 'continueOnSilence') && typeof args.continueOnSilence !== 'boolean') ||
          typeof args.message !== 'string' || !args.message.trim() || args.message.length > 160 ||
          /[\r\n\x00-\x1f\x7f]/u.test(args.message) || args.message.trim().startsWith('/')) return { status: 'invalid_arguments' };
      const requestedTarget = args.target.toLowerCase();
      const roster = Object.values(bot.players || {}).filter(row => row && PLAYER_NAME.test(row.username || '') &&
        row.username.toLowerCase() !== sender.toLowerCase() &&
        row.username.toLowerCase() !== String(bot.username || '').toLowerCase());
      let targetRow = null;
      if (requestedTarget === 'auto' || requestedTarget === sender.toLowerCase()) {
        const eligible = [];
        for (const row of roster) {
          let optedOut = false;
          try { optedOut = await isSocialOptedOut(row.username); } catch (_) { return { status: 'privacy_check_unavailable' }; }
          if (optedOut) continue;
          let preference = null;
          try { preference = await getSocialPreference(row.username); } catch (_) { return { status: 'social_preference_unavailable' }; }
          if (preference && Number.isFinite(preference.noResponseStreak) && preference.noResponseStreak > 0) continue;
          const last = socialCooldowns.get(row.username.toLowerCase()) || 0;
          const currentTime = now();
          if (last && (!Number.isFinite(currentTime) || currentTime < last || currentTime - last < 300000)) continue;
          eligible.push(row);
        }
        if (eligible.length) targetRow = eligible[Math.floor(Math.random() * eligible.length)];
      } else {
        targetRow = roster.find(row => row.username.toLowerCase() === requestedTarget) || null;
      }
      if (!targetRow) return { status: 'target_unavailable' };
      let optedOut = false;
      try { optedOut = await isSocialOptedOut(targetRow.username); } catch (_) { return { status: 'privacy_check_unavailable' }; }
      if (optedOut) return { status: 'target_opted_out' };
      const time = now(), key = targetRow.username.toLowerCase(), previous = socialCooldowns.get(key) || 0;
      if (!Number.isFinite(time) || time < socialGlobalAt || time - socialGlobalAt < 15000 ||
          (previous && (time < previous || time - previous < 300000))) return { status: 'cooldown' };
      if (signal && signal.aborted) return { status: 'cancelled' };
      let queued = false;
      let outreachArmed = false;
      const targetName = targetRow.username;
      const armOutreach = () => {
        if (closed || outreachArmed) return;
        outreachArmed = true;
        armSocialNoResponse(targetName, sender, args.continueOnSilence === true);
        try { noteAffect('social_outreach', { player: targetName }); } catch (_) {}
      };
      try {
        queued = Boolean(sendPublicMessage('@' + targetName + ' ' + args.message.trim(), {
          // Prefer the local protocol-write signal. Keep the echo fallback for
          // integrations/tests that do not yet expose the submission callback.
          onSubmitted: armOutreach,
          onConfirmed: armOutreach,
          onFailure: () => {
            const pending = socialPending.get(key);
            if (pending) { clearTimer(pending.timer); socialPending.delete(key); }
            try { noteAffect('action_failure', { player: targetName }); } catch (_) {}
          }
        }));
      } catch (_) {}
      if (!queued) return { status: 'send_failed' };
      socialGlobalAt = time;
      socialCooldowns.delete(key); socialCooldowns.set(key, time);
      while (socialCooldowns.size > 64) socialCooldowns.delete(socialCooldowns.keys().next().value);
      return { status: 'queued', target: targetRow.username, waitsForReply: false, confirmation: 'chat_transport_echo' };
    }

    if (name === 'build_blocks') {
      // Public bounded building tool: safety comes from Creative-only mode, block whitelist, range and placement checks.
      if (Object.keys(args).length !== 1 || !Array.isArray(args.blocks)) return { status: 'invalid_arguments' };
      if (signal && signal.aborted) return { status: 'cancelled' };
      try {
        return await withBuildLock(() => buildBlocks(bot, args.blocks, sender, signal));
      } catch (_) {
        return { status: 'build_lock_failed' };
      }
    }

    if (name === 'run_server_command') {
      // Access mode is enforced before dispatch. Public mode intentionally lets
      // any player submit commands under the bot account's server permissions.
      if (Object.keys(args).length !== 1 || !Object.hasOwn(args, 'command') ||
          typeof args.command !== 'string' || args.command.length > 256 ||
          /[\x00-\x1f\x7f]/u.test(args.command)) {
        return { status: 'invalid_arguments' };
      }
      const rawCommand = args.command.trim();
      const slashPrefix = rawCommand.startsWith('//') ? '//' : '/';
      const command = rawCommand.replace(/^\/{1,2}/u, '');
      if (!command || command.length > 256 || command.trimStart().startsWith('/') || command.includes(';')) {
        return { status: 'invalid_arguments' };
      }
      const wireCommand = slashPrefix + command;
      if (signal && signal.aborted) return { status: 'cancelled' };

      try {
        if (sendServerCommand) {
          const dispatched = await sendServerCommand(wireCommand, { sender, command: wireCommand });
          if (dispatched === false) return { status: 'send_failed' };
          if (dispatched && typeof dispatched === 'object' &&
              typeof dispatched.status === 'string') return dispatched;
          return { status: 'queued', delivery: 'unconfirmed' };
        }
        if (typeof bot.chat !== 'function') return { status: 'unavailable', reason: 'chat_unavailable' };
        bot.chat(wireCommand);
        return { status: 'submitted' };
      } catch (_) {
        return { status: 'failed' };
      }
    }
    if (name === 'locate_player') {
      if (Object.keys(args).length !== 1 || typeof args.player !== 'string' || !PLAYER_NAME.test(args.player)) return { status: 'invalid_arguments' };
      const player = Object.values(bot.players || {}).find(row => row && row.username &&
        row.username.toLowerCase() === args.player.toLowerCase());
      if (!player) return { status: 'player_offline' };
      const playerPosition = player.entity && player.entity.position;
      return {
        status: playerPosition ? 'ok' : 'online_not_visible',
        name: player.username,
        ...playerRankDetails(bot, player),
        position: playerPosition ? position(playerPosition) : null,
        distance: playerPosition && bot.entity && bot.entity.position ? distance(bot.entity.position, playerPosition) : null
      };
    }
    if (name === 'find_nearby_blocks') {
      if (!Object.hasOwn(args, 'block') || Object.keys(args).some(key => !['block', 'radius', 'count'].includes(key)) ||
          typeof args.block !== 'string' || !/^[a-z0-9_]{1,64}$/u.test(args.block) ||
          (Object.hasOwn(args, 'radius') && (!Number.isInteger(args.radius) || args.radius < 1 || args.radius > 16)) ||
          (Object.hasOwn(args, 'count') && (!Number.isInteger(args.count) || args.count < 1 || args.count > 16))) return { status: 'invalid_arguments' };
      if (typeof bot.findBlocks !== 'function' || !bot.registry || !bot.registry.blocksByName) return { status: 'search_unavailable' };
      const blockName = args.block.replace(/^minecraft:/u, '');
      const block = bot.registry.blocksByName[blockName];
      if (!block || !Number.isInteger(block.id)) return { status: 'unknown_block', block: blockName };
      try {
        const matches = bot.findBlocks({
          matching: block.id,
          maxDistance: Object.hasOwn(args, 'radius') ? args.radius : 12,
          count: Object.hasOwn(args, 'count') ? args.count : 8
        });
        if (signal && signal.aborted) return { status: 'cancelled' };
        const origin = bot.entity.position;
        const found = (Array.isArray(matches) ? matches : []).filter(point =>
          point && [point.x, point.y, point.z].every(Number.isFinite))
          .slice(0, Object.hasOwn(args, 'count') ? args.count : 8)
          .map(point => ({ position: position(point), distance: distance(origin, point) }));
        return { status: 'ok', block: blockName, searchedRadius: Object.hasOwn(args, 'radius') ? args.radius : 12, count: found.length, matches: found };
      } catch (_) {
        return { status: 'search_failed' };
      }
    }
    if (Object.keys(args).length !== 0) return { status: 'invalid_arguments' };
    if (name === 'inspect_world') return inspectWorld(bot);
    if (name === 'list_players') return listOnlinePlayers(bot, rankPriorities);
    if (name === 'inspect_inventory') return inspectInventory(bot);
    if (name === 'server_command_suggestions') {
      if (typeof bot.tabComplete !== 'function') return { status: 'unavailable', reason: 'tab_completion_unavailable' };
      try {
        const matches = await bot.tabComplete('/', true, false, 1600);
        if (signal && signal.aborted) return { status: 'cancelled' };
        const suggestions = (Array.isArray(matches) ? matches : [])
          .map(value => typeof value === 'string' ? value : value && value.match)
          .filter(value => typeof value === 'string' && value.length > 0 && value.length <= 100 &&
            !/[\x00-\x1f\x7f]/u.test(value))
          .slice(0, 40);
        return { status: 'ok', suggestions, note: 'Suggestions only; no server command was executed.' };
      } catch (_) {
        return { status: 'failed', reason: 'server_tab_completion_failed' };
      }
    }

    // Follow/look controls are self-scoped to the requesting player below; no owner privilege is needed.
    const player = Object.values(bot.players || {}).find(row => row && row.username && row.username.toLowerCase() === sender.toLowerCase());
    const targetName = player && player.username;
    const entity = player && player.entity;
    if (name === 'follow_me') {
      if (!entity || !entity.position || !targetName) return { status: 'player_not_visible' };
      try { followPlayer(targetName); } catch (_) { return { status: 'failed' }; }
      return String(getFollowTarget() || '').toLowerCase() === targetName.toLowerCase()
        ? { status: 'started', target: targetName } : { status: 'failed' };
    }
    if (name === 'stop_following_me') {
      const current = getFollowTarget();
      if (!current) return { status: 'not_following' };
      if (String(current).toLowerCase() !== sender.toLowerCase()) return { status: 'not_your_follow' };
      try { stopMovement('chat_stop_following'); } catch (_) { return { status: 'failed' }; }
      return { status: getFollowTarget() ? 'failed' : 'stopped' };
    }
    if (name === 'look_at_me') {
      if (!entity || !entity.position || typeof bot.lookAt !== 'function') return { status: 'player_not_visible' };
      try {
        const height = Number.isFinite(entity.height) ? Math.max(1, Math.min(3, entity.height)) : 1.62;
        await bot.lookAt(entity.position.offset(0, height * 0.8, 0), true);
        return { status: 'looked_at', target: targetName };
      } catch (_) { return { status: 'failed' }; }
    }
    return { status: 'unknown_tool' };
  }

  function close() {
    closed = true;
    for (const pending of socialPending.values()) clearTimer(pending.timer);
    socialPending.clear();
  }

  return { definitions, execute, inspectWorld: () => inspectWorld(getBot(), rankPriorities), notePublicMessage, close };
}

// Canonical catalogue for operator tooling. The AI still selects a request-scoped
// subset through definitions(); this list is only used by the authenticated panel.
const ALL_TOOLS = Object.freeze([
  ...READ_TOOLS,
  LOCATE_PLAYER_TOOL,
  NAVIGATE_TOOL,
  FIND_BLOCKS_TOOL,
  COMMAND_TOOL,
  SOCIAL_TOOL,
  REQUEST_TPA_TOOL,
  GREET_HIGHEST_RANKED_TOOL,
  SEND_PLAYER_MESSAGE_TOOL,
  BUILD_TOOL,
  ...CONTROL_TOOLS
]);

const READ_ONLY_TOOL_NAMES = Object.freeze([
  'inspect_world',
  'server_command_suggestions',
  'list_players',
  'inspect_inventory',
  'locate_player',
  'find_nearby_blocks'
]);

module.exports = { createGameTools, inspectWorld, inspectInventory, listOnlinePlayers, playerRankDetails, observePlayerChatPrefix, parseRankPriorityOverrides, rankPriorityFor, DEFAULT_RANK_PRIORITIES, READ_TOOLS, CONTROL_TOOLS, COMMAND_TOOL, SOCIAL_TOOL, REQUEST_TPA_TOOL, GREET_HIGHEST_RANKED_TOOL, SEND_PLAYER_MESSAGE_TOOL, BUILD_TOOL, LOCATE_PLAYER_TOOL, FIND_BLOCKS_TOOL, NAVIGATE_TOOL, ALL_TOOLS, READ_ONLY_TOOL_NAMES };
