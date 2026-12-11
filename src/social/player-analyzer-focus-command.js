'use strict';

function parsePlayerAnalyzerFocusCommand(raw) {
  if (typeof raw !== 'string' || raw.length > 128) return null;
  const text = raw.trim().replace(/\\s+/gu, ' ');
  const match = /^(?:\\.?player\\s+analyzer|\\.?player-analyzer)\\s+(?:full\\s+focus|full-focus)(?:\\s+(on|off|status))?$/iu.exec(text);
  if (!match) return null;
  return { action: String(match[1] || 'status').toLowerCase() };
}

module.exports = { parsePlayerAnalyzerFocusCommand };
