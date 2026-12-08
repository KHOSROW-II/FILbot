'use strict';

const DEFAULT_RADIUS = 24;
const DEFAULT_LIMIT = 12;

function getNearbyEntityRows(bot, options = {}) {
  const radius = Number.isFinite(options.radius) && options.radius >= 1 && options.radius <= 128
    ? options.radius : DEFAULT_RADIUS;
  const limit = Number.isInteger(options.limit) && options.limit >= 1 && options.limit <= 64
    ? options.limit : DEFAULT_LIMIT;
  const ownId = bot && bot.entity && bot.entity.id;
  const origin = bot && bot.entity && bot.entity.position;
  if (!origin || ![origin.x, origin.y, origin.z].every(Number.isFinite) || !bot.entities) {
    return { rows: [], total: 0, radius };
  }
  const nearby = Object.values(bot.entities)
    .filter(entity => entity && entity.id !== ownId && entity.position &&
      [entity.position.x, entity.position.y, entity.position.z].every(Number.isFinite))
    .map(entity => {
      const p = entity.position;
      const dx = p.x - origin.x, dy = p.y - origin.y, dz = p.z - origin.z;
      const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const name = entity.username || entity.name || entity.type || 'entity';
      return { distance, text: ` • [${entity.type || 'entity'}] ${name} (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})` };
    })
    .filter(entity => entity.distance <= radius)
    .sort((a, b) => a.distance - b.distance);
  return { rows: nearby.slice(0, limit), total: nearby.length, radius };
}

module.exports = { getNearbyEntityRows, DEFAULT_RADIUS, DEFAULT_LIMIT };
