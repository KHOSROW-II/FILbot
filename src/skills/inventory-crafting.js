'use strict';

const { SkillRegistry } = require('./registry');
const TREE_WOODS = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry'];
const WOODS = [...TREE_WOODS, 'bamboo', 'crimson', 'warped'];
const WOOD_INPUTS = Object.fromEntries([
  ...TREE_WOODS.flatMap(wood => [wood + '_log', wood + '_wood', 'stripped_' + wood + '_log', 'stripped_' + wood + '_wood'].map(item => [item, wood + '_planks'])),
  ...['bamboo_block', 'stripped_bamboo_block'].map(item => [item, 'bamboo_planks']),
  ...['crimson', 'warped'].flatMap(wood => [wood + '_stem', wood + '_hyphae', 'stripped_' + wood + '_stem', 'stripped_' + wood + '_hyphae'].map(item => [item, wood + '_planks']))
]);
const ALLOWED_ITEMS = new Set(['stick', 'crafting_table', ...WOODS.map(wood => wood + '_planks')]);
function count(inventory, name) { return Number.isSafeInteger(inventory && inventory[name]) && inventory[name] > 0 ? inventory[name] : 0; }
function registerInventorySkills(registry) {
  return registry.register({
    id: 'craft_item', description: 'Craft one supported 2x2 inventory recipe', risk: 'inventory_change',
    inputSchema: { item: 'supported item name' }, capabilities: ['inventory', 'craft'], locks: ['inventory'], timeoutMs: 15000,
    validate: input => Boolean(input && typeof input === 'object' && Object.keys(input).length === 1 && ALLOWED_ITEMS.has(input.item)),
    precondition: (context, input) => Boolean(context && context.isReady() && context.canCraft(input.item)),
    async execute(context, input, { signal, onProgress }) {
      if (signal.aborted) throw new Error('cancelled');
      onProgress({ stage: 'crafting', item: input.item });
      await context.craftOne(input.item, signal);
    },
    verify: (before, after, input) => count(after.inventory, input.item) > count(before.inventory, input.item)
  });
}

function createInventorySkills() { return registerInventorySkills(new SkillRegistry()); }

function planInventoryCraft(goal, inventory) {
  if (!goal || !['stick', 'crafting_table'].includes(goal.item) || !Number.isInteger(goal.count) || goal.count < 1 || goal.count > 64) return { status: 'invalid' };
  if (count(inventory, goal.item) >= goal.count) return { status: 'complete' };
  const neededPlanks = goal.item === 'stick' ? 2 : 4;
  if (WOODS.some(wood => count(inventory, wood + '_planks') >= neededPlanks)) {
    return { status: 'ready', action: { skill: 'craft_item', input: { item: goal.item } }, reason: 'ingredients available' };
  }
  const wood = Object.entries(WOOD_INPUTS).find(([name]) => count(inventory, name) > 0);
  if (wood) return { status: 'ready', action: { skill: 'craft_item', input: { item: wood[1] } }, reason: 'planks required' };
  return { status: 'blocked', reason: 'need matching planks or supported logs in inventory' };
}
module.exports = { createInventorySkills, registerInventorySkills, planInventoryCraft, WOODS, TREE_WOODS, WOOD_INPUTS };
