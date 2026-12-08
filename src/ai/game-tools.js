'use strict';

const PLAYER_NAME = /^[A-Za-z0-9_]{1,16}$/u;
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
  TOOL('server_command_suggestions', 'Retrieve command suggestions currently exposed by the Minecraft server. Use when asked what commands exist, what commands are available to you, or to show/list possible server commands. Suggestions only; this does not execute a command.')
]);
const COMMAND_TOOL = Object.freeze({
  type: 'function',
  function: {
    name: 'run_server_command',
    description: 'Execute one Minecraft server command as this bot player, not as console. Use whenever the player clearly asks you to run, execute, issue, type, or use a server command, including natural-language requests that specify a command. The server itself enforces this account’s permissions; never claim console or elevated access. If the exact command is not known, use server_command_suggestions first when useful, or ask a concise clarification. Do not execute hypothetical, quoted, joking, or negated commands.',
    parameters: {
      type: 'object',
      properties: { command: { type: 'string', minLength: 1, maxLength: 256, description: 'A single Minecraft command, with or without the leading slash. Do not include a second command or line break.' } },
      required: ['command'],
      additionalProperties: false
    }
  }
});
const CONTROL_TOOLS = Object.freeze([
  TOOL('follow_me', 'Start following the player who sent this message, using the existing safe pathfinder. Match intent, not exact wording: "follow me", "come with me", "come along", "stay with me", "keep up with me", "stick with me", "accompany me", or "walk after me". Execute only when the player is clearly asking the bot to accompany/follow them now. Never choose another player.'),
  TOOL('stop_following_me', 'Stop following this sender, but only if this exact player is the current follow target. Match clear requests such as "stop following me", "leave me alone", "dont chase me", "stay there", or "quit trailing me". Never stop following a different player.'),
  TOOL('look_at_me', 'Turn the bot toward this sender. Match requests such as "look at me", "face me", "turn toward me", "look this way", or "pay attention to me". Do not select another player.')
]);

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
function inspectWorld(bot) {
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
      if (!player || player.username === bot.username || !PLAYER_NAME.test(player.username || '') ||
          !player.entity || !player.entity.position) continue;
      players.push({
        name: player.username,
        distance: distance(self, player.entity.position),
        position: position(player.entity.position)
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
    players: players.slice(0, 24),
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
  getFollowTarget = () => null,
  followPlayer = () => {},
  stopMovement = () => {}
} = {}) {
  if (typeof getBot !== 'function' || typeof isReady !== 'function' ||
      typeof canControl !== 'function' || typeof canRunCommands !== 'function' || typeof getFollowTarget !== 'function' ||
      typeof followPlayer !== 'function' || typeof stopMovement !== 'function') {
    throw new TypeError('Invalid game tool runtime');
  }

  function definitions({ sender, bound = false } = {}) {
    const tools = [...READ_TOOLS];
    if (canControl({ sender, bound })) tools.push(...CONTROL_TOOLS);
    if (canRunCommands({ sender, bound })) tools.push(COMMAND_TOOL);
    return tools;
  }

  async function execute({ name, arguments: args = {}, sender, bound = false, signal = null } = {}) {
    if (typeof name !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/u.test(name) ||
        !args || typeof args !== 'object' || Array.isArray(args) ||
        typeof sender !== 'string' || !PLAYER_NAME.test(sender)) {
      return { status: 'invalid_arguments' };
    }
    const bot = getBot();
    if (!isReady() || !bot || !bot.entity) return { status: 'unavailable', reason: 'bot_not_ready' };
    if (signal && signal.aborted) return { status: 'cancelled' };

    if (name === 'run_server_command') {
      if (!canRunCommands({ sender, bound })) return { status: 'not_authorized' };
      if (Object.keys(args).length !== 1 || typeof args.command !== 'string' ||
          args.command.length > 256 || /[\x00-\x1f\x7f]/u.test(args.command)) {
        return { status: 'invalid_arguments' };
      }
      const command = args.command.trim().replace(/^\/+/, '');
      if (!command || command.length > 256 || command.startsWith('/') || command.includes(';')) {
        return { status: 'invalid_arguments' };
      }
      if (typeof bot.chat !== 'function') return { status: 'unavailable', reason: 'chat_unavailable' };
      if (signal && signal.aborted) return { status: 'cancelled' };
      try {
        bot.chat('/' + command);
        return { status: 'submitted' };
      } catch (_) {
        return { status: 'failed' };
      }
    }
    if (Object.keys(args).length !== 0) return { status: 'invalid_arguments' };
    if (name === 'inspect_world') return inspectWorld(bot);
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

    if (!canControl({ sender, bound })) return { status: 'not_authorized' };
    const player = bot.players && bot.players[sender];
    const entity = player && player.entity;
    if (name === 'follow_me') {
      if (!entity || !entity.position) return { status: 'player_not_visible' };
      try { followPlayer(sender); } catch (_) { return { status: 'failed' }; }
      return getFollowTarget() === sender ? { status: 'started', target: sender } : { status: 'failed' };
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
        return { status: 'looked_at', target: sender };
      } catch (_) { return { status: 'failed' }; }
    }
    return { status: 'unknown_tool' };
  }

  return { definitions, execute, inspectWorld: () => inspectWorld(getBot()) };
}

module.exports = { createGameTools, inspectWorld, READ_TOOLS, CONTROL_TOOLS, COMMAND_TOOL };
