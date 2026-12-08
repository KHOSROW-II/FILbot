'use strict';

const { Vec3 } = require('vec3');
const { distance } = require('./resource-host');
const TOOL_ITEMS = new Set(['wooden_pickaxe', 'wooden_axe', 'wooden_shovel', 'stone_pickaxe', 'stone_axe', 'stone_shovel']);
const HAZARDS = new Set(['lava', 'water', 'fire', 'soul_fire', 'cactus', 'magma_block', 'campfire', 'soul_campfire']);
function createCraftingHost({ getBot, isSafe, allowWorldChanges = () => false }) {
  function check(bot, signal, dimension) {
    if (!bot || bot !== getBot() || signal.aborted || !isSafe() || !bot.game || bot.game.gameMode !== 'survival' || bot.game.dimension !== dimension) throw Error('crafting station unavailable');
  }
  function vec(p) { return new Vec3(p.x, p.y, p.z); }
  function plain(p) { return { x: p.x, y: p.y, z: p.z }; }
  function validStation(bot, pos) {
    const block = bot.blockAt(vec(pos));
    return block && block.name === 'crafting_table' && bot.entity && distance(bot.entity.position, pos) <= 3.5 && bot.canSeeBlock(block) ? block : null;
  }
  function findStation() {
    const bot = getBot();
    if (!bot || !isSafe() || !bot.game || !bot.registry?.blocksByName?.crafting_table || !bot.entity || typeof bot.findBlocks !== 'function') return null;
    const found = bot.findBlocks({ matching: bot.registry.blocksByName.crafting_table.id, maxDistance: 16, count: 8 });
    for (const p of found) if (bot.blockAt(p)?.name === 'crafting_table') return { position: plain(p), dimension: bot.game.dimension };
    return null;
  }
  function fullBlock(block) { return Boolean(block && block.boundingBox === 'block' && Array.isArray(block.shapes) && block.shapes.some(shape => shape.length === 6 && shape.every((n, i) => n === [0, 0, 0, 1, 1, 1][i]))); }
  function placementValid(bot, p) {
    if (!bot.entity || distance(bot.entity.position, p) > 3.5 || distance(bot.entity.position, p) < 1.25) return false;
    const dest = bot.blockAt(p), above = bot.blockAt(p.offset(0, 1, 0)), support = bot.blockAt(p.offset(0, -1, 0));
    if (!dest || dest.name !== 'air' || !above || above.name !== 'air' || !fullBlock(support) || !bot.canSeeBlock(support)) return false;
    // Require a full, solid working area and reject unknown chunks and hazards.
    for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) {
      const floor = bot.blockAt(p.offset(x, -1, z));
      if (!fullBlock(floor) || HAZARDS.has(floor.name)) return false;
      for (let y = 0; y <= 1; y++) { const b = bot.blockAt(p.offset(x, y, z)); if (!b || HAZARDS.has(b.name)) return false; }
    }
    for (const entity of Object.values(bot.entities || {})) {
      if (entity && entity.position && distance(entity.position, p.offset(0.5, 0, 0.5)) < 1.2) return false;
    }
    return true;
  }
  function inspectStation(target) {
    const bot = getBot();
    if (!bot || !bot.game || !target || bot.game.dimension !== target.dimension) return 'unknown';
    const block = bot.blockAt(vec(target.position));
    return !block ? 'unknown' : block.name === 'crafting_table' ? 'present' : 'absent';
  }
  function canAccessStation(target) {
    const bot = getBot(); return Boolean(bot && target && bot.game && bot.game.dimension === target.dimension && validStation(bot, target.position));
  }
  function findPlacement() {
    const bot = getBot();
    if (!allowWorldChanges() || !bot || !bot.game || bot.game.gameMode !== 'survival' || !bot.entity || !isSafe() || !bot.inventory.items().some(item => item.name === 'crafting_table')) return null;
    const origin = bot.entity.position.floored();
    for (const [x, z] of [[2,0],[-2,0],[0,2],[0,-2],[1,1],[-1,1],[1,-1],[-1,-1]]) {
      const p = origin.offset(x, 0, z);
      if (placementValid(bot, p)) return { position: plain(p), dimension: bot.game.dimension };
    }
    return null;
  }
  async function placeTable(target, signal) {
    const bot = getBot();
    if (!allowWorldChanges()) throw Error('world changes not authorized');
    check(bot, signal, target.dimension);
    const p = vec(target.position);
    if (!placementValid(bot, p)) throw Error('invalid table placement');
    const item = bot.inventory.items().find(value => value.name === 'crafting_table');
    if (!item) throw Error('missing table item');
    await bot.equip(item, 'hand');
    check(bot, signal, target.dimension);
    if (!allowWorldChanges() || !bot.heldItem || bot.heldItem.name !== 'crafting_table' || !placementValid(bot, p)) throw Error('placement state changed');
    const support = bot.blockAt(p.offset(0, -1, 0));
    // placeBlock itself waits for a server block update; it cannot be safely
    // cancelled after sending. The shared registry holds locks until it settles.
    await bot.placeBlock(support, new Vec3(0, 1, 0));
    check(bot, signal, target.dimension);
    const placed = bot.blockAt(p);
    if (!placed || placed.name !== 'crafting_table') throw Error('table placement not verified');
  }
  function canCraftTool(item, target) {
    const bot = getBot();
    if (!TOOL_ITEMS.has(item) || !target || !bot || !isSafe() || bot.game.dimension !== target.dimension || !validStation(bot, target.position)) return false;
    const def = bot.registry.itemsByName[item];
    if (!def) return false;
    try { return bot.recipesFor(def.id, null, 1, bot.blockAt(vec(target.position))).some(r => r.requiresTable); } catch (_) { return false; }
  }
  async function craftTool(input, signal) {
    const bot = getBot();
    check(bot, signal, input.station.dimension);
    if (!canCraftTool(input.item, input.station)) throw Error('recipe or station unavailable');
    const table = bot.blockAt(vec(input.station.position));
    const recipe = bot.recipesFor(bot.registry.itemsByName[input.item].id, null, 1, table).find(r => r.requiresTable);
    if (!recipe) throw Error('recipe unavailable');
    // Mineflayer's craft opens, checks and closes its own 3x3 window. Never
    // open a second window or mutate its local crafting slots ourselves.
    await bot.craft(recipe, 1, table);
    check(bot, signal, input.station.dimension);
  }
  function bestTool(bot, item) {
    const definition = bot.registry.itemsByName[item];
    if (!definition || !Number.isFinite(definition.maxDurability)) return null;
    return bot.inventory.items().filter(value => value.name === item && Number.isFinite(value.durabilityUsed) && value.durabilityUsed >= 0 && value.durabilityUsed < definition.maxDurability)
      .sort((a, b) => a.durabilityUsed - b.durabilityUsed)[0] || null;
  }
  function canEquip(item) {
    const bot = getBot(); if (!bot || !isSafe() || !TOOL_ITEMS.has(item)) return false;
    const current = bot.heldItem;
    if (current && /^(?:stone|iron|golden|diamond|netherite)_(?:pickaxe|axe|shovel)$/.test(current.name) && item.startsWith('wooden_')) return false;
    return Boolean(bestTool(bot, item));
  }
  function isEquippedToolValid(item) {
    const bot = getBot(), held = bot && bot.heldItem, def = bot && bot.registry.itemsByName[item];
    return Boolean(TOOL_ITEMS.has(item) && held && held.name === item && def && Number.isFinite(def.maxDurability) && Number.isFinite(held.durabilityUsed) && held.durabilityUsed >= 0 && held.durabilityUsed < def.maxDurability);
  }
  async function equipItem(item, signal) {
    const bot = getBot(); const dimension = bot && bot.game && bot.game.dimension;
    check(bot, signal, dimension);
    if (!canEquip(item)) throw Error('tool missing or unsuitable');
    await bot.equip(bestTool(bot, item), 'hand');
    check(bot, signal, dimension);
    if (!isEquippedToolValid(item) || !canEquip(item)) throw Error('tool equip not verified');
  }
  return { findStation, inspectStation, canAccessStation, findPlacement, placeTable, canCraftTool, craftTool, canEquip, isEquippedToolValid, equipItem };
}
module.exports = { createCraftingHost, TOOL_ITEMS };
