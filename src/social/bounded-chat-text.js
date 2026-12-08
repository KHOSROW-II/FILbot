'use strict';

// Flatten literal display text with strict node/depth/character budgets.
// Only the vanilla public-chat translation is interpreted; arbitrary
// translations, selectors, scores, keybinds and interactive metadata are not.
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
  function visit(value, depth) {
    if (++nodes > maxNodes) throw Error('component_node_limit');
    if (depth > maxDepth) throw Error('component_depth_limit');
    if (typeof value === 'string') {
      if (value.length > maxChars) throw Error('formatted_text_too_long');
      return value;
    }
    if (!value || typeof value !== 'object') throw Error('invalid_component');
    if (active.has(value)) throw Error('invalid_component');
    active.add(value);
    let output = '';
    if (Array.isArray(value)) {
      if (value.length > maxNodes) throw Error('component_node_limit');
      output = join(value.map(item => visit(item, depth + 1)));
    } else if (Object.hasOwn(value, 'translate')) {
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
      if (Object.hasOwn(value, 'extra')) output = join([output, visit(value.extra, depth + 1)]);
    } else {
      if (Object.hasOwn(value, 'selector') || Object.hasOwn(value, 'score') || Object.hasOwn(value, 'keybind')) throw Error('unsupported_component');
      if (Object.hasOwn(value, 'text')) output = visit(value.text, depth + 1);
      else if (!Object.hasOwn(value, 'extra')) throw Error('invalid_component');
      if (Object.hasOwn(value, 'extra')) output = join([output, visit(value.extra, depth + 1)]);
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
