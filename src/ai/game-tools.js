'use strict';

const crypto = require('node:crypto');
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
const HIGH_IMPACT_COMMANDS = new Set([
  'op', 'deop', 'ban', 'ban-ip', 'pardon', 'pardon-ip', 'whitelist',
  'kick', 'stop', 'restart', 'reload', 'save-off', 'save-all', 'save-on',
  'kill', 'setblock', 'fill', 'clone', 'summon', 'gamerule', 'difficulty',
  'gamemode', 'time', 'weather', 'tp', 'teleport', 'clear', 'give', 'item',
  'execute', 'function', 'datapack', 'worldborder', 'setworldspawn',
  'defaultgamemode', 'forceload', 'effect', 'attribute', 'experience',
  'xp', 'spreadplayers', 'spawnpoint', 'advancement', 'bossbar', 'enchant',
  'set', 'replace', 'copy', 'paste', 'cut', 'move', 'stack', 'schem', 'schematic',
  'undo', 'redo', 'deform', 'hollow', 'walls', 'sphere', 'cyl', 'line', 'curve',
  'overlay', 'naturalize', 'smooth', 'faces', 'forest', 'drain', 'fixwater', 'fixlava'
]);
function requiresCommandApproval(command) {
  const root = String(command || '').trim().toLowerCase()
    .replace(/^\/{1,2}/u, '').split(/\s+/u)[0].split(':').pop();
  return HIGH_IMPACT_COMMANDS.has(root);
}
function commandConfirmationMatches(message, token) {
  if (typeof message !== 'string' || typeof token !== 'string' || !/^[A-F0-9]{6}$/u.test(token)) return false;
  const normalized = message.normalize('NFKC').trim();
  const match = normalized.match(/^confirm\s+([A-F0-9]{6})$/iu);
  return Boolean(match && match[1].toUpperCase() === token);
}
const COMMAND_TOOL = Object.freeze({
  type: 'function',
  function: {
    name: 'run_server_command',
    description: 'Execute one Minecraft server command as this bot player, not as console. Use whenever the player clearly asks you to run a command. The server enforces this account’s permissions. For high-impact commands the first call returns approval_required with a one-time token. Ask the owner to reply exactly confirm TOKEN. When the owner sends that phrase, call this same tool with only {approval_token:TOKEN}; the runtime retrieves and verifies the pending owner-bound command before sending. Never infer or fabricate a token. If syntax is unknown, inspect server_command_suggestions.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', minLength: 1, maxLength: 256, description: 'A single Minecraft command, with or without the leading slash.' },
        approval_token: { type: 'string', pattern: '^[A-F0-9]{6}$', description: 'Use only after the owner has sent the exact confirm TOKEN phrase returned by this tool.' }
      },
      required: [],
      additionalProperties: false
    }
  }
});
const SOCIAL_TOOL = Object.freeze({
  type: 'function',
  function: {
    name: 'start_social_conversation',
    description: 'Send one short, natural, public first-contact message to another online player when the authorized operator asks to socialize or make friends. Choose a player other than the requester and bot, or set target="auto" for an eligible online player. Set continueOnSilence=true only for a general meet-people request; after 20 seconds without a response the runtime may make at most one further attempt with a different eligible player. Leave it false for a named target or one-off message. Opt-outs and cooldowns are enforced.',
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
      if (!player || player.username === bot.username || !PLAYER_NAME.test(player.username || '')) continue;
      const playerPosition = player.entity && player.entity.position;
      players.push({
        name: player.username,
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
  getFollowTarget = () => null,
  followPlayer = () => {},
  stopMovement = () => {},
  canSocialize = () => false,
  canBuild = () => false,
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
  socialReplyTimeoutMs = 20000,
  commandApprovalTtlMs = 60000
} = {}) {
  if (typeof getBot !== 'function' || typeof isReady !== 'function' ||
      typeof canControl !== 'function' || typeof canRunCommands !== 'function' || typeof getFollowTarget !== 'function' ||
      typeof followPlayer !== 'function' || typeof stopMovement !== 'function' ||
      typeof canSocialize !== 'function' || typeof canBuild !== 'function' ||
      typeof sendPublicMessage !== 'function' || (sendServerCommand !== null && typeof sendServerCommand !== 'function') || typeof withBuildLock !== 'function' || typeof isSocialOptedOut !== 'function' || typeof getSocialPreference !== 'function' ||
      typeof noteAffect !== 'function' || typeof onSocialNoResponse !== 'function' || typeof now !== 'function' ||
      typeof setTimer !== 'function' || typeof clearTimer !== 'function' ||
      !Number.isInteger(socialReplyTimeoutMs) || socialReplyTimeoutMs < 1000 || socialReplyTimeoutMs > 120000 ||
      !Number.isInteger(commandApprovalTtlMs) || commandApprovalTtlMs < 5000 || commandApprovalTtlMs > 300000) {
    throw new TypeError('Invalid game tool runtime');
  }

  const socialCooldowns = new Map();
  const socialPending = new Map();
  const pendingCommandApprovals = new Map();
  function approvalOwnerKey(sender) {
    const bot = getBot();
    const player = Object.values(bot && bot.players || {}).find(row => row && typeof row.username === 'string' &&
      row.username.toLowerCase() === String(sender || '').toLowerCase());
    const uuid = player && (player.uuid || (player.entity && player.entity.uuid));
    return String(sender || '').toLowerCase() + ':' +
      (typeof uuid === 'string' && uuid ? uuid.toLowerCase() : 'unbound');
  }
  let socialGlobalAt = 0;
  let closed = false;

  function definitions({ sender, bound = false } = {}) {
    const tools = [...READ_TOOLS];
    if (canControl({ sender, bound })) tools.push(...CONTROL_TOOLS);
    if (canRunCommands({ sender, bound })) tools.push(COMMAND_TOOL);
    if (canSocialize({ sender, bound })) tools.push(SOCIAL_TOOL);
    const bot = getBot();
    if (canBuild({ sender, bound }) && gameMode(bot) === 'creative' && bot && bot.creative &&
        typeof bot.creative.setInventorySlot === 'function' && typeof bot.placeBlock === 'function') {
      tools.push(BUILD_TOOL);
    }
    return tools;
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

  async function buildBlocks(bot, blocks, signal = null) {
    if (gameMode(bot) !== 'creative') return { status: 'not_creative' };
    if (!bot.creative || typeof bot.creative.setInventorySlot !== 'function' ||
        typeof bot.equip !== 'function' || typeof bot.placeBlock !== 'function' ||
        typeof bot.blockAt !== 'function' || !bot.registry || !bot.registry.blocksByName ||
        !bot.registry.itemsByName) return { status: 'build_api_unavailable' };
    if (!Array.isArray(blocks) || blocks.length < 1 || blocks.length > 64) return { status: 'invalid_blueprint' };

    const seen = new Set(), normalized = [];
    // Whitelist full-cube decorative/building materials. Collision shape alone
    // is not enough: stairs, doors, containers and redstone blocks can still
    // report a solid bounding box in Minecraft registries.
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
    normalized.sort((a, b) => a.y - b.y || a.x - b.x || a.z - b.z);
    const placed = [], skipped = [];
    const Item = require('prismarine-item')(bot.version);

    for (const entry of normalized) {
      if (signal && signal.aborted) return { status: placed.length ? 'partial_cancelled' : 'cancelled', placed, skipped };
      const target = base.offset(entry.x, entry.y, entry.z);
      const current = bot.blockAt(target);
      if (!current || typeof current.name !== 'string') return { status: placed.length ? 'partial' : 'world_unavailable', placed, skipped };
      if (current.name.replace(/^minecraft:/u, '') === entry.block) { skipped.push(entry); continue; }
      if (!['air', 'cave_air', 'void_air'].includes(current.name.replace(/^minecraft:/u, ''))) {
        return { status: placed.length ? 'partial' : 'target_occupied', placed, skipped, blockedAt: entry };
      }

      const protectedEntities = Object.values(bot.players || {}).map(row => row && row.entity).filter(entity => entity && entity.position);
      if (bot.entity && bot.entity.position) protectedEntities.push(bot.entity);
      const occupied = protectedEntities.some(entity => {
        const point = entity.position;
        return point.x >= target.x - 0.35 && point.x <= target.x + 1.35 &&
          point.y >= target.y - 0.1 && point.y <= target.y + 1.9 &&
          point.z >= target.z - 0.35 && point.z <= target.z + 1.35;
      });
      if (occupied) return { status: placed.length ? 'partial' : 'player_in_way', placed, skipped, blockedAt: entry };

      let support = null, face = null;
      for (const direction of directions) {
        const reference = bot.blockAt(target.offset(-direction.x, -direction.y, -direction.z));
        if (reference && reference.boundingBox === 'block' && reference.position) {
          support = reference;
          face = new Vec3(direction.x, direction.y, direction.z);
          break;
        }
      }
      if (!support) return { status: placed.length ? 'partial' : 'no_support', placed, skipped, blockedAt: entry };

      try {
        const item = new Item(bot.registry.itemsByName[entry.block].id, 64, 0);
        await bot.creative.setInventorySlot(36, item);
        await bot.equip(item, 'hand');
        await bot.placeBlock(support, face);
      } catch (_) {
        return { status: placed.length ? 'partial' : 'placement_failed', placed, skipped, blockedAt: entry };
      }
      const updated = bot.blockAt(target);
      if (!updated || updated.name.replace(/^minecraft:/u, '') !== entry.block) {
        return { status: placed.length ? 'partial' : 'verification_failed', placed, skipped, blockedAt: entry };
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
    const bot = getBot();
    if (!isReady() || !bot || !bot.entity) return { status: 'unavailable', reason: 'bot_not_ready' };
    if (signal && signal.aborted) return { status: 'cancelled' };

    if (name === 'start_social_conversation') {
      if (!canSocialize({ sender, bound })) return { status: 'not_authorized' };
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
      const targetName = targetRow.username;
      try {
        queued = Boolean(sendPublicMessage('@' + targetName + ' ' + args.message.trim(), {
          onConfirmed: () => {
            if (closed) return;
            armSocialNoResponse(targetName, sender, args.continueOnSilence === true);
            try { noteAffect('social_outreach', { player: targetName }); } catch (_) {}
          },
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
      if (!canBuild({ sender, bound })) return { status: 'not_authorized' };
      if (Object.keys(args).length !== 1 || !Array.isArray(args.blocks)) return { status: 'invalid_arguments' };
      if (signal && signal.aborted) return { status: 'cancelled' };
      try {
        return await withBuildLock(() => buildBlocks(bot, args.blocks, signal));
      } catch (_) {
        return { status: 'build_lock_failed' };
      }
    }

    if (name === 'run_server_command') {
      if (!canRunCommands({ sender, bound })) return { status: 'not_authorized' };
      const keys = Object.keys(args).sort();
      if (keys.length === 1 && keys[0] === 'approval_token') {
        const token = args.approval_token;
        if (typeof token !== 'string' || !/^[A-F0-9]{6}$/u.test(token)) return { status: 'invalid_arguments' };
        const ownerKey = approvalOwnerKey(sender), pending = pendingCommandApprovals.get(ownerKey), time = now();
        if (!pending || !Number.isFinite(time) || time < pending.createdAt || time - pending.createdAt > commandApprovalTtlMs) {
          pendingCommandApprovals.delete(ownerKey);
          return { status: 'approval_expired_or_missing' };
        }
        if (token !== pending.token || !commandConfirmationMatches(message, pending.token)) {
          return { status: 'confirmation_mismatch' };
        }
        // Consume before dispatch so a replay cannot submit the command twice.
        pendingCommandApprovals.delete(ownerKey);
        try {
          if (sendServerCommand) {
            return sendServerCommand(pending.command)
              ? { status: 'queued', delivery: 'unconfirmed', confirmed: true, command: pending.command }
              : { status: 'send_failed' };
          }
          if (typeof bot.chat !== 'function') return { status: 'unavailable', reason: 'chat_unavailable' };
          bot.chat(pending.command);
          return { status: 'submitted', confirmed: true, command: pending.command };
        } catch (_) {
          return { status: 'failed' };
        }
      }
      if (keys.length !== 1 || keys[0] !== 'command' ||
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

      if (slashPrefix === '//' || requiresCommandApproval(command)) {
        const ownerKey = approvalOwnerKey(sender), time = now();
        if (!Number.isFinite(time)) return { status: 'approval_clock_unavailable' };
        let pending = pendingCommandApprovals.get(ownerKey);
        if (pending && (time < pending.createdAt || time - pending.createdAt > commandApprovalTtlMs)) {
          pendingCommandApprovals.delete(ownerKey);
          pending = null;
        }
        if (!pending || pending.command !== wireCommand) {
          const approvalToken = crypto.randomBytes(3).toString('hex').toUpperCase();
          pendingCommandApprovals.delete(ownerKey);
          pendingCommandApprovals.set(ownerKey, { command: wireCommand, token: approvalToken, createdAt: time });
          while (pendingCommandApprovals.size > 128) pendingCommandApprovals.delete(pendingCommandApprovals.keys().next().value);
          return { status: 'approval_required', command: wireCommand, approval_token: approvalToken,
            expiresInMs: commandApprovalTtlMs };
        }
        return { status: 'approval_required', command: wireCommand, approval_token: pending.token,
          expiresInMs: Math.max(0, commandApprovalTtlMs - (time - pending.createdAt)) };
      }

      try {
        if (sendServerCommand) {
          return sendServerCommand(wireCommand)
            ? { status: 'queued', delivery: 'unconfirmed' }
            : { status: 'send_failed' };
        }
        if (typeof bot.chat !== 'function') return { status: 'unavailable', reason: 'chat_unavailable' };
        bot.chat(wireCommand);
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
    pendingCommandApprovals.clear();
  }

  function clearCommandApprovals() { pendingCommandApprovals.clear(); }

  return { definitions, execute, inspectWorld: () => inspectWorld(getBot()), notePublicMessage, clearCommandApprovals, close };
}

module.exports = { createGameTools, inspectWorld, READ_TOOLS, CONTROL_TOOLS, COMMAND_TOOL, SOCIAL_TOOL, BUILD_TOOL, requiresCommandApproval, commandConfirmationMatches };
