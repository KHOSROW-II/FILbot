'use strict';

class SgrMouseLook {
  constructor(options = {}) {
    this.sensitivity = Number.isFinite(options.sensitivity)
      ? options.sensitivity : 0.018;
    this.onLook = typeof options.onLook === 'function' ? options.onLook : () => {};
    this.lastX = null;
    this.lastY = null;
    this.buffer = '';
  }

  consume(input) {
    this.buffer += Buffer.isBuffer(input) ? input.toString('utf8') : String(input);
    if (this.buffer.length > 2048) this.buffer = this.buffer.slice(-512);

    const pattern = /\u001b\[<(\d+);(\d+);(\d+)([mM])/g;
    let match;
    let eventCount = 0;
    let consumedThrough = 0;
    while ((match = pattern.exec(this.buffer)) !== null) {
      eventCount += 1;
      consumedThrough = pattern.lastIndex;
      const button = Number(match[1]);
      const x = Number(match[2]);
      const y = Number(match[3]);

      if (match[4] === 'm') {
        this.lastX = null;
        this.lastY = null;
        continue;
      }

      // Bit 32 marks pointer-motion reports. Wheel events are ignored, so
      // pointer motion controls look direction and never changes zoom/FOV.
      if ((button & 32) === 0 || (button & 64) !== 0) continue;
      if (this.lastX !== null && this.lastY !== null) {
        const deltaX = x - this.lastX;
        const deltaY = y - this.lastY;
        if (deltaX !== 0 || deltaY !== 0) {
          this.onLook({ deltaX, deltaY, button, sensitivity: this.sensitivity });
        }
      }
      this.lastX = x;
      this.lastY = y;
    }

    // Preserve a trailing incomplete escape sequence across data chunks,
    // but discard all complete events so they cannot be processed twice.
    const trailing = this.buffer.slice(consumedThrough);
    const escapeAt = trailing.lastIndexOf('\u001b');
    this.buffer = escapeAt >= 0 && trailing.length - escapeAt <= 64
      ? trailing.slice(escapeAt) : '';
    return eventCount;
  }

  reset() {
    this.lastX = null;
    this.lastY = null;
    this.buffer = '';
  }
}

module.exports = { SgrMouseLook };
