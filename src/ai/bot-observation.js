'use strict';

const { createFollowObservation } = require('./follow-advisor');

function bounded(value, maximum) {
  return Number.isFinite(value) && value >= 0 ? Math.min(value, maximum) : null;
}

// Callers supply pre-aggregated inventory counts, not raw item names, NBT,
// messages, player names, coordinates, or authentication state. This is a
// data contract for future advisors; it has no bot or provider side effects.
function createBotObservation(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Observation input must be an object');
  const inventory = input.inventory && typeof input.inventory === 'object' ? input.inventory : {};
  return {
    version: 1,
    connected: input.connected === true,
    spawned: input.spawned === true,
    gameMode: ['survival', 'creative', 'adventure', 'spectator'].includes(input.gameMode) ? input.gameMode : null,
    health: bounded(input.health, 20),
    food: bounded(input.food, 20),
    inventory: {
      blocks: bounded(inventory.blocks, 2304),
      tools: bounded(inventory.tools, 2304),
      food: bounded(inventory.food, 2304)
    },
    follow: createFollowObservation(input.follow && typeof input.follow === 'object' && !Array.isArray(input.follow) ? input.follow : {})
  };
}

module.exports = { createBotObservation };
