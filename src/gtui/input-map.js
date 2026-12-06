'use strict';

const MOVEMENT_KEYS = Object.freeze({
  w: 'forward',
  s: 'back',
  a: 'left',
  d: 'right',
  r: 'sprint',
  f: 'sneak',
  space: 'jump'
});

function normalizeKeyName(ch, key = {}) {
  const typed = typeof ch === 'string' ? ch.toLowerCase() : '';
  if (/^[wasdxrf]$/.test(typed)) return typed;
  const named = key && typeof key.name === 'string' ? key.name.toLowerCase() : '';
  return named || typed;
}

function mapMovementKey(name) {
  return MOVEMENT_KEYS[String(name || '').toLowerCase()] || null;
}

// Terminal arrows are opposite to the current Mineflayer-facing camera convention.
function cameraYawDelta(name, step = 0.075) {
  if (name === 'left') return Math.abs(step);
  if (name === 'right') return -Math.abs(step);
  return 0;
}

module.exports = { MOVEMENT_KEYS, normalizeKeyName, mapMovementKey, cameraYawDelta };
