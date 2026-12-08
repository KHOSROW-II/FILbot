'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mc = require('minecraft-data')('1.20.4');
const Recipe = require('prismarine-recipe')(mc).Recipe;
const { createAutoAgent } = require('../src/agents/auto-agent');
const { createProfileRegistry, compileCommunicationPrompt, createProfileResponder } = require('../src/ai/profile-registry');
const { parseAgentConfig } = require('../src/agents/config');
const { createWorldModel } = require('../src/cognition/world-model');
const { createExperienceMemory } = require('../src/cognition/experience-memory');

function world(initial = { oak_log: 2 }) {
  const inventory = { ...initial }, actions = [];
  const state = { ready: true, manualMovement: false, followTarget: null, health: 20, food: 20, threatNearby: false };
  function recipe(item) {
    const def = mc.itemsByName[item];
    return def && Recipe.find(def.id, null).find(r => !r.requiresTable && r.delta.every(d => d.count >= 0 || (inventory[mc.items[d.id].name] || 0) + d.count >= 0));
  }
  return { inventory, actions, state, host: {
    observe: () => ({ ...state, inventory: { ...inventory } }),
    canCraft: item => Boolean(recipe(item)),
    async craftOne(item) { const r = recipe(item); if (!r) throw Error('no recipe'); actions.push(item); for (const d of r.delta) {
      const name = mc.items[d.id].name; inventory[name] = (inventory[name] || 0) + d.count; if (!inventory[name]) delete inventory[name];
    } }
  } };
}
function config(mode = 'default') { return { mode, provider: 'mock', model: 'x', baseUrl: 'http://localhost', intervalMs: 1000, timeoutMs: 100 }; }
function provider(text) { return { generate: async () => ({ text }) }; }

test('built-in and custom profiles validated without exposing private prompts in public metadata', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-profile-'));
  try {
    const builtin = createProfileRegistry();
    assert.deepEqual(builtin.list(), ['boy', 'cool-boy', 'cool-girl', 'default', 'man']);
    const custom = builtin.get('boy'); custom.id = 'custom'; custom.prompt.text = 'private prompt';
    fs.writeFileSync(path.join(dir, 'custom.json'), JSON.stringify(custom));
    const registry = createProfileRegistry({ customDir: dir });
    assert.equal(registry.get('custom').id, 'custom');
    assert.match(compileCommunicationPrompt(custom).core, /safety rules/);
    assert.equal(JSON.stringify(registry.list()).includes('private prompt'), false);
    custom.messages.greeting = '/op someone'; fs.writeFileSync(path.join(dir, 'custom.json'), JSON.stringify(custom));
    assert.throws(() => createProfileRegistry({ customDir: dir }), /Invalid profile/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('profile responses are opt-in, bounded, disclose automation and rate limited', () => {
  let time = 100000; const profiles = createProfileRegistry(); let active = profiles.get('boy');
  const reply = createProfileResponder({ getProfile: () => active, now: () => time, cooldownMs: 10000 });
  assert.equal(reply.respond({ sender: 'Alice', botName: 'FILbot', message: 'hello everyone', ready: true }), null);
  assert.match(reply.respond({ sender: 'Alice', botName: 'FILbot', message: 'hello FILbot', ready: true }), /bot/i);
  time += 10001; active = profiles.get('man');
  assert.equal(reply.respond({ sender: 'Alice', botName: 'FILbot', message: 'FILbot?', ready: true }), null);
  assert.equal(reply.respond({ sender: 'Bob', botName: 'FILbot', message: 'FILbot?', ready: true }), active.messages.response);
});
test('config honors CLI profile and auto over environment', () => {
  const c = parseAgentConfig(['--goal', 'auto', '--profile', 'boy'], { FILBOT_PROFILE: 'man' });
  assert.equal(c.goal, 'auto'); assert.equal(c.profile, 'boy');
});
test('offline loop observes, chooses, crafts using actual recipes, verifies and selects next objective', async () => {
  const w = world(); let calls = 0;
  const a = createAutoAgent({ host: w.host, config: config(), registry: { generate() { calls++; throw Error(); } } });
  for (let i = 0; i < 8; i++) await a.tick();
  assert.deepEqual(w.actions, ['oak_planks', 'crafting_table', 'oak_planks', 'stick']);
  assert.deepEqual(a.memory().filter(e => e.type === 'goal_completed').map(e => e.id), ['craft_table', 'craft_sticks']);
  assert.equal(a.snapshot().status, 'no feasible goal'); assert.equal(calls, 0); a.shutdown();
});
test('danger and unknown health prevent optional crafting, then recover', async () => {
  const w = world(); const a = createAutoAgent({ host: w.host, config: config() });
  w.state.health = 4; await a.tick(); assert.match(a.snapshot().status, /survival risk/);
  w.state.health = undefined; await a.tick(); assert.match(a.snapshot().status, /unknown/);
  w.state.health = 20; w.state.threatNearby = true; await a.tick(); assert.deepEqual(w.actions, []);
  w.state.threatNearby = false; await a.tick(); assert.deepEqual(w.actions, ['oak_planks']);
});
test('invalid model output falls back and hybrid preserves deterministic task planning', async () => {
  const w = world(); const a = createAutoAgent({ host: w.host, config: config('hybrid'), registry: provider('{"version":1,"goal_id":"op"}') });
  await a.tick(); assert.equal(a.snapshot().currentGoal, 'craft_table'); assert.equal(a.snapshot().source, 'fallback');
  assert.deepEqual(w.actions, ['oak_planks']);
});
test('model can choose feasible goal and commitment remains until completion', async () => {
  const w = world(); let n = 0;
  const a = createAutoAgent({ host: w.host, config: config('hybrid'), registry: { generate: async () => { n++; return { text: '{"version":1,"goal_id":"craft_sticks"}' }; } } });
  await a.tick(); await a.tick(); assert.equal(n, 1); assert.equal(a.snapshot().currentGoal, 'craft_sticks');
  await a.tick(); assert.equal(a.memory().find(e => e.type === 'goal_completed').id, 'craft_sticks');
});
test('assisted goal and each craft action require fresh approval bound to observed state', async () => {
  const w = world(); let time = 1;
  const a = createAutoAgent({ host: w.host, config: config('assisted'), registry: provider('{"version":1,"goal_id":"craft_table"}'), now: () => time });
  await a.tick(); w.state.health = 19; assert.equal(a.approve(), false); await a.tick();
  assert.equal(a.approve(), true); await a.tick(); assert.equal(a.snapshot().pendingApproval, true); assert.deepEqual(w.actions, []);
  w.state.health = 18; assert.equal(a.approve(), false); await a.tick(); assert.equal(a.approve(), true);
  await new Promise(setImmediate); assert.deepEqual(w.actions, ['oak_planks']);
  await a.tick(); assert.equal(a.snapshot().pendingApproval, true); assert.deepEqual(w.actions, ['oak_planks']);
  a.pause(); assert.equal(a.approve(), false);
});
test('model timeout falls back, stale approval expires and no resources means no actions', async () => {
  const w = world(); let time = 1;
  const a = createAutoAgent({ host: w.host, config: config('assisted'), registry: { generate: () => new Promise(() => {}) }, now: () => time });
  await a.tick(); assert.equal(a.snapshot().pendingApproval, true); time += 30001; assert.equal(a.approve(), false);
  const empty = world({}); const b = createAutoAgent({ host: empty.host, config: config() });
  await b.tick(); assert.equal(b.snapshot().status, 'no feasible goal'); assert.deepEqual(empty.actions, []);
});
test('failure is suppressed for same inventory and retries after inventory changes', async () => {
  const w = world(); w.host.craftOne = async () => {};
  const a = createAutoAgent({ host: w.host, config: config() });
  for (let i = 0; i < 4; i++) await a.tick();
  assert.equal(a.memory().filter(e => e.type === 'goal_blocked').length, 1);
  assert.deepEqual(a.getGoals().map(g => g.id), ['craft_sticks']);
  w.inventory.oak_log++; assert.deepEqual(a.getGoals().map(g => g.id), ['craft_table', 'craft_sticks']);
});
test('llm mode advises each planned step but cannot request an arbitrary skill', async () => {
  const w = world(); let requests = 0;
  const a = createAutoAgent({ host: w.host, config: config('llm'), registry: { async generate() {
    requests++; return { text: requests === 1 ? '{"version":1,"goal_id":"craft_table"}' : '{"skill":"execute_command","item":"op"}' };
  } } });
  await a.tick(); assert.equal(requests, 2); assert.deepEqual(w.actions, ['oak_planks']);
});
test('pause aborts pending model selection and does not issue stale actions', async () => {
  const w = world(); let resolve;
  const a = createAutoAgent({ host: w.host, config: config('hybrid'), registry: { generate: () => new Promise(r => { resolve = r; }) } });
  const tick = a.tick(); await new Promise(setImmediate); a.pause();
  resolve({ text: '{"version":1,"goal_id":"craft_table"}' }); await tick;
  assert.deepEqual(w.actions, []); assert.equal(a.snapshot().status, 'paused');
});
test('auto locks inventory through cancellation and refuses mode changes until settled', async () => {
  const w = world(); let finish; w.host.craftOne = () => new Promise(resolve => { finish = resolve; });
  const a = createAutoAgent({ host: w.host, config: config(), registry: provider('{}') });
  const tick = a.tick(); await new Promise(setImmediate); a.pause(); await tick;
  assert.equal(a.inventoryBusy(), true); assert.throws(() => a.setMode('hybrid'), /busy/);
  finish(); await new Promise(setImmediate); assert.equal(a.inventoryBusy(), false);
});


test('auto-agent goal selection uses the central request manager and shares it with child agents', async () => {
  const w = world();
  let calls = 0, captured;
  const registry = { generate: async () => { throw new Error('direct registry must not be used'); } };
  const requestManager = { status: () => ({ paused: false }), hasModel: () => true, generate: async (provider, request, options) => {
    calls++; captured = { provider, request, options };
    return { text: '{"version":1,"goal_id":"craft_sticks"}' };
  } };
  const a = createAutoAgent({ host: w.host, config: config('hybrid'), registry, requestManager });
  await a.tick();
  assert.equal(calls, 1);
  assert.equal(captured.provider, 'mock');
  assert.equal(captured.options.category, 'agent_decision');
  assert.equal(captured.request.maxOutputTokens, 96);
  assert.equal(a.snapshot().currentGoal, 'craft_sticks');
  assert.deepEqual(w.actions, ['oak_planks']);
  a.shutdown();
});


test('auto agent does not select or execute offline fallback after request manager degradation', async () => {
  const w = world();
  let paused = false, calls = 0;
  const requestManager = {
    hasModel: () => true,
    status: () => ({ paused }),
    async generate() { calls++; paused = true; throw Object.assign(new Error('ledger degraded'), { code: 'AI_LEDGER_UNAVAILABLE' }); }
  };
  const registry = { generate: async () => { throw new Error('direct provider path must not run'); } };
  const agent = createAutoAgent({ host: w.host, config: config('hybrid'), registry, requestManager });
  await agent.tick();
  assert.equal(calls, 1);
  assert.equal(agent.snapshot().paused, true);
  assert.equal(agent.snapshot().currentGoal, null);
  assert.deepEqual(w.actions, []);
  agent.shutdown();
});

test('auto agent updates a live World Model and records reusable skill and region experiences', async () => {
  const w = world();
  w.state.world = {
    position: { x: 17, y: 64, z: -1 },
    dimension: 'overworld',
    gameMode: 'survival',
    hazardNearby: false,
    blockCounts: [{ name: 'oak_log', count: 3 }, { name: 'oak_leaves', count: 6 }, { name: 'stone', count: 18 }],
    entities: [{ type: 'cow', distance: 7 }]
  };
  w.state.players = [{ name: 'Alice', distance: 5, position: { x: 19, y: 64, z: -1 } }];
  w.state.onlinePlayerCount = 320;
  const worldModel = createWorldModel();
  const experienceMemory = createExperienceMemory();
  await experienceMemory.initialize();
  const agent = createAutoAgent({
    host: w.host,
    config: config(),
    worldModel,
    experienceMemory,
    registry: provider('{}')
  });

  await agent.tick();
  await experienceMemory.flush();
  const observed = worldModel.snapshot();
  assert.equal(observed.knownRegionCount, 1);
  assert.equal(observed.current.region.chunkX, 1);
  assert.equal(observed.current.region.chunkZ, -1);
  assert.equal(observed.current.playerCount, 320);
  assert.equal(observed.visiblePlayers[0].name, 'Alice');
  assert.equal(experienceMemory.recent({ kind: 'region' }).length, 1);
  assert.ok(experienceMemory.recent({ kind: 'skill' }).some(record => record.skill === 'craft_item'));
  assert.ok(agent.learning().lessons.some(lesson => lesson.skill === 'craft_item'));
  agent.shutdown();
  await experienceMemory.close();
});

test('World Model discovery events are bounded and persist without player identities', async () => {
  const w = world({});
  w.state.world = {
    position: { x: 0, y: 64, z: 0 }, dimension: 'overworld', gameMode: 'survival',
    blockCounts: [{ name: 'stone', count: 10 }], entities: [], hazardNearby: false
  };
  w.state.players = [{ name: 'PrivatePlayer', distance: 1 }];
  const worldModel = createWorldModel();
  const memory = createExperienceMemory();
  await memory.initialize();
  const agent = createAutoAgent({ host: w.host, config: config(), worldModel, experienceMemory: memory });
  await agent.tick();
  await memory.flush();
  const persisted = memory.recent({ kind: 'region' });
  assert.equal(persisted.length, 1);
  assert.doesNotMatch(JSON.stringify(persisted), /PrivatePlayer/);
  agent.shutdown();
  await memory.close();
});

test('offline auto planning adjusts goal priorities from persistent outcome history', async () => {
  const w = world();
  const experienceMemory = createExperienceMemory();
  await experienceMemory.initialize();
  for (let i = 0; i < 5; i++) {
    await experienceMemory.record({
      kind: 'goal', goal: 'craft_table', outcome: 'failure',
      context: { gameMode: 'unknown', dimension: 'unknown' }
    });
    await experienceMemory.record({
      kind: 'goal', goal: 'craft_sticks', outcome: 'success',
      context: { gameMode: 'unknown', dimension: 'unknown' }
    });
  }
  const agent = createAutoAgent({
    host: w.host, config: config(), experienceMemory, registry: provider('{}')
  });
  const goals = agent.getGoals();
  assert.equal(goals[0].id, 'craft_sticks');
  assert.ok(goals.find(goal => goal.id === 'craft_table').priority <
    goals.find(goal => goal.id === 'craft_sticks').priority);
  await agent.tick();
  assert.equal(agent.snapshot().currentGoal, 'craft_sticks');
  assert.deepEqual(w.actions, ['oak_planks']);
  agent.shutdown();
  await experienceMemory.close();
});
