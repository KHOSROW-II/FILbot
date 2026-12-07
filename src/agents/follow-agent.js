'use strict';

const { requestFollowProposal } = require('../ai/follow-advisor');

// This initial agent controls only an owner-selected follow objective. Both
// model and offline policies go through the same guarded executor. It never
// handles packets, arbitrary commands, digging, containers, or building.
function createFollowAgent({ host, registry = null, requestManager = null, config, onEvent = () => {} }) {
  if (!host || typeof host.observe !== 'function' || typeof host.follow !== 'function' ||
      typeof host.stop !== 'function' || typeof host.repath !== 'function') throw new TypeError('Agent host is incomplete');
  let mode = config.mode;
  let target = config.target;
  let paused = false;
  let ownedTarget = null;
  let pendingApproval = null;
  let pending = false;
  let generation = 0;
  let controller = null;
  let timer = null;
  let status = 'idle';
  let lastResult = null;
  let lastRepathAt = 0;
  const emit = (type, detail = {}) => { try { onEvent({ type, ...detail }); } catch (_) {} };
  function managerPaused() {
    if (mode === 'default' || !requestManager) return false;
    try { return typeof requestManager.status !== 'function' || requestManager.status().paused === true; } catch (_) { return true; }
  }
  function invalidate() {
    generation++;
    if (controller) controller.abort();
    controller = null;
    pendingApproval = null;
  }
  function stopOwned() {
    if (ownedTarget && host.observe().followTarget === ownedTarget) host.stop();
    ownedTarget = null;
  }
  function snapshot() { return { mode, target, paused, status, pending, pendingApproval: Boolean(pendingApproval), lastResult }; }
  function execute(action) {
    // Recheck after every asynchronous decision, not only before requesting it.
    const state = host.observe();
    if (paused || !target || !state.ready) return { status: 'unavailable' };
    if (state.manualMovement) return { status: 'manual_movement_active' };
    if (action === 'wait') return { status: 'waiting' };
    if (action !== 'continue' && action !== 'repath') return { status: 'invalid' };
    if (state.followTarget && state.followTarget !== target) return { status: 'manual_movement_active' };
    if (!state.followTarget) {
      host.follow(target);
      const started = host.observe().followTarget === target;
      if (started) ownedTarget = target;
      return { status: started ? 'following' : 'failed' };
    }
    if (action === 'repath' && ownedTarget === target && Date.now() - lastRepathAt >= 10000) {
      if (host.repath(target)) { lastRepathAt = Date.now(); return { status: 'repath_requested' }; }
    }
    return { status: 'following' };
  }
  async function tick() {
    if (pendingApproval && Date.now() - pendingApproval.createdAt > 30000) pendingApproval = null;
    if (paused || pending || pendingApproval || !target) return;
    if (managerPaused()) { pause(); return; }
    const observation = host.observe();
    if (!observation.ready) { status = 'waiting for game'; return; }
    if (observation.manualMovement) { status = 'manual movement active'; return; }
    if (observation.followTarget && observation.followTarget !== target) { status = 'manual movement active'; return; }
    const currentGeneration = generation;
    pending = true;
    controller = new AbortController();
    let action = 'continue';
    let source = 'default';
    let fallbackReason = null;
    try {
      if (mode !== 'default' && registry) {
        status = 'waiting for model';
        const result = await requestFollowProposal({ registry, requestManager, provider: config.provider, model: config.model,
          observation: observation.follow, timeoutMs: config.timeoutMs, signal: controller.signal });
        if (result.status === 'ok') { action = result.proposal.action; source = 'model'; }
        else { source = 'fallback'; fallbackReason = result.status; }
      }
      if (generation !== currentGeneration || paused) return;
      if (managerPaused()) { pause(); return; }
      if (fallbackReason) emit('fallback', { reason: fallbackReason });
      if (mode === 'assisted') {
        pendingApproval = { action, generation: currentGeneration, createdAt: Date.now() };
        status = 'awaiting approval';
        emit('proposal', { action, source });
        return;
      }
      const result = execute(action);
      status = result.status;
      lastResult = { action, source, status: result.status };
      emit('decision', lastResult);
    } catch (_) {
      if (generation === currentGeneration) { status = 'error'; emit('error'); }
    } finally {
      pending = false;
      controller = null;
    }
  }
  function start() {
    if (timer) return;
    timer = setInterval(() => { void tick(); }, config.intervalMs);
    void tick();
  }
  function pause() { paused = true; invalidate(); stopOwned(); status = 'paused'; }
  function resume() { paused = false; status = 'idle'; void tick(); }
  function shutdown() { pause(); if (timer) clearInterval(timer); timer = null; }
  function setMode(next) {
    if (!['default', 'llm', 'hybrid', 'assisted'].includes(next)) throw new Error('Invalid agent mode');
    if (next !== 'default' && (!registry || !config.model || !config.baseUrl)) throw new Error('AI provider configuration is required');
    if (next !== 'default' && requestManager && !requestManager.hasModel(config.model)) throw new Error('Explicit AI model context limits are required');
    invalidate();
    mode = next;
    status = 'idle';
    emit('mode', { mode });
  }
  function setTarget(next) {
    if (next !== null && !/^[A-Za-z0-9_]{1,16}$/.test(next)) throw new Error('Invalid follow target');
    invalidate();
    stopOwned();
    target = next;
    status = 'idle';
  }
  function approve() {
    if (!pendingApproval || pendingApproval.generation !== generation || mode !== 'assisted') return false;
    if (Date.now() - pendingApproval.createdAt > 30000) { pendingApproval = null; status = 'proposal expired'; return false; }
    const action = pendingApproval.action;
    pendingApproval = null;
    const result = execute(action);
    status = result.status;
    lastResult = { action, source: 'approved', status: result.status };
    emit('decision', lastResult);
    return result.status !== 'unavailable';
  }
  return { tick, start, pause, resume, shutdown, setMode, setTarget, approve, snapshot, suspend: invalidate };
}
module.exports = { createFollowAgent };
