'use strict';

const { VoxelWorld } = require('./voxel-world');

function box(world, minX, minY, minZ, maxX, maxY, maxZ, material) {
  for (let x = minX; x <= maxX; x += 1) {
    for (let y = minY; y <= maxY; y += 1) {
      for (let z = minZ; z <= maxZ; z += 1) world.setBlock(x, y, z, material);
    }
  }
}

function generateTestScene() {
  const world = new VoxelWorld();

  for (let x = -30; x <= 30; x += 1) {
    for (let z = -42; z <= 16; z += 1) {
      world.setBlock(x, 0, z, 'grass');
      world.setBlock(x, -1, z, 'dirt');
    }
  }

  for (let z = -1; z >= -23; z -= 1) {
    for (let x = -1; x <= 1; x += 1) world.setBlock(x, 0, z, 'cobblestone');
  }

  box(world, -7, 1, -24, -6, 5, -24, 'stone');
  box(world, 6, 1, -24, 7, 5, -24, 'stone');
  box(world, -6, 5, -24, 6, 6, -24, 'brick');
  box(world, -7, 1, -25, -7, 4, -25, 'cobblestone');
  box(world, 7, 1, -25, 7, 4, -25, 'cobblestone');

  for (let level = 1; level <= 5; level += 1) {
    box(world, 9 + level, 1, -12 - level, 15, level, -18 - level, 'stone');
  }
  box(world, 12, 6, -19, 16, 7, -22, 'sand');

  for (const tree of [{ x: -12, z: -9 }, { x: 15, z: 3 }, { x: -19, z: -25 }]) {
    box(world, tree.x, 1, tree.z, tree.x, 5, tree.z, 'wood');
    box(world, tree.x - 2, 4, tree.z - 2, tree.x + 2, 6, tree.z + 2, 'leaves');
    box(world, tree.x - 1, 7, tree.z - 1, tree.x + 1, 7, tree.z + 1, 'leaves');
  }

  box(world, -17, 1, -17, -13, 1, -13, 'wood');
  box(world, -16, 2, -16, -14, 2, -14, 'stone');
  box(world, -15, 3, -15, -15, 3, -15, 'glowstone');

  for (const column of [
    { x: -10, z: -4, h: 3 },
    { x: 8, z: -5, h: 4 },
    { x: 19, z: -16, h: 6 },
    { x: -21, z: -32, h: 5 }
  ]) {
    box(world, column.x, 1, column.z, column.x, column.h, column.z, 'cobblestone');
  }

  return world;
}

module.exports = { generateTestScene };