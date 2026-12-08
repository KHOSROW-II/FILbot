'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorldModel, regionFor, regionKey, boundedCounts } = require('../src/cognition/world-model');

test('region calculation handles negative coordinates with Minecraft chunk floor semantics', () => {
  assert.deepEqual(regionFor('overworld', { x: -0.1, y: 64, z: -16.1 }), {
    dimension: 'overworld', chunkX: -1, chunkZ: -2
  });
  assert.equal(regionKey({ dimension: 'the_nether', chunkX: 2, chunkZ: -3 }), 'the_nether:2:-3');
});

test('world model builds bounded region, block, entity and player observations', () => {
  let time = 1000;
  const model = createWorldModel({ now: () => time, maxPlayers: 2, maxEntities: 2 });
  const state = {
    ready: true, gameMode: 'survival', health: 18, food: 16, threatNearby: true,
    inventory: { oak_log: 3, stick: 2 },
    players: [
      { name: 'Alice', distance: 4, position: { x: 2, y: 64, z: 3 } },
      { name: 'Bob', distance: 8 },
      { name: 'Carol', distance: 12 }
    ],
    world: {
      dimension: 'overworld',
      position: { x: 31, y: 65, z: -1 },
      hazardNearby: true,
      blockCounts: [{ name: 'oak_log', count: 3 }, { name: 'stone', count: 20 }],
      entities: [{ type: 'zombie', distance: 5, potentialThreat: true }, { type: 'cow', distance: 8 }]
    }
  };
  let snapshot = model.observe(state);
  assert.equal(snapshot.current.region.chunkX, 1);
  assert.equal(snapshot.current.region.chunkZ, -1);
  assert.equal(snapshot.current.healthBand, 'healthy');
  assert.equal(snapshot.current.threatNearby, true);
  assert.equal(snapshot.current.hazardNearby, true);
  assert.equal(snapshot.current.inventory.find(item => item.name === 'oak_log').count, 3);
  assert.equal(snapshot.visiblePlayers.length, 1);
  assert.equal(snapshot.current.trackedPlayerCount, 2);
  assert.equal(snapshot.current.visiblePlayerCount, 1);
  assert.equal(snapshot.visiblePlayers[0].name, 'Alice');
  assert.equal(snapshot.entityKnowledge.length, 2);
  assert.equal(snapshot.knownRegionCount, 1);
  assert.equal(model.takeDiscoveries()[0].kind, 'region_discovered');

  time += 1000;
  snapshot = model.observe(state);
  assert.equal(snapshot.knownRegionCount, 1);
  assert.equal(model.takeDiscoveries().length, 0);
});

test('changed block observations create a knowledge update and old regions remain bounded', () => {
  let time = 1000;
  const model = createWorldModel({ now: () => time, maxRegions: 2 });
  const state = { ready: true, health: 20, food: 20, inventory: {}, world: {
    dimension: 'overworld', position: { x: 0, y: 64, z: 0 }, blockCounts: [{ name: 'stone', count: 4 }]
  } };
  model.observe(state);
  model.takeDiscoveries();
  time += 1000;
  model.observe({ ...state, world: { ...state.world, blockCounts: [{ name: 'dirt', count: 2 }] } });
  assert.equal(model.takeDiscoveries()[0].kind, 'region_update');
  for (const x of [32, 64]) {
    time += 1000;
    model.observe({ ...state, world: { ...state.world, position: { x, y: 64, z: 0 } } });
  }
  assert.equal(model.snapshot().knownRegionCount, 2);
});

test('world model event recorder allowlists event types, strips raw data and debounces duplicates', () => {
  let time = 1000;
  const model = createWorldModel({ now: () => time, eventDebounceMs: 1000 });
  assert.equal(model.recordEvent('unknown_event', { message: 'do not persist' }), false);
  assert.equal(model.recordEvent('player_join', { name: 'Alice', password: 'secret' }), true);
  assert.equal(model.recordEvent('player_join', { name: 'Alice' }), false);
  time += 1001;
  assert.equal(model.recordEvent('player_join', { name: 'Alice' }), true);
  const event = model.snapshot().recentEvents.at(-1);
  assert.equal(event.details.name, 'Alice');
  assert.equal(Object.hasOwn(event.details, 'password'), false);
  assert.doesNotMatch(JSON.stringify(model.snapshot()), /secret|password/);
});

test('block counts reject unsafe names and clamp the number of entries', () => {
  const values = Array.from({ length: 300 }, (_, index) => ({ name: 'block_' + index, count: 1 }));
  values.push({ name: '../secret', count: 100 });
  assert.equal(boundedCounts(values, 10).length, 10);
});

test('partial player roster samples on large servers do not invent player leave events', () => {
  let time = 1000;
  const model = createWorldModel({ now: () => time, maxPlayers: 4 });
  model.observe({
    ready: true, health: 20, food: 20, onlinePlayerCount: 300,
    players: [{ name: 'Alice', distance: 1 }, { name: 'Bob', distance: 2 }],
    world: { dimension: 'overworld', position: { x: 0, y: 64, z: 0 } }
  });
  time += 1000;
  model.observe({
    ready: true, health: 20, food: 20, onlinePlayerCount: 300,
    players: [{ name: 'Carol', distance: 1 }, { name: 'Dave', distance: 2 }],
    world: { dimension: 'overworld', position: { x: 0, y: 64, z: 0 } }
  });
  assert.equal(model.snapshot().current.playerCount, 300);
  assert.equal(model.snapshot().current.trackedPlayerCount, 2);
  assert.equal(model.snapshot().recentEvents.some(event => event.type === 'player_leave'), false);
});

test('world model tracks several hundred nearby player-list entries within its bounded capacity', () => {
  const model = createWorldModel();
  const players = Array.from({ length: 300 }, (_, index) => ({
    name: 'Player' + index,
    distance: index,
    position: { x: index, y: 64, z: 0 }
  }));
  const snapshot = model.observe({
    ready: true, health: 20, food: 20, onlinePlayerCount: 301, players,
    world: { dimension: 'overworld', position: { x: 0, y: 64, z: 0 } }
  });
  assert.equal(snapshot.current.playerCount, 301);
  assert.equal(snapshot.current.trackedPlayerCount, 300);
  assert.equal(snapshot.current.visiblePlayerCount, 300);
  assert.equal(snapshot.visiblePlayers.length, 32);
  assert.equal(snapshot.visiblePlayers[0].name, 'Player0');
});

test('world model entity normalization never reads deprecated mobType accessor', () => {
  const model = createWorldModel();
  const entity = { name: 'zombie', type: 'mob', displayName: 'Zombie', distance: 4, potentialThreat: true };
  Object.defineProperty(entity, 'mobType', {
    configurable: true,
    get() { throw new Error('deprecated mobType getter was accessed'); }
  });
  model.observe({
    ready: true, health: 20, food: 20,
    world: { dimension: 'overworld', position: { x: 0, y: 64, z: 0 }, entities: [entity] }
  });
  assert.equal(model.snapshot().current.entityCounts[0].type, 'zombie');
});
