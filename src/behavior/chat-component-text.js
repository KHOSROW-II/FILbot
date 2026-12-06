'use strict';

function flattenChatComponentText(component) {
  const output = [];

  function visit(value) {
    if (value === null || value === undefined) return;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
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

  visit(component);
  return output.join('').replace(/\\s+/gu, ' ').trim();
}

module.exports = { flattenChatComponentText };
