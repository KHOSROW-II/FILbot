'use strict';

class KeyboardControls {
  constructor(options = {}) {
    this.lookLeaseMs = Number.isFinite(options.lookLeaseMs)
      ? Math.max(40, options.lookLeaseMs) : 120;
    this.sprintLeaseMs = Number.isFinite(options.sprintLeaseMs)
      ? Math.max(80, options.sprintLeaseMs) : 180;
    this.sneakLeaseMs = Number.isFinite(options.sneakLeaseMs)
      ? Math.max(80, options.sneakLeaseMs) : 180;

    // Ordinary terminal input has no key-release events. Movement is therefore
    // latched: directions remain active until replaced or cleared with X.
    this.forward = 0;
    this.strafe = 0;
    this.lookUntil = { up: 0, down: 0, left: 0, right: 0 };
    this.sprintUntil = 0;
    this.sneakUntil = 0;
    this.jumpRequested = false;
  }

  press(name, now = Date.now()) {
    const key = String(name).toLowerCase();
    switch (key) {
      case 'w': this.forward = 1; break;
      case 's': this.forward = -1; break;
      case 'a': this.strafe = -1; break;
      case 'd': this.strafe = 1; break;
      case 'x':
        this.forward = 0;
        this.strafe = 0;
        break;
      case 'up':
      case 'down':
      case 'left':
      case 'right':
        this.lookUntil[key] = now + this.lookLeaseMs;
        break;
      case 'r': this.sprintUntil = now + this.sprintLeaseMs; break;
      case 'f': this.sneakUntil = now + this.sneakLeaseMs; break;
      case 'space': this.jumpRequested = true; break;
      default: break;
    }
  }

  snapshot(now = Date.now()) {
    const isLooking = direction => this.lookUntil[direction] > now;
    const jump = this.jumpRequested;
    this.jumpRequested = false;
    return {
      forward: this.forward,
      strafe: this.strafe,
      lookYaw: (isLooking('right') ? 1 : 0) - (isLooking('left') ? 1 : 0),
      lookPitch: (isLooking('up') ? 1 : 0) - (isLooking('down') ? 1 : 0),
      sprint: this.sprintUntil > now,
      sneak: this.sneakUntil > now,
      jump
    };
  }

  movementLabel() {
    const directions = [];
    if (this.forward > 0) directions.push('FWD');
    else if (this.forward < 0) directions.push('BACK');
    if (this.strafe < 0) directions.push('LEFT');
    else if (this.strafe > 0) directions.push('RIGHT');
    return directions.length ? directions.join('+') : 'STOP';
  }
}

module.exports = { KeyboardControls };
