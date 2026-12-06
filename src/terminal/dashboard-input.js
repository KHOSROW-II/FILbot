'use strict';

function isCtrlCKey(ch, key = {}) {
  const name = String(key.name || '').toLowerCase();
  const full = String(key.full || '').toLowerCase();
  const sequence = String(key.sequence || '');
  return ch === '\u0003' ||
    sequence === '\u0003' ||
    (Boolean(key.ctrl) && name === 'c') ||
    name === 'c-c' || name === 'ctrl-c' ||
    full === 'c-c' || full === 'ctrl-c';
}

function getPanelViewportOptions() {
  return {
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    noOverflow: true,
    scrollable: false,
    keys: false,
    mouse: false,
    wrap: false,
    tags: false
  };
}

module.exports = { isCtrlCKey, getPanelViewportOptions };
