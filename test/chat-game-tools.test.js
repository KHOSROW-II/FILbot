'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGameTools, inspectWorld } = require('../src/ai/game-tools');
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

test('read-only world and server tools are always available, but movement tools require authorization', () => {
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
  const denied = tools.definitions({ sender: 'Bob', bound: false }).map(tool => tool.function.name);
  assert.deepEqual(denied, ['inspect_world', 'server_command_suggestions']);
  const allowed = tools.definitions({ sender: 'Alice', bound: false }).map(tool => tool.function.name);
  assert.deepEqual(allowed, ['inspect_world', 'server_command_suggestions', 'follow_me', 'stop_following_me', 'look_at_me', 'run_server_command']);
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
  assert.deepEqual(await tools.execute({ name: 'follow_me', arguments: {}, sender: 'Bob' }), { status: 'not_authorized' });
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

test('run_server_command sends one command as the bot account and relies on server permissions', async () => {
  const bot = makeBot();
  const sent = [];
  bot.chat = message => sent.push(message);
  const tools = createGameTools({
    getBot: () => bot,
    isReady: () => true,
    canControl: ({ sender }) => sender.toLowerCase() === 'alice',
    canRunCommands: ({ sender }) => sender.toLowerCase() === 'alice',
    getFollowTarget: () => null,
    followPlayer: () => {},
    stopMovement: () => {}
  });
  assert.deepEqual(await tools.execute({ name: 'run_server_command', arguments: { command: '/spawn' }, sender: 'Alice' }), { status: 'submitted' });
  assert.deepEqual(sent, ['/spawn']);
  assert.deepEqual(await tools.execute({ name: 'run_server_command', arguments: { command: 'op Bob' }, sender: 'Bob' }), { status: 'not_authorized' });
  assert.deepEqual(await tools.execute({ name: 'run_server_command', arguments: { command: 'spawn\n/op Bob' }, sender: 'Alice' }), { status: 'invalid_arguments' });
  assert.deepEqual(await tools.execute({ name: 'run_server_command', arguments: { command: 'spawn;op Bob' }, sender: 'Alice' }), { status: 'invalid_arguments' });
  assert.deepEqual(sent, ['/spawn']);
});

test('chat control allowlist accepts explicit usernames and rejects malformed entries', () => {
  assert.deepEqual(parseAgentConfig(['--chat-control-users', 'Alice, Bob'], {}).chatControlUsers, ['alice', 'bob']);
  assert.deepEqual(parseAgentConfig([], { FILBOT_CHAT_CONTROL_USERS: 'Alice, Bob' }).chatControlUsers, ['alice', 'bob']);
  assert.deepEqual(parseAgentConfig([], {}).chatControlUsers, []);
  assert.throws(() => parseAgentConfig(['--chat-control-users', 'not a name'], {}), /Chat control users/);
});
