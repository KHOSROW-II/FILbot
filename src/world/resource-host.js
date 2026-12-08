'use strict';

// Narrow world-interaction adapter: only vanilla log blocks are gathered.
// It never sets positions, fabricates physics, or allows Pathfinder to dig.
const { Vec3 } = require('vec3');
const { goals: { GoalLookAtBlock, GoalNear } } = require('mineflayer-pathfinder');
const { TREE_WOODS } = require('../skills/inventory-crafting');
const LOGS = new Set(TREE_WOODS.map(name => name + '_log'));
const LEAVES = new Set(TREE_WOODS.map(name => name + '_leaves'));
const HAZARDS = new Set(['lava', 'fire', 'soul_fire', 'cactus', 'magma_block', 'campfire', 'soul_campfire']);
function pos(p) { return p && [p.x, p.y, p.z].every(Number.isFinite) ? { x: p.x, y: p.y, z: p.z } : null; }
function distance(a, b) { return a && b ? Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) : Infinity; }
function itemCount(bot, item) { return bot.inventory.items().filter(x => x.name === item).reduce((n, x) => n + x.count, 0); }
function hasSpace(bot, item) {
  const def = bot.registry.itemsByName[item];
  return Boolean(def && (bot.inventory.firstEmptyInventorySlot() !== null || bot.inventory.items().some(x => x.name === item && x.count < (def.stackSize || 64))));
}
function createResourceHost({ getBot, isSafe, allowWorldChanges = () => false }) {
  function checked(bot, signal, dimension, needsWorldChange = true) {
    if (needsWorldChange && !allowWorldChanges()) throw Error('world changes not authorized');
    if (!bot || bot !== getBot() || signal.aborted || !isSafe() || !bot.game || bot.game.dimension !== dimension || bot.game.gameMode !== 'survival') throw Error('world operation unavailable');
  }
  function observation() {
    const bot = getBot();
    if (!bot || !bot.entity || !bot.entity.position || !bot.game) return null;
    const position = pos(bot.entity.position);
    if (!position) return null;
    const entities = Object.values(bot.entities || {}).filter(e => e && e.position && e !== bot.entity && distance(position, e.position) <= 16)
      .sort((a, b) => distance(position, a.position) - distance(position, b.position)).slice(0, 24)
      .map(e => ({
        type: String(e.name || (typeof e.displayName === 'string' ? e.displayName.toLowerCase().replace(/[^a-z0-9_]+/gu, '_').slice(0, 64) : '') || e.type || 'unknown').slice(0, 64),
        distance: Math.round(distance(position, e.position) * 10) / 10,
        potentialThreat: e.type === 'mob'
      }));
    let hazardNearby = false;
    const blockCounts = new Map();
    for (let x = -2; x <= 2; x++) for (let y = -1; y <= 2; y++) for (let z = -2; z <= 2; z++) {
      const block = bot.blockAt(new Vec3(Math.floor(position.x) + x, Math.floor(position.y) + y, Math.floor(position.z) + z));
      if (!block || typeof block.name !== 'string' || block.name === 'air' || block.name === 'cave_air' || block.name === 'void_air') continue;
      blockCounts.set(block.name, (blockCounts.get(block.name) || 0) + 1);
      if (HAZARDS.has(block.name)) hazardNearby = true;
    }
    const observedBlocks = [...blockCounts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 24).map(([name, count]) => ({ name, count }));
    return { position, dimension: bot.game.dimension || null, gameMode: bot.game.gameMode ?? null, entities, blockCounts: observedBlocks, hazardNearby,
      equipment: bot.heldItem ? { name: bot.heldItem.name, durabilityUsed: Number.isFinite(bot.heldItem.durabilityUsed) ? bot.heldItem.durabilityUsed : null } : null };
  }
  function findLogs() {
    const bot = getBot();
    if (!allowWorldChanges() || !bot || !bot.game || bot.game.gameMode !== 'survival' || !bot.entity || !bot.entity.position || !bot.inventory || !bot.registry || typeof bot.findBlocks !== 'function' || !isSafe()) return [];
    const ids = [...LOGS].map(name => bot.registry.blocksByName[name]?.id).filter(Number.isInteger);
    if (!ids.length) return [];
    return bot.findBlocks({ matching: ids, maxDistance: 16, count: 24 }).flatMap(p => {
      const block = bot.blockAt(p);
      if (!block || !LOGS.has(block.name) || p.y < Math.floor(bot.entity.position.y) || !hasSpace(bot, block.name) || typeof block.canHarvest !== 'function' || !block.canHarvest(null)) return [];
      // Only tree-like logs near natural leaves, not arbitrary exposed logs.
      let leaves = false;
      for (let x = -2; x <= 2 && !leaves; x++) for (let y = 0; y <= 4 && !leaves; y++) for (let z = -2; z <= 2; z++) {
        const nearby = bot.blockAt(p.offset(x, y, z));
        if (nearby && LEAVES.has(nearby.name)) { leaves = true; break; }
      }
      if (!leaves) return [];
      return [{ name: block.name, position: pos(p), distance: distance(bot.entity.position, p), dimension: bot.game.dimension }];
    }).slice(0, 8);
  }
  function navigation(bot, goal, signal, dimension, validTarget, needsWorldChange = true) {
    return new Promise((resolve, reject) => {
      let finished = false;
      const finish = error => {
        if (finished) return; finished = true;
        clearInterval(monitor); clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
        bot.removeListener('goal_reached', reached); bot.removeListener('path_update', pathUpdate); bot.removeListener('goal_updated', updated);
        if (bot.pathfinder.goal === goal && bot._client && bot._client.state === 'play') bot.pathfinder.setGoal(null);
        if (error) reject(error); else resolve();
      };
      const abort = () => finish(Error('navigation cancelled'));
      const reached = g => { if (g === goal) finish(); };
      // Pathfinder assigns its path after emitting path_update. Clear the
      // goal on the next turn so a synchronous listener cannot leave a stale path.
      const pathUpdate = result => { if (result && (result.status === 'noPath' || result.status === 'timeout')) setImmediate(() => finish(Error('navigation unavailable'))); };
      const updated = next => { if (next !== goal) finish(Error('navigation ownership lost')); };
      const monitor = setInterval(() => { try { checked(bot, signal, dimension, needsWorldChange); if (!validTarget()) throw Error('target changed'); } catch (err) { finish(err); } }, 250);
      const timeout = setTimeout(() => finish(Error('navigation timeout')), 20000);
      signal.addEventListener('abort', abort, { once: true });
      bot.on('goal_reached', reached); bot.on('path_update', pathUpdate); bot.on('goal_updated', updated);
      try { checked(bot, signal, dimension, needsWorldChange); bot.pathfinder.setGoal(goal); } catch (error) { finish(error); }
    });
  }
  async function gatherLog(target, signal, progress = () => {}) {
    const bot = getBot();
    checked(bot, signal, target.dimension);
    const p = new Vec3(target.position.x, target.position.y, target.position.z);
    const current = () => { const block = bot.blockAt(p); return block && block.name === target.name ? block : null; };
    if (!LOGS.has(target.name) || !current() || !hasSpace(bot, target.name)) throw Error('target unavailable');
    const before = itemCount(bot, target.name);
    progress({ stage: 'approaching', item: target.name });
    if (!bot.canDigBlock(current()) || !bot.canSeeBlock(current())) {
      await navigation(bot, new GoalLookAtBlock(p, bot.world, { reach: 3.5 }), signal, target.dimension, () => Boolean(current()));
    }
    checked(bot, signal, target.dimension);
    let block = current();
    if (!block || !bot.canDigBlock(block) || !bot.canSeeBlock(block) || !block.canHarvest(null) || !hasSpace(bot, target.name)) throw Error('block not reachable');
    // Digging by hand avoids accidentally using a fragile or inappropriate tool.
    if (bot.heldItem) {
      // Mineflayer unequip('hand') can toss the held stack if all slots are
      // full. Never invoke it without an empty inventory slot.
      if (bot.inventory.firstEmptyInventorySlot() == null) throw Error('no safe empty slot for hand');
      await bot.unequip('hand');
      checked(bot, signal, target.dimension);
      if (bot.heldItem) throw Error('could not empty hand');
    }
    block = current();
    if (!block || !bot.canDigBlock(block) || !bot.canSeeBlock(block)) throw Error('block changed');
    await bot.lookAt(block.position.offset(0.5, 0.5, 0.5), true);
    checked(bot, signal, target.dimension);
    block = current();
    if (!block || !bot.canDigBlock(block) || !bot.canSeeBlock(block)) throw Error('block changed');
    progress({ stage: 'mining', item: target.name });
    const cancelDig = () => { if (bot.targetDigBlock && bot.targetDigBlock.position && bot.targetDigBlock.position.equals(p) && bot._client && bot._client.state === 'play') bot.stopDigging(); };
    signal.addEventListener('abort', cancelDig, { once: true });
    let lastSafetyCheck = 0, unsafeDuringDig = false;
    const guard = setInterval(() => {
      if (signal.aborted || unsafeDuringDig) { unsafeDuringDig = true; return cancelDig(); }
      if (Date.now() - lastSafetyCheck < 250) return;
      lastSafetyCheck = Date.now();
      try { checked(bot, signal, target.dimension); } catch (_) { unsafeDuringDig = true; cancelDig(); }
    }, 20);
    try { await bot.dig(block, true, 'raycast'); } finally { clearInterval(guard); signal.removeEventListener('abort', cancelDig); }
    if (unsafeDuringDig) throw Error('dig interrupted');
    checked(bot, signal, target.dimension);
    if (itemCount(bot, target.name) <= before) {
      progress({ stage: 'collecting', item: target.name });
      // Approach the broken block, without moving through or breaking terrain.
      await navigation(bot, new GoalNear(p.x, p.y, p.z, 1), signal, target.dimension, () => true);
      checked(bot, signal, target.dimension);
      if (distance(bot.entity.position, p) > 2.5) throw Error('pickup position not reached');
      const until = Date.now() + 4000;
      while (Date.now() < until && itemCount(bot, target.name) <= before) {
        checked(bot, signal, target.dimension);
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    checked(bot, signal, target.dimension);
    if (itemCount(bot, target.name) <= before) throw Error('drop not collected');
  }
  async function approachStation(target, signal) {
    const bot = getBot(); checked(bot, signal, target.dimension, false);
    const p = new Vec3(target.position.x, target.position.y, target.position.z);
    const valid = () => bot.blockAt(p)?.name === 'crafting_table';
    if (!valid()) throw Error('station disappeared');
    await navigation(bot, new GoalLookAtBlock(p, bot.world, { reach: 3 }), signal, target.dimension, valid, false);
    checked(bot, signal, target.dimension, false);
    if (!valid() || distance(bot.entity.position, p) > 3.5 || !bot.canSeeBlock(bot.blockAt(p))) throw Error('station not reached');
  }
  return { observation, findLogs, gatherLog, approachStation };
}
module.exports = { createResourceHost, LOGS, distance };
