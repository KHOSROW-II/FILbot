'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const md = require('minecraft-data')('1.20.4');
const Block = require('prismarine-block')('1.20.4');
const Recipe = require('prismarine-recipe')(md).Recipe;
const { createResourceHost } = require('../src/world/resource-host');
const { createCraftingHost } = require('../src/world/crafting-host');
const { createAutoAgent } = require('../src/agents/auto-agent');
const { parseAgentConfig } = require('../src/agents/config');

// Simulated world adapter, not a live Minecraft network server. The production
// hosts and skill executor are used, with real 1.20.4 blocks and recipe data.
function world() {
  const bot = new EventEmitter(), blocks = new Map(), inventory = {}, actions = [];
  const key = p => `${p.x},${p.y},${p.z}`;
  for (let x = 5; x <= 8; x++) { blocks.set(key(new Vec3(x, 64, 0)), 'oak_log'); blocks.set(key(new Vec3(x, 66, 0)), 'oak_leaves'); }
  bot.registry = md; bot._client = { state: 'play' }; bot.game = { dimension: 'overworld', gameMode: 'survival' };
  bot.entity = { position: new Vec3(0, 64, 0) }; bot.entities = {}; bot.world = {}; bot.currentWindow = null; bot.heldItem = null;
  let pendingDrop = false, safe = true, allowed = true, opened = 0;
  bot.inventory = { selectedItem: null, items: () => Object.entries(inventory).map(([name, count]) => ({ name, count, slot: 9, durabilityUsed: 0 })), firstEmptyInventorySlot: () => 9 };
  bot.blockAt = p => { const name = blocks.get(key(p)) || (p.y <= 63 ? 'stone' : 'air'); const b = Block.fromStateId(md.blocksByName[name].minStateId, 0); b.position = p.clone(); return b; };
  bot.findBlocks = ({ matching }) => [...blocks.entries()].filter(([, name]) => (Array.isArray(matching) ? matching : [matching]).includes(md.blocksByName[name].id))
    .map(([k]) => new Vec3(...k.split(',').map(Number))).sort((a,b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
  bot.canSeeBlock = () => true; bot.canDigBlock = b => b.position.distanceTo(bot.entity.position) < 4;
  bot.lookAt = async () => {}; bot.stopDigging = () => {};
  bot.unequip = async () => { bot.heldItem = null; };
  bot.equip = async item => { bot.heldItem = item; actions.push('equip:' + item.name); };
  bot.dig = async block => { actions.push('dig:' + block.name); blocks.delete(key(block.position)); pendingDrop = true; };
  bot.placeBlock = async (support, face) => { const p = support.position.plus(face); actions.push('place:crafting_table'); blocks.set(key(p), 'crafting_table'); inventory.crafting_table--; if (!inventory.crafting_table) delete inventory.crafting_table; bot.heldItem = null; };
  bot.pathfinder = { goal: null, setGoal(goal) { this.goal = goal; bot.emit('goal_updated', goal); if (goal) setImmediate(() => {
    if (this.goal !== goal) return;
    if (goal.pos) bot.entity.position = new Vec3(goal.pos.x - 2, 64, goal.pos.z);
    else bot.entity.position = new Vec3(goal.x, goal.y, goal.z);
    if (pendingDrop) { inventory.oak_log = (inventory.oak_log || 0) + 1; pendingDrop = false; actions.push('pickup:oak_log'); }
    bot.emit('goal_reached', goal);
  }); } };
  function recipes(item, station) { const def = md.itemsByName[item]; if (!def) return []; return Recipe.find(def.id, null).filter(r => (!r.requiresTable || station) && r.delta.every(d => d.count >= 0 || (inventory[md.items[d.id].name] || 0) + d.count >= 0)); }
  bot.recipesFor = (id, _meta, _count, station) => recipes(md.items[id].name, station);
  bot.craft = async (recipe, _count, station) => {
    assert.equal(Boolean(station), Boolean(recipe.requiresTable));
    if (station) { assert.equal(station.name, 'crafting_table'); bot.currentWindow = { type: 'minecraft:crafting' }; opened++; actions.push('open:crafting'); }
    const item = md.items[recipe.result.id].name; actions.push('craft:' + item);
    for (const d of recipe.delta) { const name = md.items[d.id].name; inventory[name] = (inventory[name] || 0) + d.count; if (!inventory[name]) delete inventory[name]; }
    if (station) { bot.currentWindow = null; actions.push('close:crafting'); }
  };
  const canAct = () => safe && !bot.currentWindow;
  const resource = createResourceHost({ getBot: () => bot, isSafe: canAct, allowWorldChanges: () => allowed });
  const station = createCraftingHost({ getBot: () => bot, isSafe: canAct, allowWorldChanges: () => allowed });
  const host = { ...station, findLogs: resource.findLogs, gatherLog: resource.gatherLog, approachStation: resource.approachStation,
    observe: () => ({ inventory: { ...inventory }, world: resource.observation(), ready: safe, manualMovement: false, followTarget: null, health: 20, food: 20 }),
    canCraft: item => recipes(item, null).some(r => !r.requiresTable),
    async craftOne(item, signal) { if (signal.aborted) throw Error('aborted'); const r = recipes(item, null).find(r => !r.requiresTable); if (!r) throw Error('no recipe'); await bot.craft(r, 1, null); },
    progressionFeasible: s => !(s.inventory.wooden_pickaxe > 0) && (resource.findLogs().length > 0 || Object.keys(s.inventory).length > 0)
  };
  return { bot, host, actions, inventory, blocks, key, setAllowed: v => { allowed = v; }, setSafe: v => { safe = v; }, opened: () => opened };
}
const config = { mode: 'default', goal: 'auto', timeoutMs: 100, intervalMs: 1000, provider: 'mock', model: '', baseUrl: '' };

test('offline deterministic simulation: empty inventory to equipped wooden pickaxe and next goal', async () => {
  const w = world(), a = createAutoAgent({ host: w.host, config });
  for (let i = 0; i < 25 && !a.memory().some(e => e.type === 'goal_completed' && e.id === 'obtain_wooden_pickaxe'); i++) await a.tick();
  assert.equal(w.inventory.wooden_pickaxe, 1, JSON.stringify({ state: a.snapshot(), actions: w.actions }));
  assert.equal(w.bot.heldItem.name, 'wooden_pickaxe'); assert.equal(w.opened(), 1);
  assert.equal(w.actions.filter(x => x === 'dig:oak_log').length, 3, JSON.stringify(w.actions));
  assert.ok(w.actions.indexOf('place:crafting_table') < w.actions.indexOf('craft:wooden_pickaxe'));
  assert.ok(w.actions.includes('open:crafting')); assert.ok(w.actions.includes('close:crafting'));
  assert.ok(a.memory().some(e => e.type === 'goal_completed' && e.id === 'obtain_wooden_pickaxe'));
  await a.tick(); assert.ok(a.memory().some(e => e.type === 'goal_selected' && e.id !== 'obtain_wooden_pickaxe'));
});
test('world modification requires explicit flag and is not authorized by environment alone', () => {
  assert.equal(parseAgentConfig([], { FILBOT_ALLOW_WORLD_CHANGES: 'true' }).allowWorldChanges, false);
  assert.equal(parseAgentConfig(['--allow-world-changes'], {}).allowWorldChanges, true);
  assert.equal(parseAgentConfig(['--goal', 'obtain_wooden_pickaxe'], {}).goal, 'obtain_wooden_pickaxe');
});
test('station placement refuses absent authorization and occupied positions', async () => {
  const w = world(); w.inventory.crafting_table = 1; const target = w.host.findPlacement(); assert.ok(target);
  w.setAllowed(false); await assert.rejects(w.host.placeTable(target, new AbortController().signal), /not authorized/);
  w.setAllowed(true); w.blocks.set(w.key(new Vec3(target.position.x, target.position.y, target.position.z)), 'stone');
  await assert.rejects(w.host.placeTable(target, new AbortController().signal), /invalid/); assert.equal(w.actions.includes('place:crafting_table'), false);
});
test('recipe and equip checks require actual station and tool', async () => {
  const w = world(); assert.equal(w.host.canEquip('wooden_pickaxe'), false);
  assert.equal(w.host.canCraftTool('wooden_pickaxe', { position: { x: 2, y: 64, z: 0 }, dimension: 'overworld' }), false);
  await assert.rejects(w.host.equipItem('wooden_pickaxe', new AbortController().signal), /missing/);
});
test('without world-change authorization the progression never breaks or places blocks', async () => {
  const w = world(); w.setAllowed(false);
  const a = createAutoAgent({ host: w.host, config: { ...config, goal: 'obtain_wooden_pickaxe' } });
  await a.tick(); assert.match(a.snapshot().status, /no feasible/); assert.deepEqual(w.actions, []);
});
test('a placement result without an actual table update is rejected', async () => {
  const w = world(); w.inventory.crafting_table = 1; const target = w.host.findPlacement();
  w.bot.placeBlock = async () => {};
  await assert.rejects(w.host.placeTable(target, new AbortController().signal), /not verified/);
});
test('failed mining without inventory gain stops progression rather than marking success', async () => {
  const w = world(); w.host.gatherLog = async () => {};
  const a = createAutoAgent({ host: w.host, config });
  await a.tick(); assert.match(a.snapshot().status, /failed or denied/); assert.equal(a.snapshot().paused, true);
  for (let i = 0; i < 3; i++) await a.tick();
  assert.equal(a.memory().some(e => e.type === 'goal_completed'), false);
  assert.deepEqual(w.actions, []);
});
test('assisted progression rechecks approval before every action and expires on changed state', async () => {
  const w = world(); const a = createAutoAgent({ host: w.host, config: { ...config, mode: 'assisted', model: 'x', baseUrl: 'http://localhost' }, registry: { generate: async () => ({ text: '{"version":1,"goal_id":"obtain_wooden_pickaxe"}' }) } });
  await a.tick(); assert.equal(a.approve(), true); await a.tick(); assert.equal(a.snapshot().pendingApproval, true);
  w.bot.game.dimension = 'the_end'; assert.equal(a.approve(), false); assert.deepEqual(w.actions, []);
  w.bot.game.dimension = 'overworld'; await a.tick(); assert.equal(a.approve(), true); await new Promise(resolve => setTimeout(resolve, 30));
  await a.tick(); assert.equal(a.snapshot().pendingApproval, true); assert.deepEqual(w.actions.filter(x => x.startsWith('craft:')), []);
});
test('equipment rejects broken tools and preserves higher-tier held tools', () => {
  const w = world(); w.inventory.wooden_pickaxe = 1;
  const original = w.bot.inventory.items;
  w.bot.inventory.items = () => original().map(item => ({ ...item, durabilityUsed: 59 }));
  assert.equal(w.host.canEquip('wooden_pickaxe'), false);
  w.bot.inventory.items = original; w.bot.heldItem = { name: 'diamond_pickaxe', durabilityUsed: 0 };
  assert.equal(w.host.canEquip('wooden_pickaxe'), false);
});
test('tool recipe requires matching materials and an actual crafting-table block', () => {
  const w = world(); w.inventory.oak_planks = 3; w.inventory.stick = 2;
  const target = { position: { x: 2, y: 64, z: 0 }, dimension: 'overworld' };
  assert.equal(w.host.canCraftTool('wooden_pickaxe', target), false);
  w.blocks.set(w.key(new Vec3(2,64,0)), 'crafting_table');
  assert.equal(w.host.canCraftTool('wooden_pickaxe', target), true);
  w.inventory.stick = 1; assert.equal(w.host.canCraftTool('wooden_pickaxe', target), false);
});
test('timed-out placement keeps its child and inventory lock until the underlying action settles', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const w = world(); w.inventory.crafting_table = 1; let finish;
  w.host.placeTable = () => new Promise(resolve => { finish = resolve; });
  const a = createAutoAgent({ host: w.host, config });
  const pending = a.tick();
  while (!finish) await new Promise(setImmediate);
  t.mock.timers.tick(15000); await pending;
  assert.equal(a.inventoryBusy(), true);
  assert.match(a.snapshot().status, /waiting for operation to settle/);
  await a.tick(); assert.equal(a.inventoryBusy(), true);
  finish(); await new Promise(setImmediate); assert.equal(a.inventoryBusy(), false);
});
test('quantity-based gathering recalculates the missing logs and stops at the target', async () => {
  const { createGatherAgent } = require('../src/agents/gather-agent');
  const w = world(); w.inventory.oak_log = 1;
  const a = createGatherAgent({ host: w.host, config: { ...config, gatherGoal: { item: 'logs', amount: 3 } } });
  for (let i = 0; i < 4; i++) await a.tick();
  assert.equal(w.inventory.oak_log, 3); assert.equal(w.actions.filter(x => x === 'dig:oak_log').length, 2);
  assert.equal(a.snapshot().status, 'complete'); assert.equal(a.snapshot().availableLogs, 3);
});
test('table placement rejects missing support and nearby lava', async () => {
  const w = world(); w.inventory.crafting_table = 1; const target = w.host.findPlacement();
  w.blocks.set(w.key(new Vec3(target.position.x, target.position.y - 1, target.position.z)), 'air');
  await assert.rejects(w.host.placeTable(target, new AbortController().signal), /invalid/);
  w.blocks.delete(w.key(new Vec3(target.position.x, target.position.y - 1, target.position.z)));
  w.blocks.set(w.key(new Vec3(target.position.x + 1, target.position.y, target.position.z)), 'lava');
  await assert.rejects(w.host.placeTable(target, new AbortController().signal), /invalid/);
});
test('all six supported tool recipes use a real versioned 3x3 table recipe', async () => {
  for (const kind of ['wooden_pickaxe', 'wooden_axe', 'wooden_shovel', 'stone_pickaxe', 'stone_axe', 'stone_shovel']) {
    const w = world(), station = { position: { x: 2, y: 64, z: 0 }, dimension: 'overworld' };
    w.blocks.set(w.key(new Vec3(2, 64, 0)), 'crafting_table');
    w.inventory.stick = 2; w.inventory[kind.startsWith('stone') ? 'cobblestone' : 'oak_planks'] = 3;
    assert.equal(w.host.canCraftTool(kind, station), true, kind);
    await w.host.craftTool({ item: kind, station }, new AbortController().signal);
    assert.equal(w.inventory[kind], 1, kind); assert.equal(w.opened(), 1, kind);
  }
});
test('a broken held tool cannot satisfy the objective even when another usable tool exists', async () => {
  const w = world(); w.inventory.wooden_pickaxe = 1; w.bot.heldItem = { name: 'wooden_pickaxe', durabilityUsed: 59 };
  assert.equal(w.host.isEquippedToolValid('wooden_pickaxe'), false);
  assert.equal(w.host.canEquip('wooden_pickaxe'), true);
  await w.host.equipItem('wooden_pickaxe', new AbortController().signal);
  assert.equal(w.host.isEquippedToolValid('wooden_pickaxe'), true);
});
test('every supported wood input maps to a genuine 1.20.4 plank recipe', () => {
  const { WOOD_INPUTS, planInventoryCraft } = require('../src/skills/inventory-crafting');
  for (const [material, planks] of Object.entries(WOOD_INPUTS)) {
    const id = md.itemsByName[material].id;
    assert.ok(Recipe.find(md.itemsByName[planks].id, null).some(r => !r.requiresTable && r.delta.some(d => d.id === id && d.count < 0)), material);
    assert.equal(planInventoryCraft({ item: 'stick', count: 4 }, { [material]: 1 }).action.input.item, planks);
  }
});
test('progression retains active objective across interruption and replans from current inventory', async () => {
  const w = world(), a = createAutoAgent({ host: w.host, config });
  await a.tick(); assert.equal(w.inventory.oak_log, 1);
  a.suspend(); w.setSafe(false); await a.tick(); assert.match(a.snapshot().status, /suspended/);
  w.setSafe(true);
  for (let i = 0; i < 25 && !a.memory().some(e => e.type === 'goal_completed' && e.id === 'obtain_wooden_pickaxe'); i++) await a.tick();
  assert.equal(w.inventory.wooden_pickaxe, 1); assert.equal(w.actions.filter(x => x === 'place:crafting_table').length, 1);
});
test('assisted placement needs its own approval and rejects a newly occupied target', async () => {
  const w = world(); w.inventory.crafting_table = 1;
  const a = createAutoAgent({ host: w.host, config: { ...config, mode: 'assisted', model: 'x', baseUrl: 'http://localhost' }, registry: { generate: async () => ({ text: '{"version":1,"goal_id":"obtain_wooden_pickaxe"}' }) } });
  await a.tick(); assert.equal(a.approve(), true); await a.tick();
  assert.equal(a.snapshot().plan.step, 'place table'); assert.equal(w.actions.length, 0);
  const p = w.host.findPlacement().position, position = new Vec3(p.x,p.y,p.z);
  w.blocks.set(w.key(position), 'stone'); assert.equal(a.approve(), false); assert.equal(w.actions.length, 0);
  w.blocks.delete(w.key(position)); await a.tick(); assert.equal(a.approve(), true);
  await new Promise(setImmediate); await a.tick();
  assert.equal(w.actions.filter(x => x === 'place:crafting_table').length, 1);
});
test('hybrid invalid model output falls back to the deterministic progression', async () => {
  const w = world(); const a = createAutoAgent({ host: w.host, config: { ...config, mode: 'hybrid', model: 'x', baseUrl: 'http://localhost' }, registry: { generate: async () => ({ text: '{"version":1,"goal_id":"run_any_command"}' }) } });
  await a.tick(); assert.equal(a.snapshot().source, 'fallback'); assert.ok(w.actions.includes('dig:oak_log'));
});
