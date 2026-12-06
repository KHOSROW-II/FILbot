'use strict';

const segmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;

function isWideCodePoint(code) {
  return code >= 0x1100 && (
    code <= 0x115f || code === 0x2329 || code === 0x232a ||
    (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe19) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  );
}

function graphemes(value) {
  const input = String(value);
  return segmenter
    ? Array.from(segmenter.segment(input), part => part.segment)
    : Array.from(input);
}

function graphemeWidth(grapheme) {
  let width = 0;
  for (const character of grapheme) {
    const code = character.codePointAt(0);
    if (code === 0x200c || code === 0x200d ||
        (code >= 0xfe00 && code <= 0xfe0f) ||
        (code >= 0x0300 && code <= 0x036f) ||
        (code >= 0x064b && code <= 0x065f) ||
        (code >= 0x0610 && code <= 0x061a) ||
        (code >= 0x06d6 && code <= 0x06ed) ||
        code < 0x20 || (code >= 0x7f && code < 0xa0)) continue;
    width = Math.max(width, isWideCodePoint(code) ? 2 : 1);
  }
  return width;
}

function terminalWidth(value) {
  return graphemes(value).reduce((total, part) => total + graphemeWidth(part), 0);
}

function wrapTerminalLine(value, maxWidth, measure = terminalWidth) {
  const limit = Math.max(1, Math.floor(Number(maxWidth) || 1));
  const parts = String(value).match(/\s+|\S+/gu) || [];
  const lines = [];
  let line = '';
  let lineWidth = 0;

  const flush = () => {
    lines.push(line.replace(/\s+$/u, ''));
    line = '';
    lineWidth = 0;
  };

  for (const part of parts) {
    if (/^\s+$/u.test(part)) {
      if (!line) continue;
      const spaceWidth = Math.max(0, measure(part));
      if (lineWidth + spaceWidth <= limit) {
        line += part;
        lineWidth += spaceWidth;
      } else {
        flush();
      }
      continue;
    }

    for (const item of graphemes(part)) {
      const itemWidth = Math.max(0, measure(item));
      if (lineWidth > 0 && lineWidth + itemWidth > limit) flush();
      line += item;
      lineWidth += itemWidth;
      if (lineWidth >= limit) flush();
    }
  }

  if (line || lines.length === 0) lines.push(line.replace(/\s+$/u, ''));
  return lines;
}

module.exports = { graphemes, graphemeWidth, terminalWidth, wrapTerminalLine };
