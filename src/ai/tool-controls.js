'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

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
  ownerOnlyTools = DEFAULT_OWNER_ONLY_TOOLS,
  filePath = null
} = {}) {
  if (!Array.isArray(tools) || typeof enabledByDefault !== 'boolean' ||
      !Array.isArray(ownerOnlyTools) ||
      ownerOnlyTools.some(name => typeof name !== 'string' || !NAME.test(name))) {
    throw new TypeError('Invalid tool control configuration');
  }
  if (filePath !== null && (typeof filePath !== 'string' || !filePath.trim() || filePath.length > 2048)) {
    throw new TypeError('Invalid tool-control persistence path');
  }
  const persistencePath = filePath === null ? null : path.resolve(filePath);
  const enabled = new Map();
  const access = new Map();
  const ownerOnly = new Set(ownerOnlyTools);
  for (const item of tools) {
    const name = toolName(item);
    if (!name || enabled.has(name)) throw new TypeError('Tool catalogue contains an invalid or duplicate name');
    enabled.set(name, enabledByDefault);
    access.set(name, ownerOnly.has(name) ? 'owner_only' : 'public');
  }

  if (persistencePath) {
    try {
      const stat = fs.lstatSync(persistencePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) {
        throw new Error('Persisted tool-control file is not a safe regular file');
      }
      const descriptor = fs.openSync(persistencePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      let persisted;
      try { persisted = JSON.parse(fs.readFileSync(descriptor, 'utf8')); }
      finally { fs.closeSync(descriptor); }
      if (persisted && persisted.schemaVersion === 1 && Array.isArray(persisted.tools)) {
        for (const item of persisted.tools) {
          if (!item || typeof item.name !== 'string' || !enabled.has(item.name)) continue;
          if (typeof item.enabled === 'boolean') enabled.set(item.name, item.enabled);
          if (ACCESS_MODES.includes(item.access)) access.set(item.name, item.access);
        }
      }
    } catch (error) {
      if (!error || error.code !== 'ENOENT') {
        // Invalid persisted state must not prevent a bot from starting.
      }
    }
  }

  function isKnown(name) { return typeof name === 'string' && enabled.has(name); }
  function isEnabled(name) { return isKnown(name) && enabled.get(name) === true; }
  function getAccess(name) { return isKnown(name) ? access.get(name) : null; }
  function isAllowed(name, { isOwner = false } = {}) {
    if (!isEnabled(name)) return false;
    return access.get(name) === 'public' || isOwner === true;
  }
  function snapshot() {
    return [...enabled.entries()].map(([name, value]) => ({
      name,
      enabled: value,
      access: access.get(name)
    }));
  }
  function persist() {
    if (!persistencePath) return;
    const directory = path.dirname(persistencePath);
    const temporary = persistencePath + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    let descriptor = null;
    try {
      descriptor = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(descriptor, JSON.stringify({ schemaVersion: 1, tools: snapshot() }, null, 2) + '\n', 'utf8');
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = null;
      fs.renameSync(temporary, persistencePath);
      try { fs.chmodSync(persistencePath, 0o600); } catch (_) {}
    } catch (error) {
      if (descriptor !== null) try { fs.closeSync(descriptor); } catch (_) {}
      try { fs.unlinkSync(temporary); } catch (_) {}
      throw error;
    }
  }
  function setEnabled(name, value) {
    if (!isKnown(name) || typeof value !== 'boolean') return false;
    const previous = enabled.get(name);
    enabled.set(name, value);
    try { persist(); }
    catch (error) { enabled.set(name, previous); throw error; }
    return true;
  }
  function setAccess(name, value) {
    if (!isKnown(name) || !ACCESS_MODES.includes(value)) return false;
    const previous = access.get(name);
    access.set(name, value);
    try { persist(); }
    catch (error) { access.set(name, previous); throw error; }
    return true;
  }
  function setAll(value) {
    if (typeof value !== 'boolean') return false;
    const previous = [...enabled.entries()];
    for (const name of enabled.keys()) enabled.set(name, value);
    try { persist(); }
    catch (error) {
      for (const [name, wasEnabled] of previous) enabled.set(name, wasEnabled);
      throw error;
    }
    return true;
  }
  function filterDefinitions(definitions, { isOwner = false } = {}) {
    if (!Array.isArray(definitions)) return [];
    return definitions.filter(item => {
      const name = toolName(item);
      return name && isAllowed(name, { isOwner });
    });
  }
  return { isKnown, isEnabled, getAccess, isAllowed, setEnabled, setAccess, setAll, filterDefinitions, snapshot };
}

module.exports = { createToolControls, toolName, ACCESS_MODES, DEFAULT_OWNER_ONLY_TOOLS };
