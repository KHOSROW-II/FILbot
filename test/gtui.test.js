'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { VoxelWorld } = require('../src/gtui/voxel-world');
const { BrailleRenderer } = require('../src/gtui/renderer');
const { generateTestScene } = require('../src/gtui/test-scene');
const { SgrMouseLook } = require('../src/gtui/mouse-look');
const { KeyboardControls } = require('../src/gtui/keyboard-controls');
const { BotBridge, minecraftMaterial, wrapAngle, mineflayerYawToViewYaw, viewYawToMineflayerYaw, snapshotEntities } = require('../src/gtui/bot-bridge');
const { normalizeKeyName, mapMovementKey } = require('../src/gtui/input-map');
const { terminalWidth, wrapTerminalLine } = require('../src/terminal/text-layout');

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


test('terminal movement directions latch so sequential W+A produces a diagonal', () => {
  const controls = new KeyboardControls();
  controls.press('w', 1000);
  controls.press('a', 1020);
  const state = controls.snapshot(1030);
  assert.equal(state.forward, 1);
  assert.equal(state.strafe, -1);
  assert.equal(controls.movementLabel(), 'FWD+LEFT');
});

test('terminal movement direction can be reversed and X stops all axes', () => {
  const controls = new KeyboardControls();
  controls.press('w', 1000);
  controls.press('a', 1010);
  controls.press('s', 1020);
  const reversed = controls.snapshot(1030);
  assert.equal(reversed.forward, -1);
  assert.equal(reversed.strafe, -1);
  controls.press('x', 1040);
  const stopped = controls.snapshot(1050);
  assert.equal(stopped.forward, 0);
  assert.equal(stopped.strafe, 0);
  assert.equal(controls.movementLabel(), 'STOP');
});

test('arrow camera input stays active for a short lease and expires', () => {
  const controls = new KeyboardControls({ lookLeaseMs: 120 });
  controls.press('left', 1000);
  assert.equal(controls.snapshot(1050).lookYaw, -1);
  assert.equal(controls.snapshot(1121).lookYaw, 0);
  controls.press('up', 1200);
  assert.equal(controls.snapshot(1210).lookPitch, 1);
});

test('jump is a one-update action while sprint and sneak use short leases', () => {
  const controls = new KeyboardControls({ sprintLeaseMs: 180, sneakLeaseMs: 180 });
  controls.press('space', 1000);
  controls.press('r', 1000);
  controls.press('f', 1000);
  const first = controls.snapshot(1010);
  assert.equal(first.jump, true);
  assert.equal(first.sprint, true);
  assert.equal(first.sneak, true);
  const second = controls.snapshot(1020);
  assert.equal(second.jump, false);
  assert.equal(second.sprint, true);
  assert.equal(second.sneak, true);
  const expired = controls.snapshot(1190);
  assert.equal(expired.sprint, false);
  assert.equal(expired.sneak, false);
});


test('live Mineflayer block names map to terminal renderer materials', () => {
  assert.equal(minecraftMaterial('air'), null);
  assert.equal(minecraftMaterial('oak_leaves'), 'leaves');
  assert.equal(minecraftMaterial('grass_block'), 'grass');
  assert.equal(minecraftMaterial('oak_log'), 'wood');
  assert.equal(minecraftMaterial('water'), 'water');
  assert.equal(minecraftMaterial('diamond_ore'), 'ore');
});

test('GTUI yaw wrapping keeps angles within the Mineflayer camera range', () => {
  assert.ok(wrapAngle(5 * Math.PI) <= Math.PI);
  assert.ok(wrapAngle(-5 * Math.PI) >= -Math.PI);
});

test('GTUI bridge forwards combined movement controls and releases them on stop', () => {
  const states = new Map();
  let looked = null;
  const fakeBot = {
    username: 'testbot',
    entity: { position: { x: 0, y: 64, z: 0 }, yaw: 0, pitch: 0 },
    world: new (require('node:events').EventEmitter)(),
    setControlState(name, value) { states.set(name, value); },
    getControlState(name) { return states.get(name) || false; },
    look(yaw, pitch, force) { looked = { yaw, pitch, force }; return Promise.resolve(); },
    blockAt() { return null; },
    game: { dimension: 'overworld', minY: -64, height: 384 }
  };
  const bridge = new BotBridge(fakeBot, { isReady: () => true, socketPath: '/tmp/filbot-bridge-test-unused.sock' });
  bridge.handleCommand({ type: 'control', control: 'forward', state: true });
  bridge.handleCommand({ type: 'control', control: 'left', state: true });
  assert.equal(states.get('forward'), true);
  assert.equal(states.get('left'), true);
  bridge.handleCommand({ type: 'look', yaw: 0, pitch: 0.25 });
  assert.ok(Math.abs(looked.yaw) < 1e-9);
  assert.equal(looked.pitch, 0.25);
  assert.equal(looked.force, true);
  bridge.handleCommand({ type: 'stop' });
  assert.equal(states.get('forward'), false);
  assert.equal(states.get('left'), false);
});

test('VoxelWorld clear removes the previous live chunk snapshot', () => {
  const world = new VoxelWorld();
  world.setBlock(1, 2, 3, 'stone');
  world.clear();
  assert.equal(world.size, 0);
  assert.equal(world.getBlock(1, 2, 3), null);
});


test('live bridge snapshots nearby blocks from Mineflayer blockAt', async () => {
  const { EventEmitter } = require('node:events');
  const messages = [];
  const position = {
    x: 0.5, y: 64, z: 0.5,
    offset(dx, dy, dz) {
      return { x: this.x + dx, y: this.y + dy, z: this.z + dz };
    }
  };
  const fakeBot = {
    username: 'testbot',
    entity: { position, yaw: Math.PI / 2, pitch: 0 },
    world: new EventEmitter(),
    game: { dimension: 'overworld', minY: 0, height: 256 },
    blockAt(point) {
      if (Math.floor(point.x) === 0 && Math.floor(point.y) === 64 && Math.floor(point.z) === 0) {
        return { name: 'grass_block' };
      }
      return null;
    },
    setControlState() {},
    getControlState() { return false; },
    look() { return Promise.resolve(); }
  };
  const bridge = new BotBridge(fakeBot, {
    isReady: () => true,
    radius: 4,
    below: 2,
    above: 2
  });
  bridge.client = {
    destroyed: false,
    writable: true,
    writableLength: 0,
    write(line) {
      messages.push(JSON.parse(line));
      return true;
    }
  };

  await bridge.refreshWorld();
  const snapshot = messages.find(message => message.type === 'world');
  assert.ok(snapshot);
  assert.ok(snapshot.blocks.some(block =>
    block[0] === 0 && block[1] === 64 && block[2] === 0 && block[3] === 'grass'
  ));
  assert.equal(bridge.lastBlockCount, 1);
  bridge.client = null;
});


test('Mineflayer yaw is transferred to and from the GTUI camera without a 90-degree offset', () => {
  assert.equal(mineflayerYawToViewYaw(0), 0);
  assert.ok(Math.abs(mineflayerYawToViewYaw(Math.PI / 2) - Math.PI / 2) < 1e-9);
  assert.equal(viewYawToMineflayerYaw(0), 0);
  assert.ok(Math.abs(viewYawToMineflayerYaw(-Math.PI / 2) + Math.PI / 2) < 1e-9);
});

test('GTUI keyboard map assigns D to right strafe and prefers typed letter over key alias', () => {
  assert.equal(mapMovementKey(normalizeKeyName('d', { name: 'right' })), 'right');
  assert.equal(mapMovementKey(normalizeKeyName('w', { name: 'up' })), 'forward');
  assert.equal(mapMovementKey('a'), 'left');
  assert.equal(mapMovementKey('s'), 'back');
});

test('live entity snapshots include nearby player and mob names but exclude the bot', () => {
  const botEntity = { id: 1, position: { x: 0, y: 64, z: 0 } };
  const bot = {
    entities: {
      1: botEntity,
      2: { id: 2, type: 'player', username: 'Alice', position: { x: 2, y: 64, z: -2 }, height: 1.8 },
      3: { id: 3, type: 'mob', name: 'zombie', position: { x: 3, y: 64, z: -1 }, height: 1.95 },
      4: { id: 4, type: 'mob', name: 'far', position: { x: 100, y: 64, z: 100 } }
    }
  };
  const entities = snapshotEntities(bot, botEntity, 12);
  assert.equal(entities.length, 2);
  assert.equal(entities[0].name, 'Alice');
  assert.equal(entities[0].type, 'player');
  assert.equal(entities[1].name, 'zombie');
});

test('terminal entity overlay prints a nearby player name over the voxel view', () => {
  const renderer = new BrailleRenderer({ maxDistance: 12, maxRaySamples: 256 });
  const frame = renderer.render(new VoxelWorld(), {
    position: { x: 0.5, y: 2.62, z: 0.5 }, yaw: 0, pitch: 0
  }, 40, 16, [{
    id: 2, type: 'player', name: 'Alice', x: 0.5, y: 0, z: -5, height: 1.8
  }]);
  const plainFrame = frame.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '');
  assert.match(plainFrame, /PAlice/);
  assert.match(frame, /255;230;120/);
});

test('terminal line wrapping respects wide and combining Unicode characters', () => {
  assert.equal(terminalWidth('سلام'), 4);
  assert.equal(terminalWidth('e\u0301'), 1);
  assert.equal(terminalWidth('界'), 2);
  const wrapped = wrapTerminalLine('hello 界世界 and سلام', 8);
  assert.ok(wrapped.length > 1);
  assert.ok(wrapped.every(line => terminalWidth(line) <= 8));
});
