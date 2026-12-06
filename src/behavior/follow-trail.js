'use strict';

const DEFAULT_FOLLOW_TRAIL_SAMPLE_INTERVAL_MS = 100;
const DEFAULT_FOLLOW_TRAIL_MAX_AGE_MS = 15000;
const DEFAULT_FOLLOW_TRAIL_MAX_PROJECTION_MS = 5000;
const DEFAULT_FOLLOW_TRAIL_LOOKAHEAD_MS = 700;
const DEFAULT_FOLLOW_TRAIL_MAX_SPEED = 12;
const DEFAULT_FOLLOW_TRAIL_MAX_DISTANCE = 24;
const DEFAULT_FOLLOW_TRAIL_MAX_SAMPLES = 12;

function isFinitePosition(position) {
  return Boolean(position && [position.x, position.y, position.z].every(Number.isFinite));
}

class FollowTrailTracker {
  constructor(options = {}) {
    this.sampleIntervalMs = options.sampleIntervalMs ?? DEFAULT_FOLLOW_TRAIL_SAMPLE_INTERVAL_MS;
    this.maxAgeMs = options.maxAgeMs ?? DEFAULT_FOLLOW_TRAIL_MAX_AGE_MS;
    this.maxProjectionMs = options.maxProjectionMs ?? DEFAULT_FOLLOW_TRAIL_MAX_PROJECTION_MS;
    this.lookaheadMs = options.lookaheadMs ?? DEFAULT_FOLLOW_TRAIL_LOOKAHEAD_MS;
    this.maxSpeed = options.maxSpeed ?? DEFAULT_FOLLOW_TRAIL_MAX_SPEED;
    this.maxDistance = options.maxDistance ?? DEFAULT_FOLLOW_TRAIL_MAX_DISTANCE;
    this.maxSamples = options.maxSamples ?? DEFAULT_FOLLOW_TRAIL_MAX_SAMPLES;

    const positive = [
      this.sampleIntervalMs, this.maxAgeMs, this.maxProjectionMs,
      this.maxSpeed, this.maxDistance, this.maxSamples
    ];
    if (!positive.every(Number.isFinite) || positive.some(value => value <= 0) ||
        !Number.isFinite(this.lookaheadMs) || this.lookaheadMs < 0 ||
        !Number.isInteger(this.maxSamples) || this.maxSamples < 2) {
      throw new TypeError('Follow trail settings must be finite positive values (lookahead may be zero)');
    }
    this.samples = [];
  }

  reset() {
    this.samples.length = 0;
  }

  record(position, now = Date.now()) {
    if (!isFinitePosition(position) || !Number.isFinite(now)) return false;
    const previous = this.samples[this.samples.length - 1];
    if (previous && now <= previous.at) return false;
    if (previous && now - previous.at < this.sampleIntervalMs) return false;

    this.samples.push({
      x: position.x,
      y: position.y,
      z: position.z,
      at: now
    });
    if (this.samples.length > this.maxSamples) {
      this.samples.splice(0, this.samples.length - this.maxSamples);
    }
    return true;
  }

  getRecoveryPosition(now = Date.now()) {
    if (!Number.isFinite(now) || this.samples.length === 0) return null;
    const latest = this.samples[this.samples.length - 1];
    const ageMs = now - latest.at;
    if (ageMs < 0 || ageMs > this.maxAgeMs) return null;

    let velocityX = 0;
    let velocityZ = 0;
    const previous = this.samples.length > 1 ? this.samples[this.samples.length - 2] : null;
    if (previous) {
      const elapsedMs = latest.at - previous.at;
      if (elapsedMs >= this.sampleIntervalMs) {
        const seconds = elapsedMs / 1000;
        velocityX = (latest.x - previous.x) / seconds;
        velocityZ = (latest.z - previous.z) / seconds;
        const horizontalSpeed = Math.hypot(velocityX, velocityZ);
        if (horizontalSpeed > this.maxSpeed) {
          const scale = this.maxSpeed / horizontalSpeed;
          velocityX *= scale;
          velocityZ *= scale;
        }
      }
    }

    const projectedMs = Math.min(this.maxProjectionMs, ageMs + this.lookaheadMs);
    let offsetX = velocityX * projectedMs / 1000;
    let offsetZ = velocityZ * projectedMs / 1000;
    const offsetDistance = Math.hypot(offsetX, offsetZ);
    if (offsetDistance > this.maxDistance) {
      const scale = this.maxDistance / offsetDistance;
      offsetX *= scale;
      offsetZ *= scale;
    }

    return {
      x: latest.x + offsetX,
      y: latest.y,
      z: latest.z + offsetZ,
      ageMs,
      projectedMs,
      projectedDistance: Math.hypot(offsetX, offsetZ),
      velocity: { x: velocityX, z: velocityZ },
      source: previous ? 'last_known_heading' : 'last_known_position'
    };
  }
}

module.exports = {
  DEFAULT_FOLLOW_TRAIL_SAMPLE_INTERVAL_MS,
  DEFAULT_FOLLOW_TRAIL_MAX_AGE_MS,
  DEFAULT_FOLLOW_TRAIL_MAX_PROJECTION_MS,
  DEFAULT_FOLLOW_TRAIL_LOOKAHEAD_MS,
  DEFAULT_FOLLOW_TRAIL_MAX_SPEED,
  DEFAULT_FOLLOW_TRAIL_MAX_DISTANCE,
  FollowTrailTracker,
  isFinitePosition
};
