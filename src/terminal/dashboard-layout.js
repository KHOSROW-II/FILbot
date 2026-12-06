'use strict';

function computeDashboardLayout(rawWidth, rawHeight) {
  const width = Math.max(1, Math.floor(Number(rawWidth) || 1));
  const height = Math.max(1, Math.floor(Number(rawHeight) || 1));
  const inputHeight = Math.min(3, height);
  const inputTop = height - inputHeight;
  // Leave one completely unused row between the dashboard and command input.
  const workHeight = Math.max(0, inputTop - (inputTop > 0 ? 1 : 0));
  const result = {
    chat: { left: 0, top: 0, width, height: 1 },
    status: { left: 0, top: 0, width, height: 1 },
    logs: { left: 0, top: 0, width, height: 1 },
    divider: { left: 0, top: 0, width: 1, height: 1 },
    input: { left: 0, top: inputTop, width, height: inputHeight },
    visibility: { chat: false, status: false, logs: false, divider: false }
  };

  if (workHeight < 1) return result;

  if (width >= 60 && workHeight >= 10) {
    const leftWidth = Math.floor((width - 1) / 2);
    const dividerLeft = leftWidth;
    const rightLeft = dividerLeft + 1;
    const rightWidth = width - rightLeft;
    const usableRightHeight = workHeight - 1;
    const statusHeight = Math.max(1, Math.min(usableRightHeight - 1,
      Math.floor(usableRightHeight * 0.55)));
    const logTop = statusHeight + 1;
    const logHeight = workHeight - logTop;

    // Blessed draws the right border in the final column of the box. Make
    // its right-border cell dividerLeft - 2, leaving dividerLeft - 1 blank;
    // the dedicated divider remains at dividerLeft and never moves.
    const chatRightBorder = dividerLeft - 2;
    const chatWidth = chatRightBorder + 1;
    result.chat = { left: 0, top: 0, width: Math.max(1, chatWidth), height: workHeight };
    result.divider = { left: dividerLeft, top: 0, width: 1, height: workHeight };
    result.status = { left: rightLeft, top: 0, width: rightWidth, height: statusHeight };
    result.logs = { left: rightLeft, top: logTop, width: rightWidth, height: logHeight };
    result.visibility = { chat: true, status: true, logs: true, divider: true };
  } else {
    // Narrow terminals stack the panels. Below three available rows, show
    // only chat rather than drawing zero-height/overlapping status and log boxes.
    if (workHeight < 3) {
      result.chat = { left: 0, top: 0, width, height: workHeight };
      result.visibility.chat = true;
    } else {
      const gaps = workHeight >= 5 ? 2 : 0;
      const contentHeight = workHeight - gaps;
      const base = Math.floor(contentHeight / 3);
      const extra = contentHeight % 3;
      const heights = [base, base, base];
      for (let i = 0; i < extra; i += 1) heights[i] += 1;
      let top = 0;
      const panes = [];
      for (let i = 0; i < 3; i += 1) {
        panes.push({ left: 0, top, width, height: heights[i] });
        top += heights[i] + (i < 2 && gaps ? 1 : 0);
      }
      [result.chat, result.status, result.logs] = panes;
      result.visibility.chat = true;
      result.visibility.status = true;
      result.visibility.logs = true;
    }
  }

  return result;
}

module.exports = { computeDashboardLayout };
