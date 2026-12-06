'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { VoxelWorld } = require('../src/gtui/voxel-world');
const { BrailleRenderer } = require('../src/gtui/renderer');
const { generateTestScene } = require('../src/gtui/test-scene');
const { SgrMouseLook } = require('../src/gtui/mouse-look');

test('3D DDA raycast finds the nearest voxel and returns its face normal', () => {
  const world = new VoxelWorld();
  world.setBlock(0, 0, -3, 'stone');
  world.setBlock(0, 0, -5, 'wood');

  const hit = world.raycast({ x: 0.5, y: 0.5, z: 0.5 }, { x: 0, y: 0, z: -1 }, 20);
  assert.ok(hit);
  assert.equal(hit.block, 'stone');
  assert.equal(hit.z, -3);
  assert.equal(hit.normal.z, 1);
  assert.equal(hit.distance, 2.5);
});

test('3D DDA raycast returns null when no voxel is in range', () => {
  const world = new VoxelWorld();
  world.setBlock(8, 8, 8, 'stone');
  assert.equal(
    world.raycast({ x: 0.5, y: 0.5, z: 0.5 }, { x: 0, y: 0, z: -1 }, 12),
    null
  );
});

test('player collision checks the full body volume', () => {
  const world = new VoxelWorld();
  world.setBlock(1, 2, 0, 'stone');
  assert.equal(world.collidesPlayer({ x: 1.5, y: 2.62, z: 0.5 }), true);
  assert.equal(world.collidesPlayer({ x: -2.5, y: 2.62, z: 0.5 }), false);
});

test('procedural test scene contains a substantial voxel world', () => {
  const world = generateTestScene();
  assert.ok(world.size > 7000);
  assert.equal(world.getBlock(0, 0, -10), 'cobblestone');
  assert.equal(world.getBlock(-12, 1, -9), 'wood');
});

test('half-block renderer creates a perspective terminal frame', () => {
  const world = new VoxelWorld();
  for (let x = -4; x <= 4; x += 1) {
    for (let z = -8; z <= 0; z += 1) world.setBlock(x, 0, z, 'grass');
  }
  world.setBlock(0, 1, -4, 'stone');

  const renderer = new BrailleRenderer({ maxDistance: 12 });
  const frame = renderer.render(world, {
    position: { x: 0.5, y: 2.62, z: 4.5 },
    yaw: 0,
    pitch: 0
  }, 12, 6);

  assert.equal(frame.split('\n').length, 6);
  assert.match(frame, /▀/);
  assert.match(frame, /\u001b\[38;2;/);
  assert.match(frame, /\u001b\[48;2;/);
});

test('renderer fills all requested terminal cells at reduced sample resolution', () => {
  const renderer = new BrailleRenderer({ maxDistance: 10, maxRaySamples: 128 });
  const frame = renderer.render(new VoxelWorld(), {
    position: { x: 0.5, y: 1.5, z: 0.5 }, yaw: 0, pitch: 0
  }, 50, 16);

  const plain = frame.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '');
  const lines = plain.split('\n');
  assert.equal(lines.length, 16);
  assert.ok(lines.every(line => line.length === 50));
});

test('SGR mouse motion changes look direction but wheel events do not', () => {
  const movements = [];
  const mouse = new SgrMouseLook({ onLook: movement => movements.push(movement) });

  mouse.consume('\u001b[<35;10;10M');
  mouse.consume('\u001b[<35;16;7M');
  mouse.consume('\u001b[<64;16;8M');

  assert.equal(movements.length, 1);
  assert.equal(movements[0].deltaX, 6);
  assert.equal(movements[0].deltaY, -3);
});

test('SGR mouse parser handles split input and resets after release', () => {
  const movements = [];
  const mouse = new SgrMouseLook({ onLook: movement => movements.push(movement) });

  mouse.consume('\u001b[<35;4;4');
  mouse.consume('M\u001b[<35;6;4M\u001b[<35;6;4m');
  mouse.consume('\u001b[<35;9;4M');

  assert.equal(movements.length, 1);
  assert.equal(movements[0].deltaX, 2);
});
