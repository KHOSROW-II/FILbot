'use strict';

const { normalize } = require('./voxel-world');
const { computeProjectionAspect, buildPerspectiveFrustum, interpolateFrustumRay } = require('./viewport');

const MATERIALS = Object.freeze({
  grass: [91, 151, 70], dirt: [126, 87, 55], stone: [126, 129, 132],
  cobblestone: [105, 109, 112], wood: [135, 95, 55], leaves: [54, 117, 58],
  sand: [207, 190, 125], water: [49, 112, 184], brick: [151, 76, 62],
  glowstone: [230, 190, 91], lava: [224, 92, 32], ice: [153, 215, 235],
  ore: [145, 153, 171], snow: [218, 228, 238], glass: [139, 199, 205],
  obsidian: [59, 48, 82]
});
const LIGHT = normalize({ x: -0.45, y: 0.82, z: -0.35 });

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
function colorCode(color, channel) {
  return '\u001b[' + channel + ';2;' +
    clamp(Math.round(color[0]), 0, 255) + ';' +
    clamp(Math.round(color[1]), 0, 255) + ';' +
    clamp(Math.round(color[2]), 0, 255) + 'm';
}

class BrailleRenderer {
  constructor(options = {}) {
    this.maxDistance = Number.isFinite(options.maxDistance) ? options.maxDistance : 36;
    this.verticalFov = Number.isFinite(options.verticalFov) ? options.verticalFov : 72;
    this.fogDistance = Number.isFinite(options.fogDistance) ? options.fogDistance : 27;
    this.skyTop = options.skyTop || [29, 43, 67];
    this.skyBottom = options.skyBottom || [126, 151, 170];
    this.rayCache = new Map();
    this.maxRaySamples = Number.isFinite(options.maxRaySamples)
      ? Math.max(128, Math.floor(options.maxRaySamples)) : 4096;
    this.cellAspect = Number.isFinite(options.cellAspect)
      ? Math.max(0.25, Math.min(1.25, options.cellAspect)) : 0.5;
  }

  setCellSize(width, height) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return false;
    const aspect = width / height;
    if (aspect < 0.25 || aspect > 1.25) return false;
    this.cellAspect = aspect;
    this.rayCache.clear();
    return true;
  }

  _sky(direction) {
    const blend = clamp((direction.y + 0.28) / 0.92, 0, 1);
    return this.skyBottom.map((value, i) =>
      Math.round(value * (1 - blend) + this.skyTop[i] * blend));
  }

  _surfaceColor(hit, direction) {
    const base = MATERIALS[hit.block] || [180, 90, 180];
    const n = hit.normal;
    const diffuse = Math.max(0, n.x * LIGHT.x + n.y * LIGHT.y + n.z * LIGHT.z);
    const ambient = n.y > 0 ? 0.45 : (n.y < 0 ? 0.18 : 0.29);
    let brightness = hit.block === 'glowstone' ? 1.18 : ambient + diffuse * 0.62;
    brightness *= 0.96 + clamp(-direction.y * 0.08, -0.08, 0.08);
    const fog = clamp((hit.distance - this.fogDistance * 0.48) /
      Math.max(1, this.maxDistance - this.fogDistance * 0.48), 0, 0.86);
    const sky = this._sky(direction);
    return base.map((value, i) => {
      const lit = clamp(Math.round(value * brightness), 0, 255);
      return Math.round(lit * (1 - fog) + sky[i] * fog);
    });
  }

  _rays(width, height, projectionAspect = width / height * this.cellAspect) {
    const key = width + 'x' + height + ':' + this.verticalFov + ':' +
      projectionAspect.toFixed(5);
    const cached = this.rayCache.get(key);
    if (cached) return cached;

    // Build the view frustum from its four actual screen corners. Each
    // terminal pixel ray is interpolated across those corners, instead of
    // stretching a four-edge approximation across the viewport.
    const frustum = buildPerspectiveFrustum(this.verticalFov, projectionAspect);
    const pixelHeight = height * 2;
    const rays = new Array(width * pixelHeight);
    for (let y = 0; y < pixelHeight; y += 1) {
      const vertical = (y + 0.5) / pixelHeight;
      for (let x = 0; x < width; x += 1) {
        const horizontal = (x + 0.5) / width;
        rays[y * width + x] = interpolateFrustumRay(frustum, horizontal, vertical);
      }
    }

    this.rayCache.set(key, rays);
    if (this.rayCache.size > 4) this.rayCache.delete(this.rayCache.keys().next().value);
    return rays;
  }

  _entityOverlays(world, camera, width, height, entities, projectionAspect) {
    const overlays = new Array(width * height).fill(null);
    if (!Array.isArray(entities) || entities.length === 0) return overlays;

    const yaw = camera.yaw || 0;
    const pitch = clamp(camera.pitch || 0, -1.35, 1.35);
    const sinYaw = Math.sin(yaw), cosYaw = Math.cos(yaw);
    const sinPitch = Math.sin(pitch), cosPitch = Math.cos(pitch);
    const halfFov = Math.tan((this.verticalFov * Math.PI / 180) / 2);
    const origin = camera.position;
    const forwardX = -sinYaw;
    const forwardZ = -cosYaw;
    const rightX = cosYaw;
    const rightZ = sinYaw;

    const put = (column, row, glyph, color) => {
      if (column < 0 || column >= width || row < 0 || row >= height) return;
      overlays[row * width + column] = { glyph, color };
    };

    for (const entity of entities.slice(0, 64)) {
      if (!entity || ![entity.x, entity.y, entity.z].every(Number.isFinite)) continue;

      const dx = entity.x - origin.x;
      const dz = entity.z - origin.z;
      const groundDepth = dx * forwardX + dz * forwardZ;
      if (groundDepth < 0.45 || groundDepth > this.maxDistance) continue;

      const horizontal = dx * rightX + dz * rightZ;
      const entityHeight = clamp(Number(entity.height) || 1, 0.6, 4);
      const targetY = entity.y + entityHeight * 0.62;
      const relativeY = targetY - origin.y;

      // Transform relative coordinates into the camera's right/up basis.
      const cameraX = horizontal;
      const cameraY = relativeY * cosPitch + groundDepth * sinPitch;
      const depth = groundDepth * cosPitch + relativeY * sinPitch;
      if (depth < 0.45 || depth > this.maxDistance) continue;

      const ndcX = cameraX / (depth * halfFov * projectionAspect);
      const ndcY = cameraY / (depth * halfFov);
      if (Math.abs(ndcX) > 1.0 || Math.abs(ndcY) > 1.0) continue;

      const column = Math.floor((ndcX + 1) * 0.5 * width);
      const row = Math.floor((1 - ndcY) * 0.5 * height);
      if (column < 0 || column >= width || row < 0 || row >= height) continue;

      // Entity data arrives from Mineflayer's nearby-entity map. Draw markers
      // consistently here; the current block-only renderer has no entity hitbox
      // depth buffer with which to perform exact per-pixel occlusion.
      const type = String(entity.type || 'entity');
      const isPlayer = type === 'player' || Boolean(entity.username);
      const glyph = isPlayer ? 'P' : (type === 'mob' ? 'M' : 'e');
      const color = isPlayer ? [255, 230, 120] : (type === 'mob' ? [255, 160, 120] : [120, 225, 225]);
      put(column, row, glyph, color);

      const rawName = String(entity.name || entity.username || type)
        .replace(/[^\x20-\x7e]/g, '?')
        .replace(/\s+/g, '_')
        .slice(0, Math.min(12, width - column - 1));
      for (let i = 0; i < rawName.length; i += 1) {
        put(column + i + 1, row, rawName[i], color);
      }
    }
    return overlays;
  }

  render(world, camera, columns, rows, entities = []) {
    const width = Math.max(1, Math.floor(columns));
    const height = Math.max(1, Math.floor(rows));
    const sampleScale = Math.min(1, Math.sqrt(
      this.maxRaySamples / Math.max(1, width * height * 2)
    ));
    const sampleWidth = Math.max(1, Math.min(width, Math.floor(width * sampleScale)));
    const sampleHeight = Math.max(1, Math.min(height, Math.floor(height * sampleScale)));
    const yaw = camera.yaw || 0;
    const pitch = clamp(camera.pitch || 0, -1.35, 1.35);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const sy = Math.sin(yaw), cy = Math.cos(yaw);
    // Keep projection based on the real screen aspect ratio, even when the
    // internal ray grid is reduced to protect frame rate.
    const projectionAspect = computeProjectionAspect(width, height, this.cellAspect);
    const rays = this._rays(sampleWidth, sampleHeight, projectionAspect);
    const colors = new Array(rays.length);
    const origin = camera.position;

    for (let i = 0; i < rays.length; i += 1) {
      const ray = rays[i];
      const lx = ray.x, ly = ray.y;
      const direction = normalize({
        x: (-sy * cp) + (cy * lx) + (sy * sp * ly),
        y: sp + cp * ly,
        z: (-cy * cp) + (sy * lx) - (cy * sp * ly)
      });
      const hit = world.raycastNormalized
        ? world.raycastNormalized(origin, direction, this.maxDistance)
        : world.raycast(origin, direction, this.maxDistance);
      colors[i] = hit ? this._surfaceColor(hit, direction) : this._sky(direction);
    }

    // Overlay nearby Mineflayer entities using the live camera projection.
    const overlays = this._entityOverlays(world, camera, width, height, entities, projectionAspect);

    // Expand the sampled image to every terminal cell. This gives a true
    // full-terminal viewport without multiplying ray cost on large displays.
    const lines = new Array(height);
    for (let y = 0; y < height; y += 1) {
      const sampleY = Math.min(sampleHeight - 1,
        Math.floor(((y + 0.5) * sampleHeight) / height));
      let line = '';
      let previous = '';
      for (let x = 0; x < width; x += 1) {
        const sampleX = Math.min(sampleWidth - 1,
          Math.floor(((x + 0.5) * sampleWidth) / width));
        const top = colors[(sampleY * 2) * sampleWidth + sampleX];
        const bottom = colors[(sampleY * 2 + 1) * sampleWidth + sampleX];
        const overlay = overlays[y * width + x];
        if (overlay) {
          line += colorCode(overlay.color, 38) + colorCode(bottom, 48) + overlay.glyph;
          previous = '';
          continue;
        }
        const pair = top.join(',') + '/' + bottom.join(',');
        if (pair !== previous) {
          line += colorCode(top, 38) + colorCode(bottom, 48);
          previous = pair;
        }
        line += '▀';
      }
      lines[y] = line + '\u001b[0m';
    }
    return lines.join('\n');
  }
}

module.exports = { BrailleRenderer, MATERIALS };