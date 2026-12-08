'use strict';

const { SkillRegistry } = require('../skills/registry');
const { registerInventorySkills, WOOD_INPUTS } = require('../skills/inventory-crafting');
const { registerGatherSkill } = require('./gather-agent');
const { stateFingerprint } = require('../cognition/goal-catalog');
const { TOOL_ITEMS } = require('../world/crafting-host');

function createProgressionAgent({ host, config, onEvent = () => {}, now = Date.now }) {
  const required = ['observe', 'findLogs', 'gatherLog', 'canCraft', 'craftOne', 'findStation', 'inspectStation', 'canAccessStation', 'approachStation', 'findPlacement', 'placeTable', 'canCraftTool', 'craftTool', 'canEquip', 'isEquippedToolValid', 'equipItem'];
  if (required.some(name => typeof host[name] !== 'function')) throw new TypeError('Progression host is incomplete');
  const skills = registerGatherSkill(registerInventorySkills(new SkillRegistry()));
  const validTarget = v => v && typeof v.dimension === 'string' && v.position && ['x', 'y', 'z'].every(k => Number.isSafeInteger(v.position[k]));
  skills.register({ id: 'place_crafting_table', description: 'Place an inventory crafting table on verified support', risk: 'world_change', locks: ['inventory', 'movement', 'world'], timeoutMs: 15000,
    validate: validTarget,
    precondition: (ctx, target) => ctx.isReady() && JSON.stringify(ctx.findPlacement()) === JSON.stringify(target),
    execute: (ctx, target, { signal }) => ctx.placeTable(target, signal),
    verify: (_before, _after, target) => { const table = host.findStation(); return Boolean(table && JSON.stringify(table) === JSON.stringify(target)); } });
  skills.register({ id: 'approach_station', description: 'Approach a verified crafting table with Pathfinder', risk: 'movement', locks: ['movement'], timeoutMs: 25000,
    validate: validTarget, precondition: (ctx, target) => ctx.isReady() && JSON.stringify(ctx.findStation()) === JSON.stringify(target),
    execute: (ctx, target, { signal }) => ctx.approachStation(target, signal),
    verify: (_before, _after, target) => host.canAccessStation(target) });
  skills.register({ id: 'craft_table_item', description: 'Craft a supported tool through a real crafting table', risk: 'inventory_change', locks: ['inventory', 'world'], timeoutMs: 30000,
    validate: input => input && TOOL_ITEMS.has(input.item) && validTarget(input.station),
    precondition: (ctx, input) => ctx.isReady() && ctx.canCraftTool(input.item, input.station),
    execute: (ctx, input, { signal }) => ctx.craftTool(input, signal),
    verify: (before, after, input) => (after.inventory[input.item] || 0) > (before.inventory[input.item] || 0) });
  skills.register({ id: 'equip_item', description: 'Equip a verified supported tool', risk: 'inventory_change', locks: ['inventory'], timeoutMs: 15000,
    validate: input => input && TOOL_ITEMS.has(input.item), precondition: (ctx, input) => ctx.isReady() && ctx.canEquip(input.item),
    execute: (ctx, input, { signal }) => ctx.equipItem(input.item, signal),
    verify: (_before, after, input) => Boolean(after.world && after.world.equipment && after.world.equipment.name === input.item && host.isEquippedToolValid(input.item)) });
  const ctx = { ...host, isReady: () => host.observe().ready };
  let paused = false, pending = false, status = 'idle', approval = null, controller = null, generation = 0, lastResult = null, lastVerified = null, attempts = 0, step = 'assess', failureReason = '';
  const failedTargets = new Set();
  let rememberedStation = null, currentAction = null;
  const emit = (type, detail = {}) => { try { onEvent({ type, ...detail }); } catch (_) {} };
  const key = t => `${t.dimension}:${t.position.x},${t.position.y},${t.position.z}:${t.name}`;
  function invalidate() { generation++; if (controller) controller.abort(); controller = null; approval = null; }
  function plan() {
    const state = host.observe(), inv = state.inventory;
    const held = state.world && state.world.equipment;
    if (held && held.name === 'wooden_pickaxe' && host.isEquippedToolValid('wooden_pickaxe')) return { complete: true, step: 'verified equipment' };
    if ((inv.wooden_pickaxe || 0) > 0) return host.canEquip('wooden_pickaxe') ? { step: 'equip', skill: 'equip_item', input: { item: 'wooden_pickaxe' } } : { blocked: 'tool unavailable or unsuitable' };
    if (rememberedStation && state.world && state.world.dimension !== rememberedStation.dimension) rememberedStation = null;
    let station = host.findStation();
    if (rememberedStation) {
      const known = host.inspectStation(rememberedStation);
      if (known === 'present') station = rememberedStation;
      else if (known === 'unknown') return { waiting: 'previous station not observable; wait for world data' };
      else rememberedStation = null;
    }
    if (station) rememberedStation = station;
    function plankOrLog() {
      for (const [material, planks] of Object.entries(WOOD_INPUTS)) if ((inv[material] || 0) > 0 && host.canCraft(planks)) return { step: 'craft planks', skill: 'craft_item', input: { item: planks } };
      const target = host.findLogs().find(t => !failedTargets.has(key(t)));
      return target ? { step: 'collect logs', skill: 'collect_log', input: target } : { waiting: 'no authorized feasible log target' };
    }
    if (!station && !(inv.crafting_table > 0)) {
      return host.canCraft('crafting_table') ? { step: 'craft table', skill: 'craft_item', input: { item: 'crafting_table' } } : plankOrLog();
    }
    if (!station) {
      const target = host.findPlacement();
      return target ? { step: 'place table', skill: 'place_crafting_table', input: target } : { waiting: 'no authorized safe table placement' };
    }
    if (!host.canAccessStation(station)) return { step: 'approach table', skill: 'approach_station', input: station };
    if (!(inv.stick >= 2)) return host.canCraft('stick') ? { step: 'craft sticks', skill: 'craft_item', input: { item: 'stick' } } : plankOrLog();
    if (host.canCraftTool('wooden_pickaxe', station)) return { step: 'craft pickaxe', skill: 'craft_table_item', input: { item: 'wooden_pickaxe', station } };
    return plankOrLog();
  }
  async function execute(action, epoch) {
    if (JSON.stringify(plan()) !== JSON.stringify(action)) { status = 'state changed'; return; }
    controller = new AbortController(); failureReason = '';
    const result = await skills.execute(action.skill, action.input, ctx, { signal: controller.signal, onProgress: p => { if (p.stage === 'failure') failureReason = p.reason; emit('progress', p); } });
    if (generation !== epoch || paused) return;
    lastResult = { action: action.skill, status: result.status }; emit('decision', lastResult);
    attempts++;
    if (result.status === 'success') {
      if (action.skill === 'place_crafting_table') rememberedStation = action.input;
      lastVerified = { ...lastResult };
      status = 'verified';
    }
    else if (action.skill === 'collect_log' && ['navigation unavailable', 'navigation timeout', 'target changed', 'target unavailable', 'block not reachable', 'block changed'].includes(failureReason)) {
      failedTargets.add(key(action.input)); while (failedTargets.size > 24) failedTargets.delete(failedTargets.values().next().value); status = 'replanning';
    } else status = 'blocked: action failed or denied; inspect permissions and world state';
  }
  async function tick() {
    if (approval && now() - approval.at > 30000) { approval = null; status = 'approval expired'; }
    if (paused || pending || approval || status === 'complete' || status.startsWith('blocked: action')) return;
    if (!ctx.isReady()) { status = 'waiting for game or safety'; return; }
    if (skills.isLocked('inventory')) { status = 'inventory busy'; return; }
    if (attempts >= 32) { status = 'blocked: attempt limit'; return; }
    const next = plan();
    if (next.complete) { step = next.step; status = 'complete'; return; }
    if (next.blocked) { status = 'blocked: ' + next.blocked; return; }
    if (next.waiting) { status = 'waiting: ' + next.waiting; return; }
    step = next.step; currentAction = next;
    if (config.mode === 'assisted') { approval = { action: next, fingerprint: stateFingerprint(host.observe()), at: now(), generation }; status = 'awaiting approval'; emit('proposal', { step, skill: next.skill, input: next.input }); return; }
    pending = true; const epoch = generation;
    try { await execute(next, epoch); } finally { pending = false; controller = null; }
  }
  function approve() {
    if (!approval || paused || now() - approval.at > 30000 || approval.generation !== generation || !ctx.isReady() ||
        stateFingerprint(host.observe()) !== approval.fingerprint || JSON.stringify(plan()) !== JSON.stringify(approval.action)) { approval = null; return false; }
    const action = approval.action, epoch = generation; approval = null; pending = true;
    void execute(action, epoch).finally(() => { pending = false; controller = null; }); return true;
  }
  function pause() { paused = true; invalidate(); status = 'paused'; }
  function snapshot() { const state = host.observe(); return { mode: config.mode, goal: 'obtain_wooden_pickaxe', paused, pending, pendingApproval: Boolean(approval), status, step, currentAction, recovery: status.startsWith('blocked') || status.startsWith('waiting') ? status : 'none', inventory: state.inventory, requirements: { pickaxePlanks: 3, sticks: 2, craftingTable: true }, station: rememberedStation || host.findStation(), tool: state.world && state.world.equipment, lastVerified, lastResult, failedTargets: failedTargets.size }; }
  return { tick, approve, snapshot, pause, shutdown: pause, suspend: invalidate, inventoryBusy: () => ['inventory', 'movement', 'world'].some(lock => skills.isLocked(lock)), listSkills: () => skills.list() };
}
module.exports = { createProgressionAgent };
