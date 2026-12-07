'use strict';
const { SkillRegistry } = require('../skills/registry');
const { inventoryFingerprint, stateFingerprint } = require('../cognition/goal-catalog');

// One bounded log collection objective; no arbitrary block IDs or raw actions.
function createGatherAgent({ host, config, onEvent = () => {}, now = Date.now }) {
  let paused = false, pending = false, status = 'idle', controller = null, generation = 0, approval = null, lastResult = null, currentTarget = null;
  const rejected = new Set();
  const emit = (type, detail = {}) => { try { onEvent({ type, ...detail }); } catch (_) {} };
  const skills = new SkillRegistry().register({
    id: 'collect_log', description: 'Approach a nearby tree log, mine it and collect its drop', risk: 'world_change',
    locks: ['inventory', 'movement', 'world'], timeoutMs: 30000,
    validate: input => Boolean(input && typeof input.name === 'string' && input.position && typeof input.dimension === 'string'),
    precondition: (ctx, target) => ctx.isReady() && ctx.findLogs().some(x => key(x) === key(target)),
    execute: (ctx, target, { signal, onProgress }) => ctx.gatherLog(target, signal, onProgress),
    verify: (before, after, target) => (after.inventory[target.name] || 0) > (before.inventory[target.name] || 0)
  });
  function key(target) { const p = target.position; return `${target.dimension}:${p.x},${p.y},${p.z}:${target.name}`; }
  const ctx = { observe: host.observe, isReady: () => host.observe().ready, findLogs: host.findLogs, gatherLog: host.gatherLog };
  function invalidate() { generation++; if (controller) controller.abort(); controller = null; approval = null; }
  async function execute(target, epoch) {
    currentTarget = target; controller = new AbortController();
    const result = await skills.execute('collect_log', target, ctx, { signal: controller.signal, onProgress: p => { status = p.stage; emit('progress', p); } });
    if (generation !== epoch || paused) return;
    lastResult = { action: 'collect_log', item: target.name, status: result.status };
    emit('decision', lastResult);
    if (result.status === 'success') status = 'complete';
    else {
      rejected.add(key(target));
      while (rejected.size > 24) rejected.delete(rejected.values().next().value);
      status = 'failed target';
    }
  }
  async function tick() {
    if (approval && now() - approval.at > 30000) { approval = null; status = 'approval expired'; }
    if (paused || pending || approval || status === 'complete') return;
    if (!ctx.isReady()) { status = 'waiting for game or safety'; return; }
    if (skills.isLocked('inventory')) { status = 'inventory busy'; return; }
    const target = host.findLogs().find(x => !rejected.has(key(x)));
    if (!target) { status = 'blocked: no reachable untried tree logs'; return; }
    if (config.mode === 'assisted') {
      approval = { target, at: now(), fingerprint: stateFingerprint(host.observe()), inventory: inventoryFingerprint(host.observe().inventory), generation };
      status = 'awaiting approval'; emit('proposal', { action: 'collect_log', item: target.name, position: target.position }); return;
    }
    pending = true; const epoch = generation;
    try { await execute(target, epoch); } finally { pending = false; controller = null; }
  }
  function approve() {
    if (!approval || paused || now() - approval.at > 30000 || approval.generation !== generation || !ctx.isReady() ||
        stateFingerprint(host.observe()) !== approval.fingerprint || inventoryFingerprint(host.observe().inventory) !== approval.inventory ||
        !host.findLogs().some(x => key(x) === key(approval.target))) { approval = null; return false; }
    const target = approval.target, epoch = generation; approval = null; pending = true;
    void execute(target, epoch).finally(() => { pending = false; controller = null; });
    return true;
  }
  function pause() { paused = true; invalidate(); status = 'paused'; }
  function snapshot() { return { mode: config.mode, goal: 'collect_logs', paused, pending, status, pendingApproval: Boolean(approval), target: (approval && approval.target) || currentTarget, lastResult, failedTargets: rejected.size }; }
  return { tick, approve, snapshot, pause, shutdown: pause, suspend: invalidate,
    inventoryBusy: () => skills.isLocked('inventory'), listSkills: () => skills.list() };
}
module.exports = { createGatherAgent };
