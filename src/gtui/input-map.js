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

module.exports = { MOVEMENT_KEYS, normalizeKeyName, mapMovementKey };
