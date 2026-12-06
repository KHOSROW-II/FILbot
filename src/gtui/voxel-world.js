'use strict';

function normalize(vector) {
  const length = Math.hypot(vector.x, vector.y, vector.z);
  if (!Number.isFinite(length) || length === 0) return { x: 0, y: 0, z: 0 };
  return { x: vector.x / length, y: vector.y / length, z: vector.z / length };
}

class VoxelWorld {
  constructor() {
    this.blocks = new Map();
  }

  _key(x, y, z) {
    return x + ',' + y + ',' + z;
  }

  setBlock(x, y, z, material) {
    if (![x, y, z].every(Number.isInteger)) throw new TypeError('Voxel coordinates must be integers.');
    if (material === null || material === undefined) {
      this.blocks.delete(this._key(x, y, z));
      return;
    }
    this.blocks.set(this._key(x, y, z), String(material));
  }

  getBlock(x, y, z) {
    return this.blocks.get(this._key(x, y, z)) || null;
  }

  raycast(origin, direction, maxDistance = 48) {
    const dir = normalize(direction);
    if (dir.x === 0 && dir.y === 0 && dir.z === 0) return null;

    let x = Math.floor(origin.x);
    let y = Math.floor(origin.y);
    let z = Math.floor(origin.z);
    const initialBlock = this.getBlock(x, y, z);
    if (initialBlock) {
      return {
        x, y, z, block: initialBlock, distance: 0,
        point: { x: origin.x, y: origin.y, z: origin.z },
        normal: { x: 0, y: 0, z: 0 }
      };
    }

    const stepX = Math.sign(dir.x);
    const stepY = Math.sign(dir.y);
    const stepZ = Math.sign(dir.z);
    const deltaX = dir.x === 0 ? Infinity : Math.abs(1 / dir.x);
    const deltaY = dir.y === 0 ? Infinity : Math.abs(1 / dir.y);
    const deltaZ = dir.z === 0 ? Infinity : Math.abs(1 / dir.z);
    let maxX = dir.x === 0 ? Infinity : ((stepX > 0 ? x + 1 : x) - origin.x) / dir.x;
    let maxY = dir.y === 0 ? Infinity : ((stepY > 0 ? y + 1 : y) - origin.y) / dir.y;
    let maxZ = dir.z === 0 ? Infinity : ((stepZ > 0 ? z + 1 : z) - origin.z) / dir.z;

    let distance = 0;
    let normal = { x: 0, y: 0, z: 0 };
    while (distance <= maxDistance) {
      if (maxX <= maxY && maxX <= maxZ) {
        distance = maxX;
        maxX += deltaX;
        x += stepX;
        normal = { x: -stepX, y: 0, z: 0 };
      } else if (maxY <= maxZ) {
        distance = maxY;
        maxY += deltaY;
        y += stepY;
        normal = { x: 0, y: -stepY, z: 0 };
      } else {
        distance = maxZ;
        maxZ += deltaZ;
        z += stepZ;
        normal = { x: 0, y: 0, z: -stepZ };
      }

      if (distance > maxDistance) break;
      const block = this.getBlock(x, y, z);
      if (block) {
        return {
          x, y, z, block, distance,
          point: {
            x: origin.x + dir.x * distance,
            y: origin.y + dir.y * distance,
            z: origin.z + dir.z * distance
          },
          normal
        };
      }
    }
    return null;
  }

  collidesPlayer(cameraPosition, radius = 0.30, height = 1.80, eyeHeight = 1.62) {
    const feetY = cameraPosition.y - eyeHeight;
    const minX = Math.floor(cameraPosition.x - radius);
    const maxX = Math.floor(cameraPosition.x + radius);
    const minY = Math.floor(feetY + 0.0001);
    const maxY = Math.floor(feetY + height - 0.0001);
    const minZ = Math.floor(cameraPosition.z - radius);
    const maxZ = Math.floor(cameraPosition.z + radius);

    for (let x = minX; x <= maxX; x += 1) {
      for (let y = minY; y <= maxY; y += 1) {
        for (let z = minZ; z <= maxZ; z += 1) {
          if (this.getBlock(x, y, z)) return true;
        }
      }
    }
    return false;
  }

  get size() {
    return this.blocks.size;
  }
}

module.exports = { VoxelWorld, normalize };