'use strict';

const STATES = new Set(['login', 'configuration', 'play']);

function plainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function containerFields(type, types = {}, seen = new Set(), depth = 0) {
  if (depth > 8 || type === undefined || type === null) return [];
  if (typeof type === 'string') {
    if (seen.has(type) || !Object.hasOwn(types, type)) return [];
    const next = new Set(seen);
    next.add(type);
    return containerFields(types[type], types, next, depth + 1);
  }
  if (Array.isArray(type)) {
    if (type[0] !== 'container' || !Array.isArray(type[1])) return [];
    return type[1].filter(field => plainObject(field) && typeof field.name === 'string')
      .slice(0, 64)
      .map(field => ({
        name: field.name.replace(/\?$/u, ''),
        optional: field.name.endsWith('?') || (Array.isArray(field.type) && field.type[0] === 'option'),
        type: describeType(field.type)
      }));
  }
  if (plainObject(type)) {
    return Object.entries(type).slice(0, 64).map(([name, value]) => ({
      name: name.replace(/\?$/u, ''),
      optional: name.endsWith('?'),
      type: describeType(value)
    }));
  }
  return [];
}

function describeType(type) {
  if (typeof type === 'string') return type;
  if (Array.isArray(type)) {
    const name = String(type[0] || 'complex');
    return name;
  }
  if (plainObject(type)) return 'container';
  return 'unknown';
}

function getProtocolPacketCatalog(mcData, state) {
  const stage = String(state || '').trim().toLowerCase();
  if (!STATES.has(stage)) throw new TypeError('Packet catalog state must be login, configuration or play');
  const protocol = mcData && mcData.protocol;
  const direction = protocol && protocol[stage] && protocol[stage].toServer;
  const types = direction && direction.types;
  if (!plainObject(types)) {
    return { state: stage, version: mcData && mcData.version ? mcData.version.minecraftVersion : null, packets: [] };
  }

  const packetType = types.packet;
  let fields = null;
  if (Array.isArray(packetType) && packetType[0] === 'container' && Array.isArray(packetType[1])) {
    fields = packetType[1];
  } else if (plainObject(packetType)) {
    fields = Object.entries(packetType).map(([name, type]) => ({ name, type }));
  }
  const params = Array.isArray(fields)
    ? fields.find(field => field && field.name === 'params')
    : null;
  const switchType = params && params.type;
  const variants = Array.isArray(switchType) && switchType[0] === 'switch' &&
    plainObject(switchType[1]) && plainObject(switchType[1].fields)
    ? switchType[1].fields : null;
  if (!variants) {
    return { state: stage, version: mcData && mcData.version ? mcData.version.minecraftVersion : null, packets: [] };
  }

  const packets = Object.entries(variants)
    .filter(([name]) => /^[a-z][a-z0-9_]{0,63}$/u.test(name) &&
      !['handshake', 'login_start', 'encryption_begin'].includes(name))
    .slice(0, 512)
    .map(([name, definition]) => ({
      name,
      fields: containerFields(definition, types)
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    state: stage,
    version: mcData && mcData.version ? mcData.version.minecraftVersion : null,
    packets
  };
}

module.exports = { STATES, containerFields, describeType, getProtocolPacketCatalog };
