'use strict';

const { normalize } = require('./voxel-world');

const MATERIALS = Object.freeze({
  grass: [91, 151, 70],
  dirt: [126, 87, 55],
  stone: [126, 129, 132],
  cobblestone: [105, 109, 112],
  wood: [135, 95, 55],
  leaves: [54, 117, 58],
  sand: [207, 190, 125],
  water: [49, 112, 184],
  brick: [151, 76, 62],
  glowstone: [230, 190, 91]
});

const LIGHT = normalize({ x: -0.45, y: 0.82, z: -0.35 });
const BRAILLE_BITS = [[0, 3], [1, 4], [2, 5], [6, 7]];

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function distanceSquared(a, b) {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return dr * dr + dg * dg + db * db;
}

function averageColor(pixels, indices) {
  if (!indices.length) return [0, 0, 0];
  const total = [0, 0, 0];
  for (const index of indices) {
    total[0] += pixels[index][0];
    total[1] += pixels[index][1];
    total[2] += pixels[index][2];
  }
  return total.map(value => Math.round(value / indices.length));
}

function quantizeBrailleCell(pixels) {
  let second = 0;
  let farthest = -1;
  for (let i = 1; i < pixels.length; i += 1) {
    const distance = distanceSquared(pixels[0], pixels[i]);
    if (distance > farthest) {
      farthest = distance;
      second = i;
    }
  }

  if (farthest < 520) {
    return {
      mask: 0,
      foreground: pixels[0],
      background: averageColor(pixels, pixels.map((_, i) => i))
    };
  }

  let centerA = pixels[0].slice();
  let centerB = pixels[second].slice();
  let groups = [[], []];
  for (let iteration = 0; iteration < 4; iteration += 1) {
    groups = [[], []];
    for (let i = 0; i < pixels.length; i += 1) {
      const group = distanceSquared(pixels[i], centerA) <= distanceSquared(pixels[i], centerB) ? 0 : 1;
      groups[group].push(i);
    }
    if (groups[0].length) centerA = averageColor(pixels, groups[0]);
    if (groups[1].length) centerB = averageColor(pixels, groups[1]);
  }

  if (!groups[1].length || !groups[0].length) {
    return { mask: 0, foreground: centerA, background: centerA };
  }

  let mask = 0;
  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 2; column += 1) {
      const pixelIndex = row * 2 + column;
      if (groups[1].includes(pixelIndex)) mask |= 1 << BRAILLE_BITS[row][column];
    }
  }
  return { mask, foreground: centerB, background: centerA };
}

function colorCode(color, channel) {
  return '\u001b[' + channel + ';2;' +
    clamp(Math.round(color[0]), 0, 255) + ';' +
    clamp(Math.round(color[1]), 0, 255) + ';' +
    clamp(Math.round(color[2]), 0, 255) + 'm';
}

class BrailleRenderer {
  constructor(options = {}) {
    this.maxDistance = Number.isFinite(options.maxDistance) ? options.maxDistance : 48;
    this.verticalFov = Number.isFinite(options.verticalFov) ? options.verticalFov : 72;
    this.fogDistance = Number.isFinite(options.fogDistance) ? options.fogDistance : 38;
    this.skyTop = options.skyTop || [29, 43, 67];
    this.skyBottom = options.skyBottom || [126, 151, 170];
  }

  _sky(direction) {
    const blend = clamp((direction.y + 0.28) / 0.92, 0, 1);
    return this.skyBottom.map((value, i) =>
      Math.round(value * (1 - blend) + this.skyTop[i] * blend));
  }

  _surfaceColor(hit, direction) {
    const base = MATERIALS[hit.block] || [180, 90, 180];
    const normal = hit.normal;
    const diffuse = Math.max(0,
      normal.x * LIGHT.x + normal.y * LIGHT.y + normal.z * LIGHT.z);
    const ambient = normal.y > 0 ? 0.45 : (normal.y < 0 ? 0.18 : 0.29);
    let brightness = ambient + diffuse * 0.62;
    if (hit.block === 'glowstone') brightness = 1.18;
    brightness *= 0.96 + clamp(-direction.y * 0.08, -0.08, 0.08);

    const surface = base.map(value => clamp(Math.round(value * brightness), 0, 255));
    const fog = clamp((hit.distance - this.fogDistance * 0.48) /
      Math.max(1, this.maxDistance - this.fogDistance * 0.48), 0, 0.86);
    const sky = this._sky(direction);
    return surface.map((value, i) => Math.round(value * (1 - fog) + sky[i] * fog));
  }

  render(world, camera, columns, rows) {
    const width = Math.max(1, Math.floor(columns));
    const height = Math.max(1, Math.floor(rows));
    const pixelWidth = width * 2;
    const pixelHeight = height * 4;
    const pixels = new Uint8Array(pixelWidth * pixelHeight * 3);
    const yaw = camera.yaw || 0;
    const pitch = clamp(camera.pitch || 0, -1.35, 1.35);
    const cosPitch = Math.cos(pitch);
    const forward = {
      x: -Math.sin(yaw) * cosPitch,
      y: Math.sin(pitch),
      z: -Math.cos(yaw) * cosPitch
    };
    const right = { x: Math.cos(yaw), y: 0, z: Math.sin(yaw) };
    const up = normalize({
      x: right.y * forward.z - right.z * forward.y,
      y: right.z * forward.x - right.x * forward.z,
      z: right.x * forward.y - right.y * forward.x
    });
    const halfFov = Math.tan((this.verticalFov * Math.PI / 180) / 2);
    const aspect = pixelWidth / pixelHeight;

    for (let py = 0; py < pixelHeight; py += 1) {
      const screenY = (1 - ((py + 0.5) / pixelHeight) * 2) * halfFov;
      for (let px = 0; px < pixelWidth; px += 1) {
        const screenX = (((px + 0.5) / pixelWidth) * 2 - 1) * halfFov * aspect;
        const direction = normalize({
          x: forward.x + right.x * screenX + up.x * screenY,
          y: forward.y + right.y * screenX + up.y * screenY,
          z: forward.z + right.z * screenX + up.z * screenY
        });
        const hit = world.raycast(camera.position, direction, this.maxDistance);
        const color = hit ? this._surfaceColor(hit, direction) : this._sky(direction);
        const offset = (py * pixelWidth + px) * 3;
        pixels[offset] = color[0];
        pixels[offset + 1] = color[1];
        pixels[offset + 2] = color[2];
      }
    }

    const lines = [];
    for (let row = 0; row < height; row += 1) {
      let line = '';
      let previousPair = '';
      for (let column = 0; column < width; column += 1) {
        const samples = [];
        for (let y = 0; y < 4; y += 1) {
          for (let x = 0; x < 2; x += 1) {
            const px = column * 2 + x;
            const py = row * 4 + y;
            const offset = (py * pixelWidth + px) * 3;
            samples.push([pixels[offset], pixels[offset + 1], pixels[offset + 2]]);
          }
        }
        const cell = quantizeBrailleCell(samples);
        const pair = cell.foreground.join(',') + '/' + cell.background.join(',');
        if (pair !== previousPair) {
          line += colorCode(cell.foreground, 38) + colorCode(cell.background, 48);
          previousPair = pair;
        }
        line += String.fromCharCode(0x2800 + cell.mask);
      }
      line += '\u001b[0m';
      lines.push(line);
    }
    return lines.join('\n');
  }
}

module.exports = { BrailleRenderer, MATERIALS, quantizeBrailleCell };