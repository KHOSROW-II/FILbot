'use strict';

const NAME = /^[a-z][a-z0-9_]{1,63}$/u;

function toolName(item) {
  const definition = item && item.function ? item.function : item;
  return definition && typeof definition.name === 'string' && NAME.test(definition.name)
    ? definition.name : null;
}

function createToolControls({ tools = [], enabledByDefault = true } = {}) {
  if (!Array.isArray(tools) || typeof enabledByDefault !== 'boolean') {
    throw new TypeError('Invalid tool control configuration');
  }
  const enabled = new Map();
  for (const item of tools) {
    const name = toolName(item);
    if (!name || enabled.has(name)) throw new TypeError('Tool catalogue contains an invalid or duplicate name');
    enabled.set(name, enabledByDefault);
  }

  function isKnown(name) { return typeof name === 'string' && enabled.has(name); }
  function isEnabled(name) { return isKnown(name) && enabled.get(name) === true; }
  function setEnabled(name, value) {
    if (!isKnown(name) || typeof value !== 'boolean') return false;
    enabled.set(name, value);
    return true;
  }
  function setAll(value) {
    if (typeof value !== 'boolean') return false;
    for (const name of enabled.keys()) enabled.set(name, value);
    return true;
  }
  function filterDefinitions(definitions) {
    if (!Array.isArray(definitions)) return [];
    return definitions.filter(item => {
      const name = toolName(item);
      return name && isEnabled(name);
    });
  }
  function snapshot() {
    return [...enabled.entries()].map(([name, value]) => ({ name, enabled: value }));
  }
  return { isKnown, isEnabled, setEnabled, setAll, filterDefinitions, snapshot };
}

module.exports = { createToolControls, toolName };
