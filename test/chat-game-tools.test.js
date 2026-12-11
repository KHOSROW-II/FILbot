'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGameTools, inspectWorld, observePlayerChatPrefix, playerRankDetails, parseRankPriorityOverrides, rankPriorityFor } = require('../src/ai/game-tools');
const { parseAgentConfig } = require('../src/agents/config');

function makeVector(x, y, z) {
  return {
    x, y, z,
    offset(dx, dy, dz) { return makeVector(x + dx, y + dy, z + dz); }
  };
}
function makeBot() {
  const pos = makeVector(10.25, 64, -2.5);
  const targetPos = makeVector(12, 64, -2);
  return {
    username: 'FILbot',
    entity: { position: pos, onGround: true, isInWater: false },
    players: {
      Alice: { username: 'Alice', entity: { position: targetPos, height: 1.8 } },
      FILbot: { username: 'FILbot', entity: { position: pos } }
    },
    entities: {
      1: (() => {
        const entity = { name: 'zombie', type: 'mob', displayName: 'Zombie', position: makeVector(13, 64, -2) };
        Object.defineProperty(entity, 'mobType', {
          configurable: true,
          get() { throw new Error('deprecated mobType getter was accessed'); }
        });
        return entity;
      })(),
      2: { username: 'Alice', position: targetPos }
    },
    inventory: { items: () => [{ name: 'stone', count: 12 }, { name: 'bread', count: 3 }] },
    blockAtCursor: () => ({ name: 'oak_log', position: makeVector(11, 64, -2), diggable: true }),
    blockAt: point => ({ name: point.y < 64 ? 'stone' : 'air', position: point, diggable: true }),
    game: { gameMode: 1, dimension: 'overworld' },
    health: 20,
    food: 17,
    oxygenLevel: 300,
    abilities: { mayFly: true, flying: false },
    isRaining: true,
    thunderState: 0.25,
    time: { day: 8, timeOfDay: 6000 },
    tabComplete: async (...args) => {
      bot.tabArguments = args;
      return [{ match: '/spawn' }, { match: '/home' }, { match: '/op' }];
    },
    lookAt: async point => { bot.lookedAt = point; }
  };
}

test('world inspection returns a bounded snapshot of local game state', () => {
  const bot = makeBot();
  const result = inspectWorld(bot);
  assert.equal(result.status, 'ok');
  assert.equal(result.self.gameMode, 'creative');
  assert.equal(result.self.dimension, 'overworld');
  assert.equal(result.self.health, 20);
  assert.deepEqual(result.inventory, [{ name: 'stone', count: 12 }, { name: 'bread', count: 3 }]);
  assert.equal(result.players[0].name, 'Alice');
  assert.equal(result.entities[0].name, 'zombie');
  assert.equal(result.blocks.lookingAt.name, 'oak_log');
  assert.ok(result.blocks.nearbyCounts.some(block => block.name === 'stone'));
  assert.ok(JSON.stringify(result).length < 12000);
});

test('chat tool manifests expose only the one capability relevant to the sender message', () => {
  const bot = makeBot();
  const tools = createGameTools({
    getBot: () => bot,
    isReady: () => true,
    canControl: ({ sender }) => sender.toLowerCase() === 'alice',
    canRunCommands: ({ sender }) => sender.toLowerCase() === 'alice',
    getFollowTarget: () => null,
    followPlayer: () => {},
    stopMovement: () => {}
  });
  assert.deepEqual(tools.definitions({ sender: 'Bob', message: 'hello everyone' }), []);
  assert.deepEqual(tools.definitions({ sender: 'Bob', message: 'who is online and what ranks do they have?' }).map(tool => tool.function.name), ['list_players']);
  assert.deepEqual(tools.definitions({ sender: 'Bob', message: 'follow me' }).map(tool => tool.function.name), ['follow_me']);
  assert.deepEqual(tools.definitions({ sender: 'Bob', message: 'make friends' }).map(tool => tool.function.name), ['start_social_conversation']);
  assert.deepEqual(tools.definitions({ sender: 'Alice', message: '/spawn' }).map(tool => tool.function.name), ['run_server_command']);
  assert.deepEqual(tools.definitions({ sender: 'Alice', message: 'please accept my tpa request with "/tpaccept"' }).map(tool => tool.function.name), ['run_server_command']);
  assert.deepEqual(tools.definitions({ sender: 'Alice', message: 'لطفاً دستور /gamemode creative رو اجرا کن' }).map(tool => tool.function.name), ['run_server_command']);
  assert.deepEqual(tools.definitions({ sender: 'Alice', message: 'این دستور رو اجرا کن' }).map(tool => tool.function.name), ['run_server_command']);
  assert.deepEqual(tools.definitions({ sender: 'Alice', message: 'set my gamemode to creative' }).map(tool => tool.function.name), ['run_server_command']);
  assert.deepEqual(tools.definitions({ sender: 'Alice', message: 'change my mode to creative' }).map(tool => tool.function.name), ['run_server_command']);
  assert.deepEqual(tools.definitions({ sender: 'Alice', message: 'send me to spawn' }).map(tool => tool.function.name), ['run_server_command']);
  assert.deepEqual(tools.definitions({ sender: 'Alice', message: 'teleport me to spawn' }).map(tool => tool.function.name), ['run_server_command']);
  assert.deepEqual(tools.definitions({ sender: 'Alice', message: 'منو کریتیو کن' }).map(tool => tool.function.name), ['run_server_command']);
  assert.deepEqual(tools.definitions({ sender: 'Alice', message: 'stop following me' }).map(tool => tool.function.name), ['stop_following_me']);
  assert.deepEqual(tools.definitions({ sender: 'Alice', message: 'make me laugh' }), []);
  assert.deepEqual(tools.definitions({ sender: 'Alice', message: 'what does /spawn do?' }), []);
  assert.deepEqual(tools.definitions({ sender: 'Bob', message: 'set my gamemode to creative' }), []);
  assert.deepEqual(tools.definitions({ sender: 'Bob', message: '/spawn' }), []);
});

test('follow tool can only target the sender and reuses the established follow controller', async () => {
  const bot = makeBot();
  let target = null;
  let followed = null;
  const tools = createGameTools({
    getBot: () => bot,
    isReady: () => true,
    canControl: ({ sender, bound }) => bound || sender === 'Alice',
    getFollowTarget: () => target,
    followPlayer: name => { followed = name; target = name; },
    stopMovement: () => { target = null; }
  });
  assert.deepEqual(await tools.execute({ name: 'follow_me', arguments: {}, sender: 'Alice' }), { status: 'started', target: 'Alice' });
  assert.equal(followed, 'Alice');
  assert.deepEqual(await tools.execute({ name: 'follow_me', arguments: { player: 'Bob' }, sender: 'Alice' }), { status: 'invalid_arguments' });
  assert.deepEqual(await tools.execute({ name: 'follow_me', arguments: {}, sender: 'Bob' }), { status: 'player_not_visible' });
});

test('stop-following tool cannot cancel a different player follow', async () => {
  const bot = makeBot();
  let stopped = 0;
  let target = 'Bob';
  const tools = createGameTools({
    getBot: () => bot,
    isReady: () => true,
    canControl: () => true,
    getFollowTarget: () => target,
    followPlayer: () => {},
    stopMovement: () => { stopped++; target = null; }
  });
  assert.deepEqual(await tools.execute({ name: 'stop_following_me', arguments: {}, sender: 'Alice' }), { status: 'not_your_follow' });
  assert.equal(stopped, 0);
  target = 'Alice';
  assert.deepEqual(await tools.execute({ name: 'stop_following_me', arguments: {}, sender: 'Alice' }), { status: 'stopped' });
  assert.equal(stopped, 1);
});

test('look-at tool uses only the current sender and server command tool lists suggestions without executing them', async () => {
  const bot = makeBot();
  const tools = createGameTools({
    getBot: () => bot,
    isReady: () => true,
    canControl: () => true,
    getFollowTarget: () => null,
    followPlayer: () => {},
    stopMovement: () => {}
  });
  const look = await tools.execute({ name: 'look_at_me', arguments: {}, sender: 'Alice' });
  assert.equal(look.status, 'looked_at');
  assert.equal(bot.lookedAt.y, 65.44);
  const commands = await tools.execute({ name: 'server_command_suggestions', arguments: {}, sender: 'Alice' });
  assert.deepEqual(commands.suggestions, ['/spawn', '/home', '/op']);
  assert.deepEqual(bot.tabArguments, ['/', true, false, 1600]);
  assert.match(commands.note, /no server command was executed/);
});

test('run_server_command queues one command through the application outbox and relies on server permissions', async () => {
  const bot = makeBot();
  const commands = [];
  const tools = createGameTools({
    getBot: () => bot, isReady: () => true,
    canRunCommands: ({ sender }) => sender === 'Alice',
    sendServerCommand: command => { commands.push(command); return true; },
    getFollowTarget: () => null, followPlayer: () => {}, stopMovement: () => {}
  });
  assert.deepEqual(await tools.execute({ name: 'run_server_command', arguments: { command: '/spawn' }, sender: 'Alice' }),
    { status: 'queued', delivery: 'unconfirmed' });
  assert.deepEqual(commands, ['/spawn']);
  assert.deepEqual(await tools.execute({ name: 'run_server_command', arguments: { command: 'op Bob' }, sender: 'Bob' }),
    { status: 'not_authorized' });
  assert.deepEqual(await tools.execute({ name: 'run_server_command', arguments: { command: 'spawn\n/op Bob' }, sender: 'Alice' }),
    { status: 'invalid_arguments' });
  assert.deepEqual(await tools.execute({ name: 'run_server_command', arguments: { command: 'spawn;op Bob' }, sender: 'Alice' }),
    { status: 'invalid_arguments' });
});

test('run_server_command returns a correlated server rejection instead of reducing it to queued', async () => {
  let received;
  const tools = createGameTools({
    getBot: () => makeBot(), isReady: () => true,
    canRunCommands: ({ sender }) => sender === 'Alice',
    sendServerCommand: async (command, metadata) => {
      received = { command, metadata };
      return { status: 'server_rejected', reason: 'no_pending_teleport_request' };
    },
    getFollowTarget: () => null, followPlayer: () => {}, stopMovement: () => {}
  });
  const result = await tools.execute({
    name: 'run_server_command', sender: 'Alice',
    arguments: { command: '/tpaccept' }
  });
  assert.deepEqual(result, { status: 'server_rejected', reason: 'no_pending_teleport_request' });
  assert.deepEqual(received, { command: '/tpaccept', metadata: { sender: 'Alice', command: '/tpaccept' } });
  tools.close();
});

test('list_players returns server-provided tab display names and rank prefixes without inventing missing ranks', async () => {
  const bot = makeBot();
  bot.players.Alice.displayName = { toString: () => '§6[VIP] Alice' };
  bot.players.Remote = { username: 'Remote', entity: null, displayName: { toString: () => 'Remote' } };
  bot.teamMap = {
    Alice: { team: 'vip', prefix: { toString: () => '§6[VIP] ' }, suffix: { toString: () => '' } }
  };
  const tools = createGameTools({
    getBot: () => bot, isReady: () => true,
    getFollowTarget: () => null, followPlayer: () => {}, stopMovement: () => {}
  });
  const result = await tools.execute({ name: 'list_players', sender: 'Alice', arguments: {} });
  assert.equal(result.status, 'ok');
  assert.equal(result.onlineCount, 2);
  assert.deepEqual(result.players.find(player => player.name === 'Alice'), {
    name: 'Alice', rank: '[VIP]', rankSource: 'scoreboard_team_prefix',
    displayName: '[VIP] Alice', team: 'vip', teamPrefix: '[VIP]', teamSuffix: null,
    visible: true, position: { x: 12, y: 64, z: -2 }, distance: 1.82,
    gamemode: 'unknown', ping: null
  });
  const remote = result.players.find(player => player.name === 'Remote');
  assert.equal(remote.rank, 'unknown');
  assert.equal(remote.rankSource, 'unknown');
  assert.equal(remote.visible, false);
  tools.close();
});

test('list_players uses scoreboard list display names when no team prefix exists', async () => {
  const bot = makeBot();
  bot.players.ScoreUser = { username: 'ScoreUser', entity: null, displayName: { toString: () => 'ScoreUser' } };
  bot.scoreboard = {
    list: { itemsMap: {
      ScoreUser: { displayName: { toString: () => '§b[MOD] ScoreUser' } }
    } }
  };
  const result = require('../src/ai/game-tools').listOnlinePlayers(bot);
  const player = result.players.find(row => row.name === 'ScoreUser');
  assert.equal(player.rank, '[MOD]');
  assert.equal(player.rankSource, 'scoreboard_list_display_name');
  assert.equal(player.displayName, '[MOD] ScoreUser');
});

test('command suggestion failure never blocks an explicitly requested server command', async () => {
  const bot = makeBot();
  let suggestionCalls = 0;
  bot.tabComplete = async () => {
    suggestionCalls++;
    throw new Error('server tab completion is unavailable');
  };
  const sent = [];
  const tools = createGameTools({
    getBot: () => bot, isReady: () => true,
    canRunCommands: ({ sender }) => sender === 'Alice',
    sendServerCommand: command => { sent.push(command); return true; },
    getFollowTarget: () => null, followPlayer: () => {}, stopMovement: () => {}
  });

  const suggestions = await tools.execute({
    name: 'server_command_suggestions', sender: 'Alice', arguments: {}
  });
  assert.equal(suggestions.status, 'failed');

  const result = await tools.execute({
    name: 'run_server_command', sender: 'Alice', arguments: { command: '/spawn' }
  });
  assert.deepEqual(result, { status: 'queued', delivery: 'unconfirmed' });
  assert.deepEqual(sent, ['/spawn']);
  assert.equal(suggestionCalls, 1, 'direct command execution does not invoke tab completion');
  tools.close();
});

test('authorized owner commands execute directly without a second approval step', async () => {
  const bot = makeBot();
  const sent = [];
  const tools = createGameTools({
    getBot: () => bot, isReady: () => true,
    canRunCommands: ({ sender }) => sender === 'Alice',
    sendServerCommand: command => { sent.push(command); return true; },
    getFollowTarget: () => null, followPlayer: () => {}, stopMovement: () => {}
  });
  const commands = ['/stop', '/execute as @s run tp @s ~ ~ ~', '/tpa WahramV', '//set stone'];
  for (const command of commands) {
    const result = await tools.execute({
      name: 'run_server_command', sender: 'Alice', message: 'I approve, run it',
      arguments: { command }
    });
    assert.deepEqual(result, { status: 'queued', delivery: 'unconfirmed' });
  }
  assert.deepEqual(sent, commands);

  const unauthorized = await tools.execute({
    name: 'run_server_command', sender: 'Bob', message: 'run /stop',
    arguments: { command: '/stop' }
  });
  assert.equal(unauthorized.status, 'not_authorized');
  assert.deepEqual(sent, commands);

  const obsoleteApprovalToken = await tools.execute({
    name: 'run_server_command', sender: 'Alice',
    arguments: { approval_token: 'ABC123' }
  });
  assert.equal(obsoleteApprovalToken.status, 'invalid_arguments');

  const tripleSlash = await tools.execute({
    name: 'run_server_command', sender: 'Alice',
    arguments: { command: '///set stone' }
  });
  assert.equal(tripleSlash.status, 'invalid_arguments');
  tools.close();
});

test('chat control allowlist accepts explicit usernames and rejects malformed entries', () => {
  assert.deepEqual(parseAgentConfig(['--chat-control-users', 'Alice, Bob'], {}).chatControlUsers, ['alice', 'bob']);
  assert.deepEqual(parseAgentConfig([], { FILBOT_CHAT_CONTROL_USERS: 'Alice, Bob' }).chatControlUsers, ['alice', 'bob']);
  assert.deepEqual(parseAgentConfig([], {}).chatControlUsers, []);
  assert.throws(() => parseAgentConfig(['--chat-control-users', 'not a name'], {}), /Chat control users/);
});

test('online roster includes players outside render distance', () => {
  const bot = makeBot();
  bot.players.Remote = { username: 'Remote', entity: null };
  const result = inspectWorld(bot);
  const remote = result.players.find(player => player.name === 'Remote');
  assert.ok(remote);
  assert.equal(remote.visible, false);
  assert.equal(remote.position, null);
});

test('automatic social target selection skips players who repeatedly ignored the bot', async () => {
  const bot = makeBot();
  bot.players.Bob = { username: 'Bob', entity: null };
  bot.players.Charlie = { username: 'Charlie', entity: null };
  let sent = [];
  const tools = createGameTools({
    getBot: () => bot, isReady: () => true, canSocialize: () => true,
    getFollowTarget: () => null, followPlayer: () => {}, stopMovement: () => {},
    isSocialOptedOut: async () => false,
    getSocialPreference: async player => player === 'Bob' ? { noResponseStreak: 1 } : { noResponseStreak: 0 },
    sendPublicMessage: message => { sent.push(message); return true; }
  });
  const result = await tools.execute({
    name: 'start_social_conversation', sender: 'Alice',
    arguments: { target: 'auto', message: 'Hi, want to explore?' }
  });
  assert.equal(result.status, 'queued');
  assert.equal(result.target, 'Charlie');
  assert.deepEqual(sent, ['@Charlie Hi, want to explore?']);
  tools.close();
});

test('social outreach is public, respects opt-outs, queues one message and does not wait', async () => {
  const bot = makeBot();
  bot.players.Bob = { username: 'Bob', entity: null };
  let now = 100000, queued = [], affect = [], timerCallback = null;
  const tools = createGameTools({
    getBot: () => bot, isReady: () => true,
    canControl: () => false, canRunCommands: () => false,
    canSocialize: ({ sender }) => sender === 'Alice',
    getFollowTarget: () => null, followPlayer: () => {}, stopMovement: () => {},
    sendPublicMessage: (message, callbacks) => { queued.push(message); callbacks.onConfirmed(); return true; },
    isSocialOptedOut: async player => player === 'OptOut',
    noteAffect: (event, details) => affect.push({ event, details }),
    now: () => now,
    setTimer: callback => { timerCallback = callback; return { callback }; },
    clearTimer: () => {}
  });
  const names = tools.definitions({ sender: 'Alice', message: 'make friends' }).map(tool => tool.function.name);
  assert.deepEqual(names, ['start_social_conversation']);
  assert.deepEqual(tools.definitions({ sender: 'Remote', message: 'make friends' }).map(tool => tool.function.name), ['start_social_conversation']);
  assert.deepEqual(await tools.execute({ name: 'start_social_conversation', sender: 'Alice', arguments: { target: 'Alice', message: 'Hi!' } }), { status: 'target_unavailable' });
  assert.deepEqual(await tools.execute({ name: 'start_social_conversation', sender: 'Alice', arguments: { target: 'Bob', message: 'Hello, want to explore?' } }),
    { status: 'queued', target: 'Bob', waitsForReply: false, confirmation: 'chat_transport_echo' });
  assert.deepEqual(queued, ['@Bob Hello, want to explore?']);
  assert.ok(affect.some(item => item.event === 'social_outreach'));
  assert.equal(tools.notePublicMessage('Bob'), true);
  assert.ok(affect.some(item => item.event === 'social_success'));
  now += 20000;
  assert.equal(typeof timerCallback, 'function');
  tools.close();
});

test('social no-response timer is armed on protocol submission even when server echo is absent', async () => {
  const bot = makeBot();
  bot.players.Bob = { username: 'Bob', entity: null };
  let timerCallback = null, timerArmed = 0, sent = [];
  const tools = createGameTools({
    getBot: () => bot, isReady: () => true, canSocialize: () => true,
    getFollowTarget: () => null, followPlayer: () => {}, stopMovement: () => {},
    sendPublicMessage: (message, callbacks) => {
      sent.push(message);
      callbacks.onSubmitted();
      return true;
    },
    isSocialOptedOut: async () => false,
    getSocialPreference: async () => ({ noResponseStreak: 0 }),
    setTimer: callback => { timerCallback = callback; timerArmed++; return { callback }; },
    clearTimer: () => {},
    now: () => 200000
  });
  const result = await tools.execute({
    name: 'start_social_conversation', sender: 'Alice',
    arguments: { target: 'Bob', message: 'Hey, want to explore?', continueOnSilence: true }
  });
  assert.equal(result.status, 'queued');
  assert.deepEqual(sent, ['@Bob Hey, want to explore?']);
  assert.equal(timerArmed, 1);
  assert.equal(typeof timerCallback, 'function');
  tools.close();
});

test('social outreach refuses opted-out targets and backs off without waiting when ignored', async () => {
  const bot = makeBot();
  bot.players.Bob = { username: 'Bob', entity: null };
  let affect = [], callback = null, sent = 0, cleared = 0;
  const tools = createGameTools({
    getBot: () => bot, isReady: () => true, canSocialize: () => true,
    getFollowTarget: () => null, followPlayer: () => {}, stopMovement: () => {},
    sendPublicMessage: (_message, callbacks) => { sent++; callbacks.onConfirmed(); return true; },
    isSocialOptedOut: async player => player === 'OptOut',
    noteAffect: event => affect.push(event),
    setTimer: fn => { callback = fn; return { fn }; },
    clearTimer: () => { cleared++; }, now: () => 200000
  });
  const denied = await tools.execute({ name: 'start_social_conversation', sender: 'Alice',
    arguments: { target: 'OptOut', message: 'Hello.' } });
  assert.equal(denied.status, 'target_unavailable'); // OptOut is not in this server's online roster.
  const refused = await tools.execute({ name: 'start_social_conversation', sender: 'Alice',
    arguments: { target: 'Bob', message: 'Hello.' } });
  assert.equal(refused.status, 'target_opted_out');
  assert.equal(sent, 0);
  assert.equal(callback, null);

  // Now allow Bob and verify that the tool returns immediately; silence is handled
  // asynchronously by the bounded timer, not by holding the model request open.
  const openTools = createGameTools({
    getBot: () => bot, isReady: () => true, canSocialize: () => true,
    getFollowTarget: () => null, followPlayer: () => {}, stopMovement: () => {},
    sendPublicMessage: (_message, callbacks) => { sent++; callbacks.onConfirmed(); return true; },
    isSocialOptedOut: async () => false,
    noteAffect: event => affect.push(event),
    setTimer: fn => { callback = fn; return { fn }; },
    clearTimer: () => { cleared++; }, now: () => 250000
  });
  const queued = await openTools.execute({ name: 'start_social_conversation', sender: 'Alice',
    arguments: { target: 'Bob', message: 'Want to explore?' } });
  assert.equal(queued.status, 'queued');
  assert.equal(queued.waitsForReply, false);
  assert.equal(typeof callback, 'function');
  callback();
  assert.ok(affect.includes('social_outreach'));
  assert.ok(affect.includes('social_no_response'));
  assert.equal(sent, 1);
  assert.ok(cleared >= 0);
  openTools.close();
  tools.close();
});

test('Creative build tool runs under a shared inventory lock', async () => {
  const bot = makeBot();
  bot.game.gameMode = 1;
  bot.version = '1.20.4';
  bot.creative = { setInventorySlot: async () => {} };
  bot.registry = {
    blocksByName: { oak_planks: { name: 'oak_planks', boundingBox: 'block' } },
    itemsByName: { oak_planks: { id: 5 } }
  };
  const placed = new Map(), key = p => [p.x, p.y, p.z].join(',');
  bot.blockAt = point => {
    const name = placed.get(key(point)) || (point.x === 11 && point.y === 64 && point.z === -3 ? 'stone' : point.y < 64 ? 'stone' : 'air');
    return { name, boundingBox: name === 'air' ? 'empty' : 'block', position: point };
  };
  bot.equip = async () => {};
  bot.placeBlock = async (support, face) => placed.set(key(support.position.plus(face)), 'oak_planks');
  let locked = 0;
  const navigationTargets = [];
  const tools = createGameTools({
    getBot: () => bot, isReady: () => true, canBuild: () => true,
    navigateTo: async target => { navigationTargets.push(target); return { status: 'reached' }; },
    withBuildLock: async operation => { locked++; return operation(); },
    getFollowTarget: () => null, followPlayer: () => {}, stopMovement: () => {}
  });
  const result = await tools.execute({ name: 'build_blocks', sender: 'Alice',
    arguments: { blocks: [{ block: 'oak_planks', x: 1, y: 1, z: 0 }] } });
  assert.equal(result.status, 'completed');
  assert.equal(locked, 1);
});

test('Creative build tool does not place blocks when the approach path is unreachable', async () => {
  const bot = makeBot();
  bot.game.gameMode = 1;
  bot.version = '1.20.4';
  bot.creative = { setInventorySlot: async () => {} };
  bot.registry = {
    blocksByName: { oak_planks: { name: 'oak_planks', boundingBox: 'block' } },
    itemsByName: { oak_planks: { id: 5 } }
  };
  bot.blockAt = point => {
    const name = point.x === 18 && point.y === 64 && point.z === -3 ? 'stone' :
      point.y < 64 ? 'stone' : 'air';
    return { name, boundingBox: name === 'air' ? 'empty' : 'block', position: point };
  };
  let placementCalls = 0;
  bot.equip = async () => {};
  bot.placeBlock = async () => { placementCalls++; };
  const navigationTargets = [];
  const tools = createGameTools({
    getBot: () => bot, isReady: () => true, canBuild: ({ sender }) => sender === 'Alice',
    navigateTo: async target => { navigationTargets.push(target); return { status: 'no_path' }; },
    getFollowTarget: () => null, followPlayer: () => {}, stopMovement: () => {}
  });
  const result = await tools.execute({
    name: 'build_blocks', sender: 'Alice',
    arguments: { blocks: [{ block: 'oak_planks', x: 8, y: 1, z: 0 }] }
  });
  assert.equal(result.status, 'navigation_failed');
  assert.equal(result.navigationStatus, 'no_path');
  assert.equal(navigationTargets.length, 1);
  assert.equal(placementCalls, 0);
  tools.close();
});

test('Creative build tool places and verifies a bounded block without replacing existing blocks', async () => {
  const Vec3 = require('vec3').Vec3;
  const bot = makeBot();
  bot.game.gameMode = 1;
  bot.version = '1.20.4';
  bot.creative = { setInventorySlot: async () => {} };
  bot.registry = {
    blocksByName: { oak_planks: { name: 'oak_planks', boundingBox: 'block' }, oak_stairs: { name: 'oak_stairs', boundingBox: 'block' } },
    itemsByName: { oak_planks: { id: 5 }, oak_stairs: { id: 6 } }
  };
  const placed = new Map();
  const key = position => [position.x, position.y, position.z].join(',');
  bot.blockAt = point => {
    const name = placed.get(key(point)) || (point.x === 18 && point.y === 64 && point.z === -3 ? 'stone' : point.y < 64 ? 'stone' : 'air');
    return { name, boundingBox: name === 'air' ? 'empty' : 'block', position: point };
  };
  bot.equip = async () => {};
  bot.placeBlock = async (support, face) => {
    const target = support.position.plus(face);
    placed.set(key(target), 'oak_planks');
  };
  const navigationTargets = [];
  const tools = createGameTools({
    getBot: () => bot, isReady: () => true, canBuild: ({ sender }) => sender === 'Alice',
    navigateTo: async target => { navigationTargets.push(target); bot.entity.position = makeVector(target.x + 0.5, target.y, target.z + 0.5); return { status: 'reached' }; },
    getFollowTarget: () => null, followPlayer: () => {}, stopMovement: () => {}
  });
  assert.ok(tools.definitions({ sender: 'Alice' }).some(tool => tool.function.name === 'build_blocks'));
  assert.ok(!tools.definitions({ sender: 'Bob' }).some(tool => tool.function.name === 'build_blocks'));
  const result = await tools.execute({ name: 'build_blocks', sender: 'Alice',
    arguments: { blocks: [{ block: 'oak_planks', x: 8, y: 1, z: 0 }] } });
  assert.equal(result.status, 'completed');
  assert.equal(result.count, 1);
  assert.equal(placed.get('18,65,-3'), 'oak_planks');
  assert.ok(navigationTargets.length > 0, 'placement must be preceded by an approach navigation request');
  const blocked = await tools.execute({ name: 'build_blocks', sender: 'Alice',
    arguments: { blocks: [{ block: 'tnt', x: 2, y: 1, z: 0 }] } });
  assert.equal(blocked.status, 'unsupported_block');
  const unsafeInteractive = await tools.execute({ name: 'build_blocks', sender: 'Alice',
    arguments: { blocks: [{ block: 'oak_stairs', x: 2, y: 1, z: 0 }] } });
  assert.equal(unsafeInteractive.status, 'unsupported_block');
});


test('auto social outreach excludes the requester and opted-out players and triggers one silence follow-up', async () => {
  const bot = makeBot();
  bot.players.Bob = { username: 'Bob', entity: null };
  bot.players.Carol = { username: 'Carol', entity: null };
  const sent = [], timers = [], fallback = [];
  const tools = createGameTools({
    getBot: () => bot, isReady: () => true, canSocialize: () => true,
    sendPublicMessage: (message, callbacks) => { sent.push(message); callbacks.onConfirmed(); return true; },
    isSocialOptedOut: async name => name === 'Carol',
    onSocialNoResponse: details => fallback.push(details),
    setTimer: callback => { timers.push(callback); return callback; },
    clearTimer: () => {},
    now: () => 400000
  });
  const result = await tools.execute({
    name: 'start_social_conversation', sender: 'Alice',
    arguments: { target: 'auto', message: 'Hi, want to explore?', continueOnSilence: true }
  });
  assert.equal(result.status, 'queued');
  assert.equal(result.target, 'Bob');
  assert.deepEqual(sent, ['@Bob Hi, want to explore?']);
  assert.equal(timers.length, 1);
  timers[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fallback, [{ target: 'Bob', initiator: 'Alice' }]);
  tools.close();

  const noFollowupTimers = [], noFollowup = [];
  const oneShot = createGameTools({
    getBot: () => bot, isReady: () => true, canSocialize: () => true,
    sendPublicMessage: (_message, callbacks) => { callbacks.onConfirmed(); return true; },
    onSocialNoResponse: details => noFollowup.push(details),
    isSocialOptedOut: async () => false,
    setTimer: callback => { noFollowupTimers.push(callback); return callback; },
    clearTimer: () => {},
    now: () => 500000
  });
  const sentOnce = await oneShot.execute({
    name: 'start_social_conversation', sender: 'Alice',
    arguments: { target: 'Bob', message: 'Hello.' }
  });
  assert.equal(sentOnce.status, 'queued');
  noFollowupTimers[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(noFollowup, []);
  oneShot.close();
});

test('rank detection falls back to a visible chat prefix when scoreboard metadata is absent', () => {
  const bot = makeBot();
  const prefix = observePlayerChatPrefix(bot, 'Alice', '§8[§6VIP§8] §fAlice: hello');
  assert.equal(prefix, '[VIP]');
  const details = playerRankDetails(bot, bot.players.Alice);
  assert.equal(details.rank, '[VIP]');
  assert.equal(details.rankSource, 'chat_message_prefix');
  assert.equal(observePlayerChatPrefix(bot, 'Alice', 'Alice: ordinary message'), null);
  const questionDelimiter = observePlayerChatPrefix(bot, 'Bob', '§8[§cSUPREME§8] §fBob ? hello');
  assert.equal(questionDelimiter, '[SUPREME]');
});

test('coordinate navigation is an on-demand public tool with a strict local range', async () => {
  const bot = makeBot();
  bot.pathfinder = { goto: async () => {} };
  let request = null;
  const tools = createGameTools({
    getBot: () => bot,
    isReady: () => true,
    navigateTo: async input => { request = input; return { status: 'reached', target: { x: input.x, y: input.y, z: input.z } }; }
  });
  assert.deepEqual(tools.definitions({ sender: 'Alice', message: 'go to coordinates 12 64 -4' }).map(tool => tool.function.name), ['navigate_to']);
  const result = await tools.execute({
    name: 'navigate_to', sender: 'Alice', arguments: { x: 12, y: 64, z: -4 }
  });
  assert.equal(result.status, 'reached');
  assert.deepEqual({ x: request.x, y: request.y, z: request.z }, { x: 12, y: 64, z: -4 });
  const tooFar = await tools.execute({
    name: 'navigate_to', sender: 'Alice', arguments: { x: 1000, y: 64, z: -4 }
  });
  assert.equal(tooFar.status, 'out_of_range');
  tools.close();
});

test('tool routing distinguishes block search, player lookup, status and movement intents', () => {
  const bot = makeBot();
  bot.pathfinder = { goto: async () => {} };
  const tools = createGameTools({ getBot: () => bot, isReady: () => true });
  const names = message => tools.definitions({ sender: 'RegularPlayer', message }).map(tool => tool.function.name);
  assert.deepEqual(names('find nearby blocks'), ['find_nearby_blocks']);
  assert.deepEqual(names('where is Alice'), ['locate_player']);
  assert.deepEqual(names('what are your coordinates'), ['inspect_world']);
  assert.deepEqual(names('go to coordinates 12 64 -4'), ['navigate_to']);
  assert.deepEqual(names('who are you'), []);
  tools.close();
});

test('only raw command execution is Owner-only; command suggestions stay public', () => {
  const bot = makeBot();
  const tools = createGameTools({
    getBot: () => bot,
    isReady: () => true,
    canRunCommands: ({ sender }) => sender === 'Owner'
  });
  const names = (sender, message) => tools.definitions({ sender, message }).map(tool => tool.function.name);
  assert.deepEqual(names('RegularPlayer', 'list server commands'), ['server_command_suggestions']);
  assert.deepEqual(names('RegularPlayer', 'چه دستوراتی داریم؟'), ['server_command_suggestions']);
  assert.deepEqual(names('RegularPlayer', 'لیست دستورهای سرور'), ['server_command_suggestions']);
  assert.deepEqual(names('RegularPlayer', 'چه کامندهایی میتونی بزنی؟'), ['server_command_suggestions']);
  assert.deepEqual(names('RegularPlayer', 'دستورها رو از سرور بگیر'), ['server_command_suggestions']);
  assert.deepEqual(names('RegularPlayer', '/spawn'), []);
  assert.deepEqual(names('Owner', '/spawn'), ['run_server_command']);
  tools.close();
});

test('inventory requests use a focused read-only tool instead of the full world snapshot', async () => {
  const bot = makeBot();
  bot.inventory.items = () => [
    { name: 'stone', count: 12, slot: 9 },
    { name: 'bread', count: 3, slot: 10 }
  ];
  bot.inventory.slots = Array(45).fill(null);
  bot.inventory.slots[9] = { name: 'stone', count: 12 };
  bot.inventory.slots[10] = { name: 'bread', count: 3 };
  bot.heldItem = { name: 'stone', count: 12 };
  const tools = createGameTools({ getBot: () => bot, isReady: () => true });
  assert.deepEqual(tools.definitions({ sender: 'RegularPlayer', message: 'check your inventory' }).map(tool => tool.function.name), ['inspect_inventory']);
  const result = await tools.execute({ name: 'inspect_inventory', sender: 'RegularPlayer', arguments: {} });
  assert.equal(result.status, 'ok');
  assert.equal(result.totalItems, 15);
  assert.equal(result.emptySlots, 34);
  assert.deepEqual(result.heldItem, { name: 'stone', count: 12 });
  tools.close();
});

test('rank priority is computed from visible prefixes and supports manual overrides', () => {
  assert.deepEqual(rankPriorityFor('[SUPREME]'), { value: 900, source: 'built_in_heuristic' });
  assert.deepEqual(rankPriorityFor('[HELPER]'), { value: 700, source: 'built_in_heuristic' });
  assert.deepEqual(rankPriorityFor('[CUSTOMRANK]'), { value: null, source: 'unknown' });
  const overrides = parseRankPriorityOverrides('SUPREME=10,HELPER=100,CUSTOMRANK=500');
  assert.deepEqual(rankPriorityFor('[CUSTOMRANK]', overrides), { value: 500, source: 'configured' });
  assert.deepEqual(rankPriorityFor('[HELPER]', overrides), { value: 100, source: 'configured' });
});

test('public TPA tool sends only a request to the requesting online player', async () => {
  const bot = makeBot();
  const commands = [];
  const tools = createGameTools({
    getBot: () => bot,
    isReady: () => true,
    sendServerCommand: command => { commands.push(command); return true; }
  });
  assert.deepEqual(tools.definitions({
    sender: 'Alice', message: 'send tpa request to me "/tpa @Alice"'
  }).map(tool => tool.function.name), ['request_tpa']);
  const result = await tools.execute({ name: 'request_tpa', arguments: {}, sender: 'Alice' });
  assert.deepEqual(result, {
    status: 'queued', target: 'Alice', command: '/tpa Alice', delivery: 'unconfirmed'
  });
  assert.deepEqual(commands, ['/tpa Alice']);
  assert.deepEqual(await tools.execute({
    name: 'request_tpa', arguments: { target: 'Bob' }, sender: 'Alice'
  }), { status: 'invalid_arguments' });
  tools.close();
});

test('highest-rank greeting selects the highest visible prefix and sends one targeted message', async () => {
  const bot = makeBot();
  bot.players.Bob = { username: 'Bob', entity: { position: makeVector(11, 64, -2) } };
  observePlayerChatPrefix(bot, 'Alice', '[SUPREME] Alice: hello');
  observePlayerChatPrefix(bot, 'Bob', '[HELPER] Bob: hello');
  const sent = [];
  const tools = createGameTools({
    getBot: () => bot,
    isReady: () => true,
    sendPublicMessage: (message, callbacks) => { sent.push({ message, callbacks }); return true; },
    isSocialOptedOut: async () => false
  });
  assert.deepEqual(tools.definitions({
    sender: 'Bob', message: 'say hi to highest ranked player in server'
  }).map(tool => tool.function.name), ['greet_highest_ranked_player']);
  const roster = await tools.execute({ name: 'list_players', arguments: {}, sender: 'Bob' });
  assert.equal(roster.players.find(row => row.name === 'Alice').rankPriority, 900);
  const result = await tools.execute({ name: 'greet_highest_ranked_player', arguments: {}, sender: 'Bob' });
  assert.equal(result.status, 'queued');
  assert.equal(result.target, 'Alice');
  assert.equal(result.rank, '[SUPREME]');
  assert.equal(result.rankPrioritySource, 'built_in_heuristic');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].message, '@Alice Hi!');
  tools.close();
});

test('highest-rank greeting refuses to guess when any online player rank is unknown', async () => {
  const bot = makeBot();
  bot.players.Bob = { username: 'Bob', entity: { position: makeVector(11, 64, -2) } };
  bot.players.Charlie = { username: 'Charlie', entity: { position: makeVector(13, 64, -2) } };
  observePlayerChatPrefix(bot, 'Alice', '[SUPREME] Alice: hello');
  observePlayerChatPrefix(bot, 'Bob', '[HELPER] Bob: hello');
  const sent = [];
  const tools = createGameTools({
    getBot: () => bot,
    isReady: () => true,
    sendPublicMessage: message => { sent.push(message); return true; },
    isSocialOptedOut: async () => false
  });
  const result = await tools.execute({
    name: 'greet_highest_ranked_player', arguments: {}, sender: 'Bob'
  });
  assert.deepEqual(result, {
    status: 'rank_coverage_incomplete', knownRankCount: 2, unknownRankCount: 1
  });
  assert.deepEqual(sent, []);
  tools.close();
});

test('manual rank order overrides the built-in heuristic for highest-player selection', async () => {
  const bot = makeBot();
  bot.players.Bob = { username: 'Bob', entity: { position: makeVector(11, 64, -2) } };
  observePlayerChatPrefix(bot, 'Alice', '[SUPREME] Alice: hello');
  observePlayerChatPrefix(bot, 'Bob', '[HELPER] Bob: hello');
  const sent = [];
  const tools = createGameTools({
    getBot: () => bot,
    isReady: () => true,
    rankPriorities: parseRankPriorityOverrides('SUPREME=10,HELPER=100'),
    sendPublicMessage: message => { sent.push(message); return true; },
    isSocialOptedOut: async () => false
  });
  const result = await tools.execute({ name: 'greet_highest_ranked_player', arguments: {}, sender: 'Alice' });
  assert.equal(result.target, 'Bob');
  assert.equal(result.rankPriority, 100);
  assert.equal(result.rankPrioritySource, 'configured');
  assert.deepEqual(sent, ['@Bob Hi!']);
  tools.close();
});

test('direct message tool is public, bounded, and respects target opt-outs', async () => {
  const bot = makeBot();
  const sent = [];
  const tools = createGameTools({
    getBot: () => bot,
    isReady: () => true,
    sendPublicMessage: message => { sent.push(message); return true; },
    isSocialOptedOut: async target => target === 'Alice'
  });
  assert.deepEqual(tools.definitions({
    sender: 'Bob', message: 'send a message to Alice saying hello'
  }).map(tool => tool.function.name), ['send_player_message']);
  const optedOut = await tools.execute({
    name: 'send_player_message', arguments: { target: 'Alice', message: 'Hello!' }, sender: 'Bob'
  });
  assert.equal(optedOut.status, 'target_opted_out');
  assert.deepEqual(sent, []);
  tools.close();
});


test('tool access policy can explicitly expose and execute the server-command tool publicly', async () => {
  const bot = makeBot();
  const commands = [];
  const tools = createGameTools({
    getBot: () => bot,
    isReady: () => true,
    canRunCommands: () => false,
    canUseTool: ({ name }) => name === 'run_server_command',
    sendServerCommand: command => { commands.push(command); return true; },
    getFollowTarget: () => null,
    followPlayer: () => {},
    stopMovement: () => {}
  });

  const definitions = tools.definitions({ sender: 'Bob', message: '/spawn' });
  assert.deepEqual(definitions.map(item => item.function.name), ['run_server_command']);

  const result = await tools.execute({
    name: 'run_server_command',
    arguments: { command: '/spawn' },
    sender: 'Bob'
  });
  assert.deepEqual(result, { status: 'queued', delivery: 'unconfirmed' });
  assert.deepEqual(commands, ['/spawn']);
  tools.close();
});

test('tool access policy blocks direct execution even when an action would otherwise be valid', async () => {
  const bot = makeBot();
  const tools = createGameTools({
    getBot: () => bot,
    isReady: () => true,
    canRunCommands: ({ sender }) => sender === 'Alice',
    canUseTool: ({ name, isOwner }) => name !== 'inspect_world' || isOwner,
    getFollowTarget: () => null,
    followPlayer: () => {},
    stopMovement: () => {}
  });

  assert.deepEqual(
    await tools.execute({ name: 'inspect_world', arguments: {}, sender: 'Bob' }),
    { status: 'not_authorized' }
  );
  assert.equal((await tools.execute({ name: 'inspect_world', arguments: {}, sender: 'Alice' })).status, 'ok');
  tools.close();
});
