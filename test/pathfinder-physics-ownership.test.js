'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const minecraftData = require('minecraft-data');
const {
  pathfinder,
  goals: { GoalNear, GoalFollow }
} = require('mineflayer-pathfinder');

function makeBot() {
  const bot = new EventEmitter();
  bot.registry = minecraftData('1.20.4');
  bot.game = { gameMode: 'survival', minY: -64 };
  bot.entity = {
    position: new Vec3(10.25, 64, 10.25),
    velocity: new Vec3(0.3, -0.1, 0.2),
    onGround: true,
    effects: {}
  };
  bot.entities = {};
  bot.inventory = { items: () => [] };
  bot.controlState = { forward: false, sprint: false };
  bot.clearControlStates = () => {
    for (const name of Object.keys(bot.controlState)) bot.controlState[name] = false;
  };
  bot.setControlState = (name, value) => { bot.controlState[name] = value; };
  bot.blockAt = () => null;
  bot.look = () => {};
  bot.lookAt = () => {};
  return bot;
}

test('goto rejects an unreachable goal instead of resolving an empty noPath result', async () => {
  const bot = makeBot();
  pathfinder(bot);
  const goal = new GoalNear(30, 64, 30, 0);
  const pending = bot.pathfinder.goto(goal);
  // A* uses an empty best path when no route can be found. This must not be
  // interpreted as already being at the destination.
  bot.emit('path_update', { status: 'noPath', path: [] });
  await assert.rejects(pending, { name: 'NoPath' });
});

test('stop while idle does not abort the next pathfinder goal', async () => {
  const bot = makeBot();
  pathfinder(bot);
  bot.pathfinder.stop();
  const goal = new GoalNear(10, 64, 10, 1);
  const pending = bot.pathfinder.goto(goal);
  bot.emit('physicsTick');
  await pending;
  assert.equal(bot.pathfinder.goal, null);
});

test('static GoalNear completion clears Pathfinder controls without changing physics position or velocity', () => {
  const bot = makeBot();
  pathfinder(bot);
  bot.pathfinder.setGoal(new GoalNear(10, 64, 10, 1));

  // setGoal clears controls itself. Restore them to verify the completion path
  // owns only those controls when its fullStop helper runs.
  bot.setControlState('forward', true);
  bot.setControlState('sprint', true);
  const position = bot.entity.position.clone();
  const velocity = bot.entity.velocity.clone();

  bot.emit('physicsTick');

  assert.equal(bot.pathfinder.goal, null);
  assert.deepEqual(bot.controlState, { forward: false, sprint: false });
  assert.deepEqual(bot.entity.position, position, 'goal completion must not recenter the entity');
  assert.deepEqual(bot.entity.velocity, velocity, 'goal completion must preserve simulated inertia');
});

test('a completed dynamic follow goal clears controls but remains active and preserves physics state', () => {
  const bot = makeBot();
  const target = { position: new Vec3(15.25, 64, 10.25) };
  pathfinder(bot);
  const goal = new GoalFollow(target, 1);
  bot.pathfinder.setGoal(goal, true);
  bot.setControlState('forward', true);
  bot.setControlState('sprint', true);
  const position = bot.entity.position.clone();
  const velocity = bot.entity.velocity.clone();
  let reachedEvents = 0;
  bot.on('goal_reached', () => { reachedEvents += 1; });

  // The live target moves into range while Pathfinder still holds the previous
  // route's controls; dynamic completion must release them without killing the goal.
  target.position = new Vec3(10.25, 64, 10.25);
  bot.emit('physicsTick');

  assert.equal(bot.pathfinder.goal, goal, 'dynamic goals remain live so they can follow a moving target');
  assert.equal(reachedEvents, 0, 'dynamic goals do not emit permanent goal completion');
  assert.deepEqual(bot.controlState, { forward: false, sprint: false });
  assert.deepEqual(bot.entity.position, position, 'goal completion must not recenter the entity');
  assert.deepEqual(bot.entity.velocity, velocity, 'goal completion must preserve simulated inertia');
});

test('an invalid Pathfinder goal stops cleanly without teleporting or zeroing velocity', () => {
  const bot = makeBot();
  pathfinder(bot);
  bot.pathfinder.setGoal({
    isValid: () => false,
    hasChanged: () => false,
    isEnd: () => false
  });
  bot.setControlState('forward', true);
  bot.setControlState('sprint', true);
  const position = bot.entity.position.clone();
  const velocity = bot.entity.velocity.clone();

  bot.emit('physicsTick');

  assert.equal(bot.pathfinder.goal, null);
  assert.deepEqual(bot.controlState, { forward: false, sprint: false });
  assert.deepEqual(bot.entity.position, position);
  assert.deepEqual(bot.entity.velocity, velocity);
});
