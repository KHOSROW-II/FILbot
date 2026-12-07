'use strict';

const { SkillRegistry } = require('./registry');
const WOODS = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry'];
const ALLOWED_ITEMS = new Set(['stick', 'crafting_table', ...WOODS.map(wood => wood + '_planks')]);
function count(inventory, name) { return Number.isSafeInteger(inventory && inventory[name]) && inventory[name] > 0 ? inventory[name] : 0; }
function createInventorySkills() {
  return new SkillRegistry().register({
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

function planInventoryCraft(goal, inventory) {
  if (!goal || !['stick', 'crafting_table'].includes(goal.item) || !Number.isInteger(goal.count) || goal.count < 1 || goal.count > 64) return { status: 'invalid' };
  if (count(inventory, goal.item) >= goal.count) return { status: 'complete' };
  const neededPlanks = goal.item === 'stick' ? 2 : 4;
  if (WOODS.some(wood => count(inventory, wood + '_planks') >= neededPlanks)) {
    return { status: 'ready', action: { skill: 'craft_item', input: { item: goal.item } }, reason: 'ingredients available' };
  }
  const wood = WOODS.find(name => count(inventory, name + '_log') > 0);
  if (wood) return { status: 'ready', action: { skill: 'craft_item', input: { item: wood + '_planks' } }, reason: 'planks required' };
  return { status: 'blocked', reason: 'need matching planks or supported logs in inventory' };
}
module.exports = { createInventorySkills, planInventoryCraft, WOODS };
