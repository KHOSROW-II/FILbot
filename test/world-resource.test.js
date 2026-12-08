'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const md = require('minecraft-data')('1.20.4');
const Block = require('prismarine-block')('1.20.4');
const Recipe = require('prismarine-recipe')(md).Recipe;
const { createResourceHost } = require('../src/world/resource-host');
const { createAutoAgent } = require('../src/agents/auto-agent');

// A deterministic world/inventory adapter, NOT a Minecraft network server.
// Uses real block and recipe data; path and block updates are simulated.
function simulatedWorld({ pickup = true, full = false } = {}) {
  const bot = new EventEmitter();
  bot._client = { state: 'play' }; bot.registry = md;
  bot.game = { dimension: 'overworld', gameMode: 'survival' };
  bot.entity = { position: new Vec3(0, 64, 0) }; bot.entities = {};
  const inventory = {}, actions = []; let logPresent = true, pendingDrop = false, safe = true;
  const tree = new Vec3(8, 64, 0), leaf = new Vec3(8, 66, 0);
  function makeBlock(name, p) { const block = Block.fromStateId(md.blocksByName[name].minStateId, 0); block.position = p.clone(); return block; }
  bot.inventory = { items: () => Object.entries(inventory).map(([name, count]) => ({ name, count })), firstEmptyInventorySlot: () => full ? null : 9 };
  bot.blockAt = p => makeBlock(logPresent && p.equals(tree) ? 'oak_log' : p.equals(leaf) ? 'oak_leaves' : 'air', p);
  bot.findBlocks = () => logPresent ? [tree] : [];
  bot.canDigBlock = b => b.position.distanceTo(bot.entity.position) < 4;
  bot.canSeeBlock = () => true; bot.world = {}; bot.heldItem = null;
  bot.lookAt = async () => {};
  bot.dig = async b => { actions.push('dig:' + b.name); logPresent = false; pendingDrop = true; };
  bot.stopDigging = () => { actions.push('stopDigging'); };
  bot.pathfinder = { goal: null, setGoal(goal) {
    this.goal = goal; bot.emit('goal_updated', goal);
    if (goal) setImmediate(() => {
      if (this.goal !== goal) return;
      bot.entity.position = goal.pos ? new Vec3(6, 64, 0) : new Vec3(8, 64, 0);
      if (pendingDrop && pickup) { inventory.oak_log = (inventory.oak_log || 0) + 1; pendingDrop = false; }
      bot.emit('goal_reached', goal);
    });
  } };
  const state = () => ({ inventory: { ...inventory }, ready: safe, manualMovement: false, followTarget: null, health: 20, food: 20, world: resource.observation() });
  const resource = createResourceHost({ getBot: () => bot, isSafe: () => safe, allowWorldChanges: () => true });
  function recipe(item) { const def = md.itemsByName[item]; return def && Recipe.find(def.id, null).find(r => !r.requiresTable && r.delta.every(d => d.count >= 0 || (inventory[md.items[d.id].name] || 0) + d.count >= 0)); }
  const host = { observe: state, findLogs: resource.findLogs, gatherLog: resource.gatherLog, canCraft: item => Boolean(recipe(item)), async craftOne(item) {
    const r = recipe(item); if (!r) throw Error('recipe unavailable'); actions.push('craft:' + item);
    for (const d of r.delta) { const name = md.items[d.id].name; inventory[name] = (inventory[name] || 0) + d.count; if (!inventory[name]) delete inventory[name]; }
  } };
  return { bot, host, resource, inventory, actions, tree, setSafe: value => { safe = value; }, removeLog: () => { logPresent = false; } };
}
const config = { mode: 'default', intervalMs: 1000, timeoutMs: 100, provider: 'none', model: '', baseUrl: '' };

test('bounded world observation and tree discovery use real block properties and dimension', () => {
  const w = simulatedWorld(); const found = w.resource.findLogs();
  assert.equal(found.length, 1); assert.equal(found[0].name, 'oak_log'); assert.equal(found[0].distance, 8); assert.equal(found[0].dimension, 'overworld');
  assert.equal(w.resource.observation().position.x, 0);
  w.bot.game.dimension = 'the_nether'; assert.equal(w.resource.observation().dimension, 'the_nether');
  const full = simulatedWorld({ full: true }); assert.deepEqual(full.resource.findLogs(), []);
});
test('offline simulated integration: find tree, navigate, dig, collect inventory and craft a table', async () => {
  const w = simulatedWorld(); const agent = createAutoAgent({ host: w.host, config });
  for (let i = 0; i < 5; i++) await agent.tick();
  assert.deepEqual(w.actions, ['dig:oak_log', 'craft:oak_planks', 'craft:crafting_table']);
  assert.equal(w.inventory.crafting_table, 1);
  assert.deepEqual(agent.memory().filter(x => x.type === 'goal_completed').map(x => x.id), ['collect_logs', 'craft_table']);
});
test('disappearing resource and dimension changes prevent digging', async () => {
  const w = simulatedWorld(); const target = w.resource.findLogs()[0]; w.removeLog();
  await assert.rejects(w.resource.gatherLog(target, new AbortController().signal)); assert.deepEqual(w.actions, []);
  const w2 = simulatedWorld(); const target2 = w2.resource.findLogs()[0]; w2.bot.game.dimension = 'the_end';
  await assert.rejects(w2.resource.gatherLog(target2, new AbortController().signal)); assert.deepEqual(w2.actions, []);
});
test('unreachable target and cancellation stop navigation rather than claiming arrival', async () => {
  const w = simulatedWorld(); w.bot.pathfinder.setGoal = function (goal) { this.goal = goal; w.bot.emit('goal_updated', goal); if (goal) setImmediate(() => w.bot.emit('path_update', { status: 'noPath' })); };
  await assert.rejects(w.resource.gatherLog(w.resource.findLogs()[0], new AbortController().signal), /navigation/); assert.deepEqual(w.actions, []);
  const w2 = simulatedWorld(); w2.bot.pathfinder.setGoal = function (goal) { this.goal = goal; w2.bot.emit('goal_updated', goal); };
  const abort = new AbortController(); const work = w2.resource.gatherLog(w2.resource.findLogs()[0], abort.signal); abort.abort();
  await assert.rejects(work, /cancel/); assert.equal(w2.bot.pathfinder.goal, null); assert.deepEqual(w2.actions, []);
});
test('dig resolution and block removal without inventory gain do not count as success', async () => {
  const w = simulatedWorld({ pickup: false });
  await assert.rejects(w.resource.gatherLog(w.resource.findLogs()[0], new AbortController().signal), /not collected/);
  assert.deepEqual(w.actions, ['dig:oak_log']); assert.equal(w.inventory.oak_log, undefined);
});
test('false navigation arrival cannot cause digging from a distance', async () => {
  const w = simulatedWorld(); w.bot.pathfinder.setGoal = function (goal) { this.goal = goal; w.bot.emit('goal_updated', goal); if (goal) setImmediate(() => w.bot.emit('goal_reached', goal)); };
  await assert.rejects(w.resource.gatherLog(w.resource.findLogs()[0], new AbortController().signal), /not reachable/); assert.deepEqual(w.actions, []);
});
test('assisted mode requires separate fresh goal and mining approvals', async () => {
  const w = simulatedWorld();
  const agent = createAutoAgent({ host: w.host, config: { ...config, mode: 'assisted', model: 'model', baseUrl: 'http://localhost' }, registry: { generate: async () => ({ text: '{"version":1,"goal_id":"collect_logs"}' }) } });
  await agent.tick(); assert.equal(agent.snapshot().pendingApproval, true); assert.deepEqual(w.actions, []);
  assert.equal(agent.approve(), true); await agent.tick(); assert.equal(agent.snapshot().pendingApproval, true); assert.deepEqual(w.actions, []);
  w.bot.game.dimension = 'the_nether'; assert.equal(agent.approve(), false);
  w.bot.game.dimension = 'overworld'; await agent.tick(); assert.equal(agent.approve(), true);
  await new Promise(resolve => setTimeout(resolve, 30)); await agent.tick();
  assert.deepEqual(w.actions, ['dig:oak_log']);
});
test('explicit collect_logs goal terminates after one verified pickup', async () => {
  const w = simulatedWorld(); const agent = createAutoAgent({ host: w.host, config: { ...config, goal: 'collect_logs' } });
  await agent.tick(); await agent.tick(); await agent.tick();
  assert.deepEqual(w.actions, ['dig:oak_log']); assert.equal(agent.snapshot().goal, 'collect_logs'); assert.equal(agent.snapshot().status, 'completed');
});
test('safety changes during navigation cancel without digging', async () => {
  const w = simulatedWorld(); w.bot.pathfinder.setGoal = function (goal) { this.goal = goal; w.bot.emit('goal_updated', goal); };
  const work = w.resource.gatherLog(w.resource.findLogs()[0], new AbortController().signal);
  w.setSafe(false);
  await assert.rejects(work, /unavailable/); assert.equal(w.bot.pathfinder.goal, null); assert.deepEqual(w.actions, []);
});
test('failed targets are not retried indefinitely for an unchanged tree set', async () => {
  const w = simulatedWorld(); let attempts = 0;
  w.bot.pathfinder.setGoal = function (goal) { this.goal = goal; w.bot.emit('goal_updated', goal); if (goal) { attempts++; setImmediate(() => w.bot.emit('path_update', { status: 'noPath' })); } };
  const agent = createAutoAgent({ host: w.host, config });
  for (let i = 0; i < 6; i++) await agent.tick();
  assert.equal(attempts, 1); assert.equal(agent.snapshot().status, 'no feasible goal');
});
test('cancellation stops an in-progress dig and retains the lock until it settles', async () => {
  const w = simulatedWorld(); let settle;
  w.bot.dig = () => { w.bot.targetDigBlock = { position: w.tree }; return new Promise(resolve => { settle = resolve; }); };
  const agent = createAutoAgent({ host: w.host, config });
  const work = agent.tick();
  while (!settle) await new Promise(setImmediate);
  agent.pause(); await work;
  assert.ok(w.actions.includes('stopDigging')); assert.equal(agent.inventoryBusy(), true);
  settle(); await new Promise(setImmediate); assert.equal(agent.inventoryBusy(), false);
});
test('full inventory never invokes Mineflayer unequip, which could drop the held stack', async () => {
  const w = simulatedWorld({ full: true });
  w.inventory.oak_log = 2; w.bot.heldItem = { name: 'diamond_pickaxe' };
  w.bot.unequip = async () => { throw Error('must not unequip'); };
  await assert.rejects(w.resource.gatherLog(w.resource.findLogs()[0], new AbortController().signal), /no safe empty slot/);
  assert.deepEqual(w.actions, []);
});
test('world changes are denied by default even if a caller supplies a target', async () => {
  const w = simulatedWorld(); const target = w.resource.findLogs()[0];
  const denied = createResourceHost({ getBot: () => w.bot, isSafe: () => true });
  assert.deepEqual(denied.findLogs(), []);
  await assert.rejects(denied.gatherLog(target, new AbortController().signal), /not authorized/);
  assert.deepEqual(w.actions, []);
});

test('entity observation never reads deprecated mobType accessor', () => {
  const w = simulatedWorld();
  const entity = {
    name: 'zombie',
    type: 'mob',
    displayName: 'Zombie',
    position: new Vec3(2, 64, 0)
  };
  Object.defineProperty(entity, 'mobType', {
    configurable: true,
    get() { throw new Error('deprecated mobType getter was accessed'); }
  });
  w.bot.entities = { 1: entity };
  const observed = w.resource.observation();
  assert.equal(observed.entities[0].type, 'zombie');
  assert.equal(observed.entities[0].potentialThreat, true);
});
