'use strict';

const VALID_MINECRAFT_PLAYER_NAME = /^[A-Za-z0-9_]{1,16}$/u;

/**
 * Keeps a user's selected follow target across transient connection teardown.
 * It never initiates a connection; the dashboard must be reconnected explicitly.
 */
class FollowIntent {
  constructor() {
    this.target = null;
  }

  remember(target) {
    if (typeof target !== 'string' || !VALID_MINECRAFT_PLAYER_NAME.test(target)) {
      return false;
    }
    this.target = target;
    return true;
  }

  getTarget() {
    return this.target;
  }

  clear() {
    this.target = null;
  }
}

module.exports = { FollowIntent, VALID_MINECRAFT_PLAYER_NAME };
