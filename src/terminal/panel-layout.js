'use strict';

const { terminalWidth, wrapTerminalLine } = require('./text-layout');

function getPanelContentWidth(panel, fallbackWidth, safetyColumns = 1) {
  const fallback = Math.max(1, Math.floor(Number(fallbackWidth) || 1));
  if (!panel) return fallback;

  const boxWidth = Number(panel.width);
  const insets = Number(panel.iwidth);
  if (!Number.isFinite(boxWidth) || boxWidth <= 0 ||
      !Number.isFinite(insets) || insets < 0) {
    return fallback;
  }

  // Blessed's parser reserves one column when a scrollbar is active.
  const scrollbarColumns = panel.scrollbar ? 1 : 0;
  // Keep a guard column for terminals with different Unicode width tables.
  const available = Math.floor(
    boxWidth - insets - scrollbarColumns - Math.max(1, safetyColumns)
  );
  return Math.max(1, Math.min(fallback, available));
}

function getPanelVisibleRows(panel, fallbackHeight = 1) {
  const height = Number(panel && panel.height);
  const insets = Number(panel && panel.iheight);
  const outerHeight = Number.isFinite(height) && height > 0
    ? Math.floor(height)
    : Math.max(1, Math.floor(Number(fallbackHeight) || 1));
  const reservedRows = Number.isFinite(insets) && insets >= 0 ? insets : 0;
  return Math.max(1, outerHeight - reservedRows);
}

function wrapPanelLines(entries, panel, fallbackWidth, safetyColumns = 1) {
  const width = getPanelContentWidth(panel, fallbackWidth, safetyColumns);
  const measure = panel && typeof panel.strWidth === 'function'
    ? value => panel.strWidth(value)
    : terminalWidth;

  return entries.flatMap(entry =>
    wrapTerminalLine(String(entry ?? ''), width, measure)
  );
}

module.exports = { getPanelContentWidth, getPanelVisibleRows, wrapPanelLines };
