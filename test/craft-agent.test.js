'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mcData = require('minecraft-data')('1.20.4');
const Recipe = require('prismarine-recipe')(mcData).Recipe;
const { createCraftAgent } = require('../src/agents/craft-agent');
const { SkillRegistry } = require('../src/skills/registry');
const { createInventorySkills } = require('../src/skills/inventory-crafting');
const { ProviderRegistry } = require('../src/ai/provider-registry');
const { parseAgentConfig } = require('../src/agents/config');

// Deterministic inventory harness using the project's actual 1.20.4 recipe
// data. Minecraft networking/click confirmation is not simulated here.
function harness(initial) {
  const inventory = { ...initial };
  const state = { ready: true, manualMovement: false, followTarget: null };
  const calls = [];
  function recipe(item) {
    const def = mcData.itemsByName[item];
    if (!def) return null;
    return Recipe.find(def.id, null).find(r => !r.requiresTable && r.delta.every(d => {
      if (d.count >= 0) return true;
      const name = mcData.items[d.id].name;
      return (inventory[name] || 0) + d.count >= 0;
    }));
  }
  const host = {
    observe() { return { ...state, inventory: { ...inventory } }; },
    canCraft(item) { return Boolean(recipe(item)); },
    async craftOne(item, signal) {
      assert.equal(signal.aborted, false);
      const r = recipe(item); if (!r) throw new Error('missing recipe');
      calls.push(item);
      for (const delta of r.delta) {
        const name = mcData.items[delta.id].name;
        inventory[name] = (inventory[name] || 0) + delta.count;
        if (!inventory[name]) delete inventory[name];
      }
    }
  };
  return { host, state, inventory, calls };
}
function config(mode = 'default', goal = { item: 'stick', count: 8 }) {
  return { mode, craftGoal: goal, provider: 'mock-provider', model: 'small', baseUrl: 'http://localhost', timeoutMs: 100, intervalMs: 1000 };
}

test('offline multi-step craft objective uses real recipe data and verifies inventory', async () => {
  const world = harness({ oak_log: 1 });
  const agent = createCraftAgent({ host: world.host, config: config() });
  await agent.tick(); await agent.tick(); await agent.tick(); await agent.tick();
  assert.deepEqual(world.calls, ['oak_planks', 'stick', 'stick']);
  assert.equal(world.inventory.stick, 8);
  assert.equal(agent.snapshot().status, 'complete');
  agent.shutdown();
});

test('crafting table objective plans planks first and blocks without resources', async () => {
  const world = harness({ birch_log: 1 });
  const agent = createCraftAgent({ host: world.host, config: config('default', { item: 'crafting_table', count: 1 }) });
  await agent.tick(); await agent.tick(); await agent.tick();
  assert.deepEqual(world.calls, ['birch_planks', 'crafting_table']);
  assert.equal(world.inventory.crafting_table, 1);
  const empty = harness({});
  const blocked = createCraftAgent({ host: empty.host, config: config() });
  await blocked.tick(); assert.match(blocked.snapshot().status, /blocked/);
  assert.deepEqual(empty.calls, []);
});

test('model and offline paths share verified craft skill; invalid output falls back', async () => {
  const world = harness({ oak_log: 1 });
  const registry = new ProviderRegistry().register('mock-provider', { async generate() { return { text: '{"skill":"craft_item","item":"diamond"}' }; } });
  const agent = createCraftAgent({ host: world.host, config: config('hybrid'), registry });
  await agent.tick();
  assert.deepEqual(world.calls, ['oak_planks']);
  assert.equal(agent.snapshot().lastResult.source, 'fallback');
  assert.equal(agent.snapshot().lastResult.status, 'success');
});

test('assisted craft waits for approval and rechecks manual movement and recipe availability', async () => {
  const world = harness({ oak_log: 1 });
  const registry = new ProviderRegistry().register('mock-provider', { async generate() { return { text: '{"skill":"craft_item","item":"oak_planks"}' }; } });
  const agent = createCraftAgent({ host: world.host, config: config('assisted'), registry });
  await agent.tick(); assert.deepEqual(world.calls, []);
  world.state.manualMovement = true; assert.equal(agent.approve(), false);
  world.state.manualMovement = false; await agent.tick();
  assert.equal(agent.approve(), true); await new Promise(setImmediate);
  assert.deepEqual(world.calls, ['oak_planks']);
});

test('skill registry rejects invalid input and does not assume a successful craft', async () => {
  const skills = createInventorySkills();
  const ctx = { observe: () => ({ inventory: { oak_log: 1 } }), isReady: () => true, canCraft: () => true, craftOne: async () => {} };
  assert.equal((await skills.execute('craft_item', { item: 'diamond' }, ctx)).status, 'invalid');
  assert.equal((await skills.execute('craft_item', { item: 'oak_planks' }, ctx)).status, 'verification_failed');
  assert.equal((await skills.execute('other', {}, ctx)).status, 'invalid');
});

test('timed out non-cancellable skill keeps its inventory lock until the underlying operation ends', async () => {
  let finish;
  const skills = new SkillRegistry().register({ id: 'slow_skill', description: 'test', risk: 'low', locks: ['inventory'], timeoutMs: 15,
    validate: () => true, precondition: () => true, verify: () => true, execute: () => new Promise(resolve => { finish = resolve; }) });
  const context = { observe: () => ({}) };
  assert.equal((await skills.execute('slow_skill', {}, context)).status, 'timeout');
  assert.equal(skills.isLocked('inventory'), true);
  assert.equal((await skills.execute('slow_skill', {}, context)).status, 'busy');
  finish(); await new Promise(setImmediate);
  assert.equal(skills.isLocked('inventory'), false);
});

test('craft goals are validated, and unsupported survival and block collection goals fail clearly', () => {
  assert.deepEqual(parseAgentConfig(['--goal', 'craft:stick:8'], {}).craftGoal, { item: 'stick', count: 8 });
  for (const goal of ['survival', 'craft:diamond:1', 'collect:oak_log:8', 'craft:stick:65']) {
    assert.throws(() => parseAgentConfig(['--goal', goal], {}), /Goal/);
  }
});

test('unchanged inventory after repeated failed crafting stops the retry loop', async () => {
  let attempts = 0;
  const host = { observe: () => ({ ready: true, manualMovement: false, followTarget: null, inventory: { oak_log: 1 } }),
    canCraft: () => true, craftOne: async () => { attempts++; } };
  const agent = createCraftAgent({ host, config: config() });
  for (let i = 0; i < 6; i++) await agent.tick();
  assert.equal(attempts, 3);
  assert.match(agent.snapshot().status, /blocked after repeated failures/);
});

test('manual movement and existing follow prevent crafting', async () => {
  const world = harness({ oak_log: 1 });
  const agent = createCraftAgent({ host: world.host, config: config() });
  world.state.followTarget = 'Other'; await agent.tick();
  world.state.followTarget = null; world.state.manualMovement = true; await agent.tick();
  assert.deepEqual(world.calls, []);
});

test('cancellation does not release inventory lock until ongoing craft settles', async () => {
  let finish;
  const world = harness({ oak_log: 1 });
  world.host.craftOne = () => new Promise(resolve => { finish = resolve; });
  const agent = createCraftAgent({ host: world.host, config: config() });
  const pending = agent.tick();
  await new Promise(setImmediate);
  agent.pause(); await pending;
  assert.equal(agent.inventoryBusy(), true);
  finish(); await new Promise(setImmediate);
  assert.equal(agent.inventoryBusy(), false);
  assert.equal(agent.snapshot().status, 'paused');
});

test('connect.js craft host invokes Mineflayer recipe and craft APIs for the planned objective', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const { WOODS, WOOD_INPUTS } = require('../src/skills/inventory-crafting');
  const source = fs.readFileSync(path.join(__dirname, '../src/scripts/connect.js'), 'utf8');
  const agentStart = source.indexOf('const agentHost = {');
  const start = agentStart + 'const agentHost = '.length;
  const end = source.indexOf('\n  };\nconst resourceHost', start);
  assert.ok(agentStart >= 0 && end > start);
  const world = harness({ oak_log: 1 });
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } }, players: {}, registry: mcData, currentWindow: null,
    inventory: { selectedItem: null, items: () => Object.entries(world.inventory).map(([name, count]) => ({ name, count })) },
    recipesFor(type) { return world.host.canCraft(mcData.items[type].name) ? [{ requiresTable: false, item: mcData.items[type].name }] : []; },
    async craft(recipe) { await world.host.craftOne(recipe.item, new AbortController().signal); }
  };
  const scope = { bot, ready: true, followMovements: {}, shuttingDown: false, authSession: { antibotPaused: false },
    isMovementReady: () => true, followUsername: null, movement: null, gtuiBridge: null, followFlightMode: false,
    followLastPathStatus: null, WOODS, WOOD_INPUTS, followPlayer() {}, stopMovement() {} };
  const host = vm.runInNewContext('(' + source.slice(start, end) + '\n})', scope);
  const agent = createCraftAgent({ host, config: config() });
  for (let i = 0; i < 4; i++) await agent.tick();
  assert.equal(agent.snapshot().status, 'complete');
  assert.equal(world.inventory.stick, 8);
  assert.deepEqual(world.calls, ['oak_planks', 'stick', 'stick']);
});


test('craft-agent model advice uses the central request manager', async () => {
  const world = harness({ oak_log: 1 });
  let captured;
  const registry = { generate: async () => { throw new Error('direct registry must not be used'); } };
  const requestManager = { status: () => ({ paused: false }), hasModel: () => true, generate: async (provider, request, options) => {
    captured = { provider, request, options };
    return { text: '{"skill":"craft_item","item":"oak_planks"}' };
  } };
  const agent = createCraftAgent({ host: world.host, config: config('hybrid'), registry, requestManager });
  await agent.tick();
  assert.equal(captured.provider, 'mock-provider');
  assert.equal(captured.options.category, 'agent_decision');
  assert.equal(captured.request.maxOutputTokens, 96);
  assert.deepEqual(world.calls, ['oak_planks']);
  agent.shutdown();
});


test('craft agent does not execute offline fallback when request manager becomes paused', async () => {
  const world = harness({ oak_log: 1 });
  let paused = false;
  const requestManager = {
    hasModel: () => true,
    status: () => ({ paused }),
    async generate() { paused = true; throw Object.assign(new Error('ledger degraded'), { code: 'AI_LEDGER_UNAVAILABLE' }); }
  };
  const registry = { generate: async () => { throw new Error('direct provider path must not run'); } };
  const agent = createCraftAgent({ host: world.host, config: config('hybrid'), registry, requestManager });
  await agent.tick();
  assert.equal(agent.snapshot().paused, true);
  assert.deepEqual(world.calls, []);
  agent.shutdown();
});
