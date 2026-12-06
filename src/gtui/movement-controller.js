'use strict';

const HORIZONTAL_CONTROLS = Object.freeze(['forward', 'back', 'left', 'right']);
const OPPOSITE = Object.freeze({ forward: 'back', back: 'forward', left: 'right', right: 'left' });

class TerminalMovementController {
  constructor(send) {
    if (typeof send !== 'function') throw new TypeError('A command sender is required.');
    this.send = send;
    this.heldControls = new Set();
    this.blockedControls = new Set();
  }

  handle(name, control, event, keyboardMode) {
    if (!control || !event || !['press', 'repeat', 'release'].includes(event.event)) return;

    if (control === 'jump') {
      if (event.event !== 'release') {
        this.send({ type: 'control', control, state: true, leaseMs: 220 });
      }
      return;
    }

    if (keyboardMode === 'KITTY' && event.protocol) {
      if (event.event === 'release') {
        this.blockedControls.delete(control);
        if (this.heldControls.delete(control)) {
          this.send({ type: 'control', control, state: false });
        }
        return;
      }
      if (this.blockedControls.has(control)) return;
      if (event.event === 'repeat' && !this.heldControls.has(control)) return;

      const opposite = OPPOSITE[control];
      if (opposite && this.heldControls.delete(opposite)) {
        this.blockedControls.add(opposite);
        this.send({ type: 'control', control: opposite, state: false });
      }
      this.heldControls.add(control);
      this.send({ type: 'control', control, state: true, leaseMs: 5000 });
      return;
    }

    // Legacy TTYs have no key-up events. They receive short, single-axis
    // movement pulses instead of unreliable guesses about simultaneous keys.
    if (HORIZONTAL_CONTROLS.includes(control)) {
      for (const other of HORIZONTAL_CONTROLS) {
        if (other !== control) this.send({ type: 'control', control: other, state: false });
      }
      this.heldControls.clear();
      this.blockedControls.clear();
      this.send({ type: 'control', control, state: true, leaseMs: 320 });
      return;
    }

    this.send({ type: 'control', control, state: true, leaseMs: 1200 });
  }

  stop() {
    this.heldControls.clear();
    this.blockedControls.clear();
    this.send({ type: 'stop' });
  }
}

module.exports = { TerminalMovementController, HORIZONTAL_CONTROLS };
