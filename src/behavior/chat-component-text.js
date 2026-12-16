'use strict';

const MAX_SERIALIZED_COMPONENT_BYTES = 64 * 1024;

function parseSerializedComponent(value) {
  if (typeof value !== 'string' || value.length > MAX_SERIALIZED_COMPONENT_BYTES) return null;
  const text = value.trim();
  if (!text || (text[0] !== '{' && text[0] !== '[')) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function flattenChatComponentText(component) {
  const output = [];

  function visit(value, allowSerializedComponent = false) {
    if (value === null || value === undefined) return;
    if (typeof value === 'string') {
      if (allowSerializedComponent) {
        const parsed = parseSerializedComponent(value);
        if (parsed) {
          visit(parsed);
          return;
        }
      }
      output.push(value);
      return;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      output.push(String(value));
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (typeof value !== 'object') return;

    // Mineflayer protocol chat components may arrive as typed NBT wrappers.
    if (typeof value.type === 'string' && Object.prototype.hasOwnProperty.call(value, 'value')) {
      visit(value.value);
      return;
    }

    if (Object.prototype.hasOwnProperty.call(value, 'text')) {
      visit(value.text);
      if (Object.prototype.hasOwnProperty.call(value, 'extra')) visit(value.extra);
      return;
    }

    if (Object.prototype.hasOwnProperty.call(value, 'translate')) {
      visit(value.fallback || value.translate);
      if (Object.prototype.hasOwnProperty.call(value, 'with')) visit(value.with);
      if (Object.prototype.hasOwnProperty.call(value, 'extra')) visit(value.extra);
      return;
    }

    if (Object.prototype.hasOwnProperty.call(value, 'extra')) {
      visit(value.extra);
      return;
    }
    if (Object.prototype.hasOwnProperty.call(value, 'value')) visit(value.value);
  }

  // Kick reasons are sometimes delivered as JSON text rather than an already
  // decoded chat component. Decode only that outer serialized representation.
  visit(component, typeof component === 'string');
  return output.join('').replace(/\\s+/gu, ' ').trim();
}

module.exports = { flattenChatComponentText };
