'use strict';

const DIMENSION = /^[a-z0-9_:.-]{1,64}$/u;
const BLOCK = /^[a-z0-9_]{1,64}$/u;
const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const GAME_MODES = ['survival', 'creative', 'adventure', 'spectator'];
function normalizeGameMode(value) {
  if (Number.isInteger(value)) return GAME_MODES[value] || 'unknown';
  return GAME_MODES.includes(value) ? value : 'unknown';
}
const EVENT_TYPES = new Set([
  'player_join', 'player_leave', 'entity_spawn', 'entity_gone',
  'block_change', 'chunk_loaded', 'death', 'respawn',
  'dimension_change', 'game_mode_change', 'health_change', 'food_change',
  'server_suggestions'
]);

function finite(value, min = -30000000, max = 30000000) {
  return Number.isFinite(value) && value >= min && value <= max ? value : null;
}
function cleanName(value, pattern = BLOCK) {
  if (typeof value !== 'string') return null;
  const name = value.replace(/^minecraft:/u, '').slice(0, 64);
  return pattern.test(name) ? name : null;
}
function regionFor(dimension, position) {
  if (!DIMENSION.test(dimension || '') || !position) return null;
  const x = finite(position.x), z = finite(position.z);
  if (x === null || z === null) return null;
  return { dimension, chunkX: Math.floor(x / 16), chunkZ: Math.floor(z / 16) };
}
function regionKey(region) {
  return region ? region.dimension + ':' + region.chunkX + ':' + region.chunkZ : null;
}
function band(value, healthy, low) {
  if (!Number.isFinite(value)) return 'unknown';
  if (value <= low) return 'critical';
  if (value < healthy) return 'low';
  return 'healthy';
}
function boundedCounts(entries, limit = 24) {
  if (!Array.isArray(entries)) return [];
  const counts = new Map();
  for (const entry of entries.slice(0, 256)) {
    const name = cleanName(typeof entry === 'string' ? entry : entry && entry.name);
    if (!name) continue;
    const count = typeof entry === 'object' && entry && Number.isSafeInteger(entry.count) ? Math.max(1, Math.min(2304, entry.count)) : 1;
    counts.set(name, (counts.get(name) || 0) + count);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit).map(([name, count]) => ({ name, count }));
}

function createWorldModel({
  now = Date.now,
  maxRegions = 512,
  maxPlayers = 512,
  maxEntities = 128,
  maxEvents = 128,
  eventDebounceMs = 750
} = {}) {
  if (typeof now !== 'function' ||
      !Number.isInteger(maxRegions) || maxRegions < 1 || maxRegions > 10000 ||
      !Number.isInteger(maxPlayers) || maxPlayers < 1 || maxPlayers > 4096 ||
      !Number.isInteger(maxEntities) || maxEntities < 1 || maxEntities > 4096 ||
      !Number.isInteger(maxEvents) || maxEvents < 1 || maxEvents > 2048 ||
      !Number.isInteger(eventDebounceMs) || eventDebounceMs < 0 || eventDebounceMs > 60000) {
    throw new TypeError('Invalid world model configuration');
  }

  let current = null;
  const regions = new Map();
  const players = new Map();
  const entities = new Map();
  const events = [];
  const eventTimes = new Map();
  const discoveries = [];

  function touch(map, key, value, maximum) {
    map.delete(key);
    map.set(key, value);
    while (map.size > maximum) map.delete(map.keys().next().value);
  }

  function observe(state = {}) {
    const world = state.world && typeof state.world === 'object' ? state.world : {};
    const position = world.position && {
      x: finite(world.position.x), y: finite(world.position.y), z: finite(world.position.z)
    };
    const validPosition = position && Object.values(position).every(Number.isFinite) ? position : null;
    const dimension = cleanName(world.dimension || 'unknown', DIMENSION) || 'unknown';
    const region = regionFor(dimension, validPosition);
    const blockCounts = boundedCounts(world.blockCounts || world.nearbyBlocks || []);
    const entityRows = Array.isArray(world.entities) ? world.entities.slice(0, 64) : [];
    const playerRows = Array.isArray(state.players)
      ? state.players.slice(0, 10000).sort((a, b) => (a && Number.isFinite(a.distance) ? a.distance : Infinity) -
        (b && Number.isFinite(b.distance) ? b.distance : Infinity)).slice(0, maxPlayers)
      : [];
    const timestamp = now();
    const rosterComplete = !Number.isSafeInteger(state.onlinePlayerCount) ||
      state.onlinePlayerCount <= playerRows.length;
    const previousPresentPlayers = rosterComplete
      ? new Set([...players.values()].filter(player => player.present).map(player => player.name))
      : new Set();
    for (const [name, player] of players) {
      players.set(name, { ...player, present: rosterComplete ? false : player.present, visible: false });
    }
    const currentlyVisiblePlayers = new Set();
    const entityCounts = new Map();
    for (const entity of entityRows) {
      const type = cleanName(entity && (entity.name || entity.type ||
        (typeof entity.displayName === 'string' ? entity.displayName.toLowerCase().replace(/[^a-z0-9_]+/gu, '_') : null)));
      if (!type) continue;
      entityCounts.set(type, (entityCounts.get(type) || 0) + 1);
      const previous = entities.get(type);
      touch(entities, type, {
        type, sightings: (previous ? previous.sightings : 0) + 1,
        lastSeenAt: timestamp,
        nearestDistance: Number.isFinite(entity.distance) ? Math.max(0, Math.min(128, entity.distance)) : null,
        potentialThreat: entity.potentialThreat === true
      }, maxEntities);
    }

    for (const player of playerRows) {
      const name = typeof (player && player.name) === 'string' && PLAYER.test(player.name) ? player.name : null;
      if (!name) continue;
      currentlyVisiblePlayers.add(name);
      const previous = players.get(name);
      if (rosterComplete && !previousPresentPlayers.has(name)) recordEvent('player_join', { name });
      touch(players, name, {
        name,
        present: rosterComplete ? true : Boolean(previous && previous.present),
        visible: Boolean(player.position && ['x', 'y', 'z'].every(key => finite(player.position[key]) !== null)),
        lastSeenAt: timestamp,
        distance: Number.isFinite(player.distance) ? Math.max(0, Math.min(10000, player.distance)) : null,
        position: player.position && ['x', 'y', 'z'].every(key => finite(player.position[key]) !== null)
          ? { x: player.position.x, y: player.position.y, z: player.position.z } : null,
        sightings: (previous ? previous.sightings : 0) + 1
      }, maxPlayers);
    }
    if (rosterComplete) {
      for (const previousName of previousPresentPlayers) {
        if (!currentlyVisiblePlayers.has(previousName)) recordEvent('player_leave', { name: previousName });
      }
    }

    let regionChanged = false;
    if (region) {
      const key = regionKey(region);
      const previous = regions.get(key);
      const blockSignature = JSON.stringify(blockCounts);
      const changed = !previous || previous.blockSignature !== blockSignature;
      const updated = {
        ...region,
        key,
        firstSeenAt: previous ? previous.firstSeenAt : timestamp,
        lastSeenAt: timestamp,
        observations: (previous ? previous.observations : 0) + 1,
        blockSignature,
        blockCounts: changed ? blockCounts : previous.blockCounts,
        entityCounts: [...entityCounts].sort((a, b) => b[1] - a[1]).slice(0, 16)
          .map(([type, count]) => ({ type, count })),
        hazardNearby: world.hazardNearby === true,
        gameMode: normalizeGameMode(state.gameMode ?? world.gameMode)
      };
      touch(regions, key, updated, maxRegions);
      regionChanged = changed;
      if (changed) discoveries.push({
        kind: previous ? 'region_update' : 'region_discovered',
        ...region,
        blocks: blockCounts,
        at: timestamp
      });
    }

    current = {
      observedAt: timestamp,
      ready: state.ready === true,
      gameMode: normalizeGameMode(state.gameMode ?? world.gameMode),
      dimension,
      position: validPosition,
      region,
      health: Number.isFinite(state.health) ? Math.max(0, Math.min(20, state.health)) : null,
      food: Number.isFinite(state.food) ? Math.max(0, Math.min(20, state.food)) : null,
      healthBand: band(state.health, 15, 8),
      foodBand: band(state.food, 15, 6),
      inventory: boundedCounts(Object.entries(state.inventory || {}).map(([name, count]) => ({ name, count })), 48),
      entityCounts: [...entityCounts].sort((a, b) => b[1] - a[1]).slice(0, 24)
        .map(([type, count]) => ({ type, count })),
      playerCount: Number.isSafeInteger(state.onlinePlayerCount)
        ? Math.max(0, Math.min(10000, state.onlinePlayerCount)) : playerRows.length,
      trackedPlayerCount: playerRows.length,
      visiblePlayerCount: playerRows.filter(player => player && player.position &&
        ['x', 'y', 'z'].every(key => finite(player.position[key]) !== null)).length,
      hazardNearby: world.hazardNearby === true || state.dangerNearby === true,
      threatNearby: state.threatNearby === true,
      blockCounts,
      regionChanged
    };
    return snapshot();
  }

  function recordEvent(type, details = {}) {
    if (!EVENT_TYPES.has(type)) return false;
    const timestamp = now();
    if (!Number.isFinite(timestamp)) return false;
    const safeDetails = {};
    if (details && typeof details === 'object' && !Array.isArray(details)) {
      const name = typeof details.name === 'string' && PLAYER.test(details.name) ? details.name : null;
      const category = cleanName(details.category || details.entityType || details.blockType);
      const dimension = cleanName(details.dimension, DIMENSION);
      const numeric = ['count', 'x', 'y', 'z', 'value', 'previousValue'].filter(key => Number.isFinite(details[key]));
      if (name) safeDetails.name = name;
      if (category) safeDetails.category = category;
      if (dimension) safeDetails.dimension = dimension;
      for (const key of numeric) safeDetails[key] = details[key];
      if (Array.isArray(details.suggestions)) {
        safeDetails.suggestions = details.suggestions.slice(0, 40)
          .map(value => typeof value === 'string' ? value.slice(0, 100) : null)
          .filter(value => value && /^\/[a-z0-9_:-]{1,96}$/iu.test(value));
      }
    }
    const key = type + ':' + JSON.stringify(safeDetails);
    const previousAt = eventTimes.get(key);
    if (previousAt !== undefined && timestamp >= previousAt && timestamp - previousAt < eventDebounceMs) return false;
    eventTimes.set(key, timestamp);
    while (eventTimes.size > maxEvents * 2) eventTimes.delete(eventTimes.keys().next().value);
    const event = { type, at: timestamp, details: safeDetails };
    events.push(event);
    if (events.length > maxEvents) events.shift();
    return true;
  }

  function takeDiscoveries() {
    const result = discoveries.splice(0, Math.min(discoveries.length, 32));
    return result.map(item => ({ ...item, blocks: item.blocks.map(block => ({ ...block })) }));
  }

  function snapshot() {
    const regionRows = [...regions.values()].sort((a, b) => b.lastSeenAt - a.lastSeenAt);
    return {
      version: 1,
      current: current ? JSON.parse(JSON.stringify(current)) : null,
      knownRegionCount: regions.size,
      regions: regionRows.slice(0, 16).map(region => ({
        dimension: region.dimension, chunkX: region.chunkX, chunkZ: region.chunkZ,
        observations: region.observations, lastSeenAt: region.lastSeenAt,
        blockCounts: region.blockCounts.map(block => ({ ...block })),
        entityCounts: region.entityCounts.map(entity => ({ ...entity })),
        hazardNearby: region.hazardNearby
      })),
      visiblePlayers: [...players.values()].filter(player => player.visible)
        .sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity))
        .slice(0, 32).map(player => ({ ...player, position: player.position && { ...player.position } })),
      entityKnowledge: [...entities.values()].sort((a, b) => b.sightings - a.sightings)
        .slice(0, 32).map(entity => ({ ...entity })),
      recentEvents: events.slice(-24).map(event => ({ ...event, details: { ...event.details } }))
    };
  }

  function seedRegions(records) {
    if (!Array.isArray(records)) return 0;
    let seeded = 0;
    for (const record of records.slice(-maxRegions)) {
      const region = sanitizeSeedRegion(record && (record.region || record));
      if (!region) continue;
      const key = regionKey(region);
      const blocks = boundedCounts(record.blocks || []);
      const at = Number.isSafeInteger(record.at) && record.at > 0 ? record.at : 0;
      const blockSignature = JSON.stringify(blocks);
      touch(regions, key, {
        ...region, key, firstSeenAt: at, lastSeenAt: at, observations: 0,
        blockSignature, blockCounts: blocks, entityCounts: [], hazardNearby: record.hazardNearby === true,
        gameMode: 'unknown'
      }, maxRegions);
      seeded++;
    }
    return seeded;
  }

  function sanitizeSeedRegion(input) {
    return input && typeof input === 'object' &&
      typeof input.dimension === 'string' && DIMENSION.test(input.dimension) &&
      Number.isSafeInteger(input.chunkX) && Number.isSafeInteger(input.chunkZ) &&
      Math.abs(input.chunkX) <= 2000000 && Math.abs(input.chunkZ) <= 2000000
      ? { dimension: input.dimension, chunkX: input.chunkX, chunkZ: input.chunkZ } : null;
  }

  function clearSession() {
    current = null;
    players.clear();
    entities.clear();
    events.length = 0;
    eventTimes.clear();
    discoveries.length = 0;
  }

  return { observe, recordEvent, snapshot, takeDiscoveries, seedRegions, clearSession };
}

module.exports = { createWorldModel, regionFor, regionKey, boundedCounts };
