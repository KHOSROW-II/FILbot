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

module.exports = { isCtrlCKey };
