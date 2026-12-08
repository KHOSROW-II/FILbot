'use strict';

const DEFAULT_FOLLOW_TRAIL_SAMPLE_INTERVAL_MS = 100;
const DEFAULT_FOLLOW_TRAIL_MAX_AGE_MS = 60000;
const DEFAULT_FOLLOW_TRAIL_MAX_PROJECTION_MS = 60000;
const DEFAULT_FOLLOW_TRAIL_LOOKAHEAD_MS = 700;
const DEFAULT_FOLLOW_TRAIL_MAX_SPEED = 8;
const DEFAULT_FOLLOW_TRAIL_MAX_DISTANCE = 480;
const DEFAULT_FOLLOW_TRAIL_MAX_SAMPLES = 601;
const DEFAULT_FOLLOW_TRAIL_ESTIMATION_WINDOW_MS = 1200;

function isFinitePosition(position) {
  return Boolean(position && [position.x, position.y, position.z].every(Number.isFinite));
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function distanceSquaredToSegmentXZ(point, start, end) {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const lengthSquared = dx * dx + dz * dz;
  if (lengthSquared === 0) {
    const px = point.x - start.x;
    const pz = point.z - start.z;
    return px * px + pz * pz;
  }

  const projection = Math.max(0, Math.min(1,
    ((point.x - start.x) * dx + (point.z - start.z) * dz) / lengthSquared
  ));
  const closestX = start.x + projection * dx;
  const closestZ = start.z + projection * dz;
  const offsetX = point.x - closestX;
  const offsetZ = point.z - closestZ;
  return offsetX * offsetX + offsetZ * offsetZ;
}

function simplifyTrailSamples(samples, tolerance) {
  if (samples.length <= 2) return samples.slice();

  const toleranceSquared = tolerance * tolerance;
  const kept = new Set([0, samples.length - 1]);
  const pending = [[0, samples.length - 1]];

  while (pending.length) {
    const [startIndex, endIndex] = pending.pop();
    const start = samples[startIndex];
    const end = samples[endIndex];
    let farthestIndex = -1;
    let farthestDistanceSquared = toleranceSquared;

    for (let index = startIndex + 1; index < endIndex; index += 1) {
      const distanceSquared = distanceSquaredToSegmentXZ(samples[index], start, end);
      if (distanceSquared > farthestDistanceSquared) {
        farthestDistanceSquared = distanceSquared;
        farthestIndex = index;
      }
    }

    if (farthestIndex >= 0) {
      kept.add(farthestIndex);
      pending.push([startIndex, farthestIndex], [farthestIndex, endIndex]);
    }
  }

  return [...kept]
    .sort((a, b) => a - b)
    .map(index => samples[index]);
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
    this.estimationWindowMs = options.estimationWindowMs ?? DEFAULT_FOLLOW_TRAIL_ESTIMATION_WINDOW_MS;

    const positive = [
      this.sampleIntervalMs, this.maxAgeMs, this.maxProjectionMs,
      this.maxSpeed, this.maxDistance, this.maxSamples, this.estimationWindowMs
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

  estimateRecentVelocity(latest) {
    const windowStart = latest.at - this.estimationWindowMs;
    const recent = this.samples.filter(sample =>
      sample.at >= windowStart && sample.at <= latest.at
    );
    const velocityX = [];
    const velocityZ = [];

    for (let index = 1; index < recent.length; index += 1) {
      const previous = recent[index - 1];
      const current = recent[index];
      const elapsedMs = current.at - previous.at;
      if (elapsedMs < this.sampleIntervalMs) continue;

      const seconds = elapsedMs / 1000;
      const vx = (current.x - previous.x) / seconds;
      const vz = (current.z - previous.z) / seconds;
      const speed = Math.hypot(vx, vz);

      // Ignore discontinuities such as server teleports or chunk/entity resyncs.
      // A single bad position must not send recovery hundreds of blocks away.
      if (!Number.isFinite(speed) || speed > this.maxSpeed * 1.5) continue;
      velocityX.push(vx);
      velocityZ.push(vz);
    }

    let x = median(velocityX);
    let z = median(velocityZ);
    const speed = Math.hypot(x, z);
    if (speed > this.maxSpeed) {
      const scale = this.maxSpeed / speed;
      x *= scale;
      z *= scale;
    }
    return { x, z, speed: Math.hypot(x, z), validSegments: velocityX.length };
  }

  getRecoveryWaypoints(fromPosition, options = {}) {
    if (this.samples.length === 0) return [];

    const tolerance = options.tolerance ?? 0.85;
    if (!Number.isFinite(tolerance) || tolerance < 0) {
      throw new TypeError('Recovery route tolerance must be a finite non-negative number');
    }

    let startIndex = 0;
    if (isFinitePosition(fromPosition) && this.samples.length > 1) {
      let nearestSegmentIndex = 0;
      let nearestDistanceSquared = Infinity;

      // Start at the closest point on the recorded trail, then only traverse
      // samples that occurred after it. This prevents the bot from walking
      // backward through an old section of a looping route.
      for (let index = 0; index < this.samples.length - 1; index += 1) {
        const distanceSquared = distanceSquaredToSegmentXZ(
          fromPosition,
          this.samples[index],
          this.samples[index + 1]
        );
        const isCloser = distanceSquared < nearestDistanceSquared - 1e-6;
        const isEquallyCloseButMoreRecent =
          Math.abs(distanceSquared - nearestDistanceSquared) <= 1e-6 &&
          index > nearestSegmentIndex;
        if (isCloser || isEquallyCloseButMoreRecent) {
          nearestDistanceSquared = distanceSquared;
          nearestSegmentIndex = index;
        }
      }
      startIndex = Math.min(nearestSegmentIndex + 1, this.samples.length - 1);
    }

    return simplifyTrailSamples(this.samples.slice(startIndex), tolerance)
      .map(sample => ({
        x: sample.x,
        y: sample.y,
        z: sample.z,
        at: sample.at
      }));
  }

  getRecoveryPosition(now = Date.now()) {
    if (!Number.isFinite(now) || this.samples.length === 0) return null;
    const latest = this.samples[this.samples.length - 1];
    const ageMs = now - latest.at;
    if (ageMs < 0 || ageMs > this.maxAgeMs) return null;

    const velocity = this.estimateRecentVelocity(latest);
    const projectedMs = Math.min(this.maxProjectionMs, ageMs + this.lookaheadMs);
    let offsetX = velocity.x * projectedMs / 1000;
    let offsetZ = velocity.z * projectedMs / 1000;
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
      velocity: { x: velocity.x, z: velocity.z },
      validVelocitySegments: velocity.validSegments,
      source: velocity.speed > 0.1 ? 'smoothed_recent_heading' : 'last_known_position'
    };
  }
}

// An unreachable breadcrumb should not pin recovery to the same place for the
// entire loss window. Only skip when another recorded point exists, the bot is
// grounded, and no meaningful movement occurred for longer than an A* search.
function createTrailWaypointProgress({ stallMs = 8000, minDisplacement = 1 } = {}) {
  if (!Number.isFinite(stallMs) || stallMs <= 0 ||
      !Number.isFinite(minDisplacement) || minDisplacement <= 0) {
    throw new RangeError('Trail progress settings must be positive');
  }
  let sample = null;
  function reset() { sample = null; }
  function shouldSkip({ now, position, waypointIndex, waypointCount, status, onGround } = {}) {
    if (!Number.isFinite(now) || now < 0 || !isFinitePosition(position) ||
        !Number.isInteger(waypointIndex) || !Number.isInteger(waypointCount) ||
        waypointIndex < 0 || waypointIndex + 1 >= waypointCount || !onGround ||
        !['pending', 'partial', 'noPath', 'timeout', 'success'].includes(status)) {
      reset();
      return false;
    }
    if (!sample || sample.index !== waypointIndex || now < sample.at ||
        Math.hypot(position.x - sample.position.x, position.y - sample.position.y,
          position.z - sample.position.z) >= minDisplacement) {
      sample = { index: waypointIndex, at: now, position: { x: position.x, y: position.y, z: position.z } };
      return false;
    }
    if (now - sample.at < stallMs) return false;
    reset();
    return true;
  }
  return { shouldSkip, reset };
}

module.exports = {
  DEFAULT_FOLLOW_TRAIL_SAMPLE_INTERVAL_MS,
  DEFAULT_FOLLOW_TRAIL_MAX_AGE_MS,
  DEFAULT_FOLLOW_TRAIL_MAX_PROJECTION_MS,
  DEFAULT_FOLLOW_TRAIL_LOOKAHEAD_MS,
  DEFAULT_FOLLOW_TRAIL_MAX_SPEED,
  DEFAULT_FOLLOW_TRAIL_MAX_DISTANCE,
  DEFAULT_FOLLOW_TRAIL_MAX_SAMPLES,
  DEFAULT_FOLLOW_TRAIL_ESTIMATION_WINDOW_MS,
  FollowTrailTracker,
  createTrailWaypointProgress,
  isFinitePosition
};
