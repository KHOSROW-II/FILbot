'use strict';

const { graphemes, terminalWidth } = require('./text-layout');

const SGR_ONLY_PATTERN = /^\u001b\[[0-9;:]*m$/;
const UNSAFE_CSI_PATTERN = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const OSC_PATTERN = /\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;

function sanitizeChatAnsi(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, ' ')
    .replace(/[\n\t]/g, ' ')
    .split(/(\u001b\[[0-9;:]*m)/g)
    .map(part => {
      if (SGR_ONLY_PATTERN.test(part)) return part;
      return part
        .replace(UNSAFE_CSI_PATTERN, '')
        .replace(OSC_PATTERN, '')
        .replace(/\u001b/g, '')
        .replace(/[\u0000-\u001f\u007f]/g, '');
    })
    .join('');
}

function chatMessageToAnsi(message) {
  if (message && typeof message.toAnsi === 'function') {
    try {
      return sanitizeChatAnsi(message.toAnsi());
    } catch (_) {
      // A malformed component must not break the dashboard.
    }
  }

  let plain = '';
  try {
    plain = message && typeof message.toString === 'function'
      ? message.toString()
      : String(message ?? '');
  } catch (_) {
    plain = '[unrenderable server message]';
  }
  return sanitizeChatAnsi(plain);
}

function toFinglishAnsi(value, transliterate) {
  const convert = typeof transliterate === 'function' ? transliterate : text => text;
  return sanitizeChatAnsi(value)
    .split(/(\u001b\[[0-9;:]*m)/g)
    .map(part => SGR_ONLY_PATTERN.test(part) ? part : convert(part))
    .join('');
}

function wrapAnsiText(value, maxWidth, measure = terminalWidth) {
  const limit = Math.max(1, Math.floor(Number(maxWidth) || 1));
  const widthOf = typeof measure === 'function' ? measure : terminalWidth;
  const input = sanitizeChatAnsi(value);
  const tokens = input.match(/\u001b\[[0-9;:]*m|[^\u001b]+|\u001b/g) || [];

  const lines = [];
  let line = '';
  let lineWidth = 0;
  let activeSgr = [];

  const reset = '\u001b[0m';

  const flush = () => {
    if (activeSgr.length) line += reset;
    lines.push(line);
    line = activeSgr.join('');
    lineWidth = 0;
  };

  for (const token of tokens) {
    if (SGR_ONLY_PATTERN.test(token)) {
      line += token;
      const parameters = token.slice(2, -1).split(';');
      if (parameters.includes('0') || parameters[0] === '') activeSgr = [];
      if (parameters.some(value => value !== '' && value !== '0')) {
        activeSgr.push(token);
      }
      continue;
    }

    for (const glyph of graphemes(token)) {
      const glyphWidth = Math.max(0, widthOf(glyph));
      if (glyphWidth > 0 && lineWidth > 0 && lineWidth + glyphWidth > limit) {
        flush();
      }
      if (glyphWidth === 0 && lineWidth === 0 && /^\s+$/u.test(glyph)) continue;
      line += glyph;
      lineWidth += glyphWidth;
    }
  }

  if (activeSgr.length && line && !line.endsWith(reset)) line += reset;
  if (line || lines.length === 0) lines.push(line);
  return lines;
}

module.exports = {
  sanitizeChatAnsi,
  chatMessageToAnsi,
  toFinglishAnsi,
  wrapAnsiText
};
