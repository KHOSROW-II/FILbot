'use strict';

const NAME = /^[a-z][a-z0-9_]{1,63}$/u;
const ACCESS_MODES = Object.freeze(['owner_only', 'public']);
const DEFAULT_OWNER_ONLY_TOOLS = Object.freeze(['run_server_command']);

function toolName(item) {
  const definition = item && item.function ? item.function : item;
  return definition && typeof definition.name === 'string' && NAME.test(definition.name)
    ? definition.name : null;
}

function createToolControls({
  tools = [],
  enabledByDefault = true,
  ownerOnlyTools = DEFAULT_OWNER_ONLY_TOOLS
} = {}) {
  if (!Array.isArray(tools) || typeof enabledByDefault !== 'boolean' ||
      !Array.isArray(ownerOnlyTools) ||
      ownerOnlyTools.some(name => typeof name !== 'string' || !NAME.test(name))) {
    throw new TypeError('Invalid tool control configuration');
  }
  const enabled = new Map();
  const access = new Map();
  const ownerOnly = new Set(ownerOnlyTools);
  for (const item of tools) {
    const name = toolName(item);
    if (!name || enabled.has(name)) throw new TypeError('Tool catalogue contains an invalid or duplicate name');
    enabled.set(name, enabledByDefault);
    access.set(name, ownerOnly.has(name) ? 'owner_only' : 'public');
  }

  function isKnown(name) { return typeof name === 'string' && enabled.has(name); }
  function isEnabled(name) { return isKnown(name) && enabled.get(name) === true; }
  function getAccess(name) { return isKnown(name) ? access.get(name) : null; }
  function isAllowed(name, { isOwner = false } = {}) {
    if (!isEnabled(name)) return false;
    return access.get(name) === 'public' || isOwner === true;
  }
  function setEnabled(name, value) {
    if (!isKnown(name) || typeof value !== 'boolean') return false;
    enabled.set(name, value);
    return true;
  }
  function setAccess(name, value) {
    if (!isKnown(name) || !ACCESS_MODES.includes(value)) return false;
    access.set(name, value);
    return true;
  }
  function setAll(value) {
    if (typeof value !== 'boolean') return false;
    for (const name of enabled.keys()) enabled.set(name, value);
    return true;
  }
  function filterDefinitions(definitions, { isOwner = false } = {}) {
    if (!Array.isArray(definitions)) return [];
    return definitions.filter(item => {
      const name = toolName(item);
      return name && isAllowed(name, { isOwner });
    });
  }
  function snapshot() {
    return [...enabled.entries()].map(([name, value]) => ({
      name,
      enabled: value,
      access: access.get(name)
    }));
  }
  return { isKnown, isEnabled, getAccess, isAllowed, setEnabled, setAccess, setAll, filterDefinitions, snapshot };
}

module.exports = { createToolControls, toolName, ACCESS_MODES, DEFAULT_OWNER_ONLY_TOOLS };
