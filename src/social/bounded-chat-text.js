'use strict';

// Flatten only literal display text. No hover/click metadata, selector or
// translation arguments are interpreted as sender headers. Budgets apply
// before calling any potentially recursive component renderer.
function inspectChatText(component, { maxNodes = 256, maxDepth = 16, maxChars = 2048 } = {}) {
  let nodes = 0, chars = 0;
  const active = new Set(), parts = [];
  function visit(value, depth) {
    if (++nodes > maxNodes) throw Error('component_node_limit');
    if (depth > maxDepth) throw Error('component_depth_limit');
    if (typeof value === 'string') {
      chars += value.length; if (chars > maxChars) throw Error('formatted_text_too_long');
      parts.push(value); return;
    }
    if (!value || typeof value !== 'object') throw Error('invalid_component');
    if (active.has(value)) throw Error('invalid_component');
    active.add(value);
    if (Array.isArray(value)) {
      if (value.length > maxNodes) throw Error('component_node_limit');
      for (const item of value) visit(item, depth + 1);
    } else {
      if (Object.hasOwn(value, 'translate') || Object.hasOwn(value, 'selector') || Object.hasOwn(value, 'score') || Object.hasOwn(value, 'keybind')) throw Error('unsupported_component');
      if (Object.hasOwn(value, 'text')) visit(value.text, depth + 1);
      else if (!Object.hasOwn(value, 'extra')) throw Error('invalid_component');
      if (Object.hasOwn(value, 'extra')) visit(value.extra, depth + 1);
    }
    active.delete(value);
  }
  try { visit(component, 0); return { text: parts.join(''), reason: null, nodeCount: nodes }; }
  catch (error) {
    const reasons = ['component_node_limit', 'component_depth_limit', 'formatted_text_too_long', 'invalid_component', 'unsupported_component'];
    return { text: null, reason: reasons.includes(error.message) ? error.message : 'invalid_component', nodeCount: Math.min(nodes, maxNodes + 1) };
  }
}
function boundedChatText(component, options) { return inspectChatText(component, options).text; }
module.exports = { boundedChatText, inspectChatText };
