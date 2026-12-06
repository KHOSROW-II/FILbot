'use strict';

const { normalize } = require('./voxel-world');

const MATERIALS = Object.freeze({
  grass: [91, 151, 70], dirt: [126, 87, 55], stone: [126, 129, 132],
  cobblestone: [105, 109, 112], wood: [135, 95, 55], leaves: [54, 117, 58],
  sand: [207, 190, 125], water: [49, 112, 184], brick: [151, 76, 62],
  glowstone: [230, 190, 91]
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

  _rays(width, height) {
    const key = width + 'x' + height + ':' + this.verticalFov;
    const cached = this.rayCache.get(key);
    if (cached) return cached;
    const halfFov = Math.tan((this.verticalFov * Math.PI / 180) / 2);
    const aspect = width / (height * 2);
    const rays = new Array(width * height * 2);
    for (let y = 0; y < height * 2; y += 1) {
      const screenY = (1 - ((y + 0.5) / (height * 2)) * 2) * halfFov;
      for (let x = 0; x < width; x += 1) {
        const screenX = (((x + 0.5) / width) * 2 - 1) * halfFov * aspect;
        rays[y * width + x] = { x: screenX, y: screenY, z: -1 };
      }
    }
    this.rayCache.set(key, rays);
    if (this.rayCache.size > 4) this.rayCache.delete(this.rayCache.keys().next().value);
    return rays;
  }

  render(world, camera, columns, rows) {
    const width = Math.max(1, Math.floor(columns));
    const height = Math.max(1, Math.floor(rows));
    const yaw = camera.yaw || 0;
    const pitch = clamp(camera.pitch || 0, -1.35, 1.35);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const sy = Math.sin(yaw), cy = Math.cos(yaw);
    const rays = this._rays(width, height);
    const colors = new Array(rays.length);
    const origin = camera.position;

    // Two vertical samples per terminal cell: 4x fewer rays than the initial
    // eight-sample Braille path. A half-block glyph preserves vertical detail.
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

    const lines = new Array(height);
    for (let y = 0; y < height; y += 1) {
      let line = '';
      let previous = '';
      for (let x = 0; x < width; x += 1) {
        const top = colors[(y * 2) * width + x];
        const bottom = colors[(y * 2 + 1) * width + x];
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