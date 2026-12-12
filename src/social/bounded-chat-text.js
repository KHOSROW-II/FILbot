'use strict';

// Flatten literal display text with strict node/depth/character budgets.
// Vanilla public-chat translations and protocol-typed NBT wrappers are supported;
// arbitrary translations, selectors, scores, keybinds and interactive metadata are not.
function inspectChatText(component, { maxNodes = 256, maxDepth = 16, maxChars = 2048 } = {}) {
  let nodes = 0;
  const active = new Set();
  function join(parts) {
    let length = 0;
    for (const part of parts) {
      length += part.length;
      if (length > maxChars) throw Error('formatted_text_too_long');
    }
    return parts.join('');
  }
  function isTypedValue(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
      typeof value.type === 'string' && Object.hasOwn(value, 'value'));
  }
  function hasArrayPayload(value) {
    let wrappers = 0;
    while (isTypedValue(value)) {
      if (++wrappers > maxDepth + 1) return false;
      value = value.value;
    }
    return Array.isArray(value);
  }
  function visit(value, depth) {
    if (++nodes > maxNodes) throw Error('component_node_limit');
    if (depth > maxDepth) throw Error('component_depth_limit');
    if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) {
      const text = String(value);
      if (text.length > maxChars) throw Error('formatted_text_too_long');
      return text;
    }
    if (!value || typeof value !== 'object') throw Error('invalid_component');
    if (active.has(value)) throw Error('invalid_component');
    active.add(value);
    let output = '';
    if (isTypedValue(value)) {
      // Mineflayer can expose protocol chat JSON as typed NBT nodes
      // (compound/list/string). Unwrap through this same bounded visitor so
      // wrapper depth, node count, and cycles remain subject to the limits.
      output = visit(value.value, depth + 1);
    } else if (Array.isArray(value)) {
      if (value.length > maxNodes) throw Error('component_node_limit');
      output = join(value.map(item => visit(item, depth + 1)));
    } else if (Object.hasOwn(value, 'translate') && typeof value.translate === 'string') {
      // System-chat relays on supported servers can preserve vanilla's
      // chat.type.text component instead of flattening it to a literal string.
      // Synthesize the vanilla sender header so the roster-bound parser below
      // can still verify the sender against the live player list.
      if (value.translate !== 'chat.type.text' || !Array.isArray(value.with) || value.with.length !== 2) {
        throw Error('unsupported_component');
      }
      const sender = visit(value.with[0], depth + 1);
      const message = visit(value.with[1], depth + 1);
      output = join(['<', sender, '> ', message]);
    } else {
      // Match Prismarine-chat's literal-text variants: numeric text and the
      // legacy empty-string key are valid component payloads. An unusable
      // text value may coexist with a valid extra array, so ignore the value
      // rather than rejecting the entire component.
      const literal = typeof value.text === 'string' || (typeof value.text === 'number' && Number.isFinite(value.text)) ||
        isTypedValue(value.text)
        ? value.text
        : typeof value[''] === 'string' || (typeof value[''] === 'number' && Number.isFinite(value[''])) ||
          isTypedValue(value[''])
          ? value[''] : null;
      if (literal !== null) output = visit(literal, depth + 1);
      if (Object.hasOwn(value, 'selector') || Object.hasOwn(value, 'score') || Object.hasOwn(value, 'keybind')) {
        if (literal === null && !hasArrayPayload(value.extra)) throw Error('unsupported_component');
      }
      if (Object.hasOwn(value, 'extra')) {
        if (!hasArrayPayload(value.extra)) throw Error('invalid_component');
        output = join([output, visit(value.extra, depth + 1)]);
      } else if (literal === null) {
        throw Error('invalid_component');
      }
    }
    active.delete(value);
    return output;
  }
  try {
    const text = visit(component, 0);
    return { text, reason: null, nodeCount: nodes };
  } catch (error) {
    const reasons = ['component_node_limit', 'component_depth_limit', 'formatted_text_too_long', 'invalid_component', 'unsupported_component'];
    return { text: null, reason: reasons.includes(error.message) ? error.message : 'invalid_component', nodeCount: Math.min(nodes, maxNodes + 1) };
  }
}
function boundedChatText(component, options) { return inspectChatText(component, options).text; }
module.exports = { boundedChatText, inspectChatText };
