'use strict';

class TerminalInputParser {
  constructor(options = {}) {
    this.onKey = typeof options.onKey === 'function' ? options.onKey : () => {};
    this.onProtocol = typeof options.onProtocol === 'function' ? options.onProtocol : () => {};
    this.onCellSize = typeof options.onCellSize === 'function' ? options.onCellSize : () => {};
    this.onEscape = typeof options.onEscape === 'function' ? options.onEscape : () => {};
    this.escapeTimeoutMs = Number.isInteger(options.escapeTimeoutMs)
      ? Math.max(10, Math.min(150, options.escapeTimeoutMs)) : 35;
    this.buffer = '';
    this.escapeTimer = null;
  }

  push(chunk) {
    this.buffer += String(chunk || '');
    this._drain();
  }

  _emit(key, event = 'press', protocol = false, extra = {}) {
    this.onKey({ key, event, protocol, ...extra });
  }

  _drain() {
    while (this.buffer.length) {
      if (this.buffer[0] !== '\x1b') {
        const first = Array.from(this.buffer)[0];
        this.buffer = this.buffer.slice(first.length);
        if (first === '\x03') this._emit('c', 'press', false, { ctrl: true });
        else if (first === '\r' || first === '\n' || first === '\t') {
          // No text editor/input field runs inside the live world viewer.
        } else if (first === ' ') this._emit('space');
        else if (first >= ' ' && first !== '\x7f') this._emit(first.toLowerCase());
        continue;
      }

      if (this.buffer.length === 1) {
        this._armEscapeTimer();
        return;
      }

      if (this.buffer[1] !== '[') {
        this._consumeEscape();
        continue;
      }

      const finalIndex = this._findCsiFinal();
      if (finalIndex < 0) return;
      const sequence = this.buffer.slice(0, finalIndex + 1);
      this.buffer = this.buffer.slice(finalIndex + 1);
      if (this.escapeTimer) clearTimeout(this.escapeTimer);
      this.escapeTimer = null;
      this._parseCsi(sequence);
    }
  }

  _findCsiFinal() {
    for (let i = 2; i < this.buffer.length; i += 1) {
      const code = this.buffer.charCodeAt(i);
      if (code >= 0x40 && code <= 0x7e) return i;
    }
    return -1;
  }

  _armEscapeTimer() {
    if (this.escapeTimer) return;
    this.escapeTimer = setTimeout(() => {
      this.escapeTimer = null;
      if (this.buffer === '\x1b') {
        this.buffer = '';
        this._emit('escape');
      } else {
        this._drain();
      }
    }, this.escapeTimeoutMs);
    if (this.escapeTimer.unref) this.escapeTimer.unref();
  }

  _consumeEscape() {
    this.buffer = this.buffer.slice(1);
    if (this.escapeTimer) clearTimeout(this.escapeTimer);
    this.escapeTimer = null;
    this._emit('escape');
  }

  _parseCsi(sequence) {
    const final = sequence[sequence.length - 1];
    const body = sequence.slice(2, -1);

    // Query response from CSI ? u after requesting the keyboard protocol.
    if (final === 'u' && /^\?(\d+)$/.test(body)) {
      const flags = Number(body.slice(1));
      this.onProtocol({
        flags,
        supported: (flags & 2) !== 0 && (flags & 8) !== 0
      });
      return;
    }

    // XTerm XTWINOPS CSI 16 t reply: CSI 6 ; height ; width t.
    if (final === 't') {
      const match = /^6;(\d+);(\d+)$/.exec(body);
      if (match) {
        const height = Number(match[1]);
        const width = Number(match[2]);
        if (height > 0 && width > 0 && height <= 512 && width <= 512) {
          this.onCellSize({ width, height });
        }
      }
      return;
    }

    // Kitty keyboard protocol uses CSI key;modifiers:event-type u.
    if (final === 'u') {
      const match = /^(\d+)(?::\d+)?(?:;(\d+)(?::(\d+))?)?(?:;[0-9:]*)?$/.exec(body);
      if (!match) return;
      const code = Number(match[1]);
      const modifiers = match[2] ? Number(match[2]) : 1;
      const eventCode = match[3] ? Number(match[3]) : 1;
      const key = this._keyFromCode(code);
      const event = eventCode === 3 ? 'release' : (eventCode === 2 ? 'repeat' : 'press');
      const ctrl = ((modifiers - 1) & 4) !== 0;
      if (key) this._emit(key, event, true, { ctrl, modifiers });
      return;
    }

    // Legacy and Kitty enhanced cursor-key events.
    if ('ABCD'.includes(final)) {
      const eventMatch = /(?:^|;)(?:\d+)?(?::(\d+))?$/.exec(body);
      const eventCode = eventMatch && eventMatch[1] ? Number(eventMatch[1]) : 1;
      const key = ({ A: 'up', B: 'down', C: 'right', D: 'left' })[final];
      const event = eventCode === 3 ? 'release' : (eventCode === 2 ? 'repeat' : 'press');
      const modifierMatch = /(?:^|;)(\d+)(?::\d+)?$/.exec(body);
      const modifiers = modifierMatch ? Number(modifierMatch[1]) : 1;
      const ctrl = ((modifiers - 1) & 4) !== 0;
      this._emit(key, event, /:/.test(body), { ctrl, modifiers });
    }
  }

  _keyFromCode(code) {
    if (code >= 32 && code <= 126) {
      const char = String.fromCharCode(code).toLowerCase();
      return char === ' ' ? 'space' : char;
    }
    if (code === 27) return 'escape';
    if (code === 57358) return 'caps_lock';
    if (code === 57359) return 'scroll_lock';
    return null;
  }

  destroy() {
    if (this.escapeTimer) clearTimeout(this.escapeTimer);
    this.escapeTimer = null;
    this.buffer = '';
  }
}

module.exports = { TerminalInputParser };
