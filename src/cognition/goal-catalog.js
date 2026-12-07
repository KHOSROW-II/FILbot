'use strict';

const { planInventoryCraft } = require('../skills/inventory-crafting');
const GOALS = [
  { id: 'craft_table', description: 'Craft one crafting table from available materials', item: 'crafting_table', count: 1,
    priority: 60, risk: 'inventory_change', benefit: 'obtain crafting table', requiredSkills: ['craft_item'] },
  { id: 'craft_sticks', description: 'Craft four sticks from available materials', item: 'stick', count: 4,
    priority: 45, risk: 'inventory_change', benefit: 'obtain sticks', requiredSkills: ['craft_item'] }
];
function safetyReason(state) {
  if (!state || !state.ready || state.manualMovement || state.followTarget) return 'movement or game unavailable';
  if (!Number.isFinite(state.health) || !Number.isFinite(state.food)) return 'health or hunger unknown';
  if (state.health <= 8 || state.food <= 6 || state.threatNearby || state.dangerNearby) return 'survival risk; no supported safety skill';
  return null;
}
function inventoryFingerprint(inventory) {
  return JSON.stringify(Object.entries(inventory || {}).filter(([, value]) => Number.isSafeInteger(value) && value > 0).sort(([a], [b]) => a.localeCompare(b)));
}
function stateFingerprint(state) {
  return JSON.stringify([inventoryFingerprint(state.inventory), state.ready, state.manualMovement, state.followTarget,
    state.health, state.food, Boolean(state.threatNearby), Boolean(state.dangerNearby), state.world && state.world.dimension, state.world && state.world.position, state.world && state.world.equipment]);
}
function candidateGoals(state, { canCraft, findLogs, progressionFeasible, includeCompleted = false, includeLogs = false, skillIds = ['craft_item'], failed = new Set() } = {}) {
  if (safetyReason(state) || typeof canCraft !== 'function' || !skillIds.includes('craft_item')) return [];
  const fingerprint = inventoryFingerprint(state.inventory);
  const candidates = GOALS.flatMap(def => {
    if (failed.has(def.id + ':' + fingerprint)) return [];
    const goal = { item: def.item, count: def.count };
    const plan = planInventoryCraft(goal, state.inventory);
    if (plan.status !== 'ready' || !canCraft(plan.action.input.item)) return [];
    return [{ ...def, requiredSkills: [...def.requiredSkills], goal, next: plan.action,
      reason: `${def.benefit}; ${plan.reason}` }];
  });
  if (typeof progressionFeasible === 'function' && (includeCompleted || state.world?.equipment?.name !== 'wooden_pickaxe') && progressionFeasible(state) && !failed.has('obtain_wooden_pickaxe:' + fingerprint)) candidates.push({ id: 'obtain_wooden_pickaxe', description: 'Gather materials and craft and equip a wooden pickaxe', priority: 90, risk: 'world_change', benefit: 'usable pickaxe', difficulty: 'multi-step', requiredSkills: ['collect_log', 'craft_item', 'place_crafting_table', 'craft_table_item', 'equip_item'], reason: 'initial tool progression is feasible', progressionGoal: true });
  const logs = Object.entries(state.inventory || {}).some(([name, amount]) => name.endsWith('_log') && amount > 0);
  if ((!logs || includeLogs) && typeof findLogs === 'function') {
    const targets = findLogs();
    const failureKey = 'collect_logs:' + fingerprint + ':' + JSON.stringify(targets.map(t => [t.dimension, t.position.x, t.position.y, t.position.z, t.name]));
    if (targets.length && !failed.has(failureKey)) candidates.push({ failureKey, id: 'collect_logs', description: 'Collect one nearby tree log', priority: 35, risk: 'world_change', difficulty: 'moderate', benefit: 'obtain logs', requiredSkills: ['collect_log'], reason: logs ? 'requested log collection; nearby tree observed' : 'no logs in inventory; nearby tree observed', worldGoal: true });
  }
  return candidates.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
}
module.exports = { GOALS, safetyReason, inventoryFingerprint, stateFingerprint, candidateGoals };
