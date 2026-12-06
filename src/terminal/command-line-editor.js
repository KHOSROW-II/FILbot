'use strict';

let graphemeSegmenter = null;

function splitGraphemes(value) {
  const text = String(value ?? '');
  if (typeof Intl.Segmenter === 'function') {
    if (!graphemeSegmenter) {
      graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    }
    return Array.from(graphemeSegmenter.segment(text), item => item.segment);
  }
  return Array.from(text);
}

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

class CommandLineEditor {
  constructor(options = {}) {
    this.history = Array.isArray(options.history) ? options.history : [];
    this.setInputValue = typeof options.setInputValue === 'function'
      ? options.setInputValue : () => {};
    this.render = typeof options.render === 'function' ? options.render : () => {};
    this.updateCursor = typeof options.updateCursor === 'function' ? options.updateCursor : () => {};
    this.maxHistory = Number.isInteger(options.maxHistory) && options.maxHistory > 0
      ? options.maxHistory : 100;

    this.value = '';
    this.cursor = 0;
    this.historyIndex = this.history.length;
    this.draftValue = '';
    this.draftCursor = 0;
  }

  getValue() {
    return this.value;
  }

  getTextAfterCursor() {
    return splitGraphemes(this.value).slice(this.cursor).join('');
  }

  refreshCursor() {
    this.updateCursor(this.getTextAfterCursor());
  }

  _publish() {
    this.setInputValue(this.value);
    this.render();
    this.refreshCursor();
  }

  setValue(value, cursor = null) {
    this.value = String(value ?? '').replace(/[\r\n]/g, '');
    const length = splitGraphemes(this.value).length;
    this.cursor = cursor === null ? length : clamp(Math.trunc(cursor), 0, length);
    this._publish();
    return this.value;
  }

  clear() {
    this.setValue('');
    this.resetHistoryPointer();
  }

  record(command) {
    const value = String(command ?? '');
    if (!value) return;
    this.history.push(value);
    if (this.history.length > this.maxHistory) {
      this.history.splice(0, this.history.length - this.maxHistory);
    }
    this.resetHistoryPointer();
  }

  clearHistory() {
    this.history.length = 0;
    this.resetHistoryPointer();
  }

  resetHistoryPointer() {
    this.historyIndex = this.history.length;
    this.draftValue = this.value;
    this.draftCursor = this.cursor;
  }

  _replace(nextParts, cursor) {
    this.value = nextParts.join('');
    this.cursor = clamp(cursor, 0, nextParts.length);
    this._publish();
  }

  _moveCursor(next) {
    const parts = splitGraphemes(this.value);
    const cursor = clamp(next, 0, parts.length);
    if (cursor === this.cursor) return;
    this.cursor = cursor;
    this.render();
    this.refreshCursor();
  }

  _browseHistory(direction) {
    if (!this.history.length) return;
    if (direction < 0) {
      if (this.historyIndex === this.history.length) {
        this.draftValue = this.value;
        this.draftCursor = this.cursor;
      }
      if (this.historyIndex > 0) {
        this.historyIndex -= 1;
        this.setValue(this.history[this.historyIndex]);
      }
      return;
    }

    if (this.historyIndex >= this.history.length) return;
    this.historyIndex += 1;
    if (this.historyIndex === this.history.length) {
      this.setValue(this.draftValue, this.draftCursor);
    } else {
      this.setValue(this.history[this.historyIndex]);
    }
  }

  _insert(text) {
    const inserted = splitGraphemes(text);
    if (!inserted.length) return;
    const parts = splitGraphemes(this.value);
    parts.splice(this.cursor, 0, ...inserted);
    this._replace(parts, this.cursor + inserted.length);
  }

  _backspace() {
    if (this.cursor <= 0) return;
    const parts = splitGraphemes(this.value);
    parts.splice(this.cursor - 1, 1);
    this._replace(parts, this.cursor - 1);
  }

  _delete() {
    const parts = splitGraphemes(this.value);
    if (this.cursor >= parts.length) return;
    parts.splice(this.cursor, 1);
    this._replace(parts, this.cursor);
  }

  _deleteToStart() {
    const parts = splitGraphemes(this.value);
    if (this.cursor === 0) return;
    parts.splice(0, this.cursor);
    this._replace(parts, 0);
  }

  _deleteToEnd() {
    const parts = splitGraphemes(this.value);
    if (this.cursor >= parts.length) return;
    parts.splice(this.cursor);
    this._replace(parts, this.cursor);
  }

  handle(ch, key = {}) {
    const name = String(key.name || '').toLowerCase();

    if (name === 'left') {
      this._moveCursor(this.cursor - 1);
      return true;
    }
    if (name === 'right') {
      this._moveCursor(this.cursor + 1);
      return true;
    }
    if (name === 'home' || (key.ctrl && name === 'a')) {
      this._moveCursor(0);
      return true;
    }
    if (name === 'end' || (key.ctrl && name === 'e')) {
      this._moveCursor(splitGraphemes(this.value).length);
      return true;
    }
    if (name === 'up') {
      this._browseHistory(-1);
      return true;
    }
    if (name === 'down') {
      this._browseHistory(1);
      return true;
    }
    if (name === 'backspace') {
      this._backspace();
      return true;
    }
    if (name === 'delete' || name === 'delete2') {
      this._delete();
      return true;
    }
    if (key.ctrl && name === 'u') {
      this._deleteToStart();
      return true;
    }
    if (key.ctrl && name === 'k') {
      this._deleteToEnd();
      return true;
    }

    const text = typeof ch === 'string' ? ch : '';
    if (!key.ctrl && !key.meta && !key.alt && text &&
        !/[\x00-\x1f\x7f]/.test(text)) {
      this._insert(text);
      return true;
    }

    return false;
  }
}

module.exports = { CommandLineEditor, splitGraphemes };
