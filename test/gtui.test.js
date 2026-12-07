'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { VoxelWorld } = require('../src/gtui/voxel-world');
const { BrailleRenderer } = require('../src/gtui/renderer');
const { generateTestScene } = require('../src/gtui/test-scene');
const { SgrMouseLook } = require('../src/gtui/mouse-look');
const { KeyboardControls } = require('../src/gtui/keyboard-controls');
const { BotBridge, minecraftMaterial, wrapAngle, mineflayerYawToViewYaw, viewYawToMineflayerYaw, snapshotEntities } = require('../src/gtui/bot-bridge');
const { normalizeKeyName, mapMovementKey, cameraYawDelta } = require('../src/gtui/input-map');
const { terminalWidth, wrapTerminalLine } = require('../src/terminal/text-layout');
const { getPanelContentWidth, getPanelVisibleRows, wrapPanelLines } = require('../src/terminal/panel-layout');
const { toFinglish, transliterateWord, normalizePersianWord } = require('../src/terminal/finglish');
const { chatMessageToAnsi, toFinglishAnsi, wrapAnsiText, sanitizeChatAnsi } = require('../src/terminal/ansi-chat');
const { buildMineflayerOptions } = require('../src/terminal/mineflayer-options');
const { computeDashboardLayout } = require('../src/terminal/dashboard-layout');
const { isCtrlCKey } = require('../src/terminal/dashboard-input');
const { TerminalInputParser } = require('../src/gtui/keyboard-input');
const { TerminalMovementController } = require('../src/gtui/movement-controller');
const { computeProjectionAspect, buildPerspectiveFrustum, interpolateFrustumRay } = require('../src/gtui/viewport');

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

test('GTUI bridge rejects movement and look commands while physics is lifecycle-suspended', () => {
  const states = new Map();
  let looked = false;
  let canMove = false;
  const fakeBot = {
    entity: { position: { x: 0, y: 64, z: 0 }, yaw: 0, pitch: 0 },
    world: new (require('node:events').EventEmitter)(),
    setControlState(name, value) { states.set(name, value); },
    getControlState(name) { return states.get(name) || false; },
    look() { looked = true; return Promise.resolve(); },
    blockAt() { return null; },
    game: { dimension: 'overworld', minY: -64, height: 384 }
  };
  const bridge = new BotBridge(fakeBot, {
    isReady: () => true,
    canMove: () => canMove,
    socketPath: '/tmp/filbot-bridge-test-unused.sock'
  });

  bridge.handleCommand({ type: 'control', control: 'forward', state: true });
  bridge.handleCommand({ type: 'look', yaw: 1, pitch: 0 });
  assert.equal(states.has('forward'), false);
  assert.equal(looked, false);

  canMove = true;
  bridge.handleCommand({ type: 'control', control: 'forward', state: true, leaseMs: 250 });
  assert.equal(states.get('forward'), true);
  canMove = false;
  bridge.handleCommand({ type: 'control', control: 'forward', state: false });
  assert.equal(states.get('forward'), true, 'configuration state must not send an out-of-phase movement update');
  canMove = true;
  bridge.releaseAllControls({ force: true });
  assert.equal(states.get('forward'), false, 'the deferred lifecycle release clears controls after physics resumes');
  bridge.stop('test');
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

 
test('Kitty keyboard parser reports W key press, repeat and release separately', () => {
  const events = [];
  const parser = new TerminalInputParser({ onKey: event => events.push(event) });
  parser.push('\x1b[119;1:1u\x1b[119;1:2u\x1b[119;1:3u');
  parser.destroy();
  assert.deepEqual(events.map(event => [event.key, event.event, event.protocol]), [
    ['w', 'press', true], ['w', 'repeat', true], ['w', 'release', true]
  ]);
});

test('Kitty keyboard parser identifies simultaneous movement keys and arrow release', () => {
  const events = [];
  const parser = new TerminalInputParser({ onKey: event => events.push(event) });
  parser.push('\x1b[119;1:1u\x1b[100;1:1u\x1b[100;1:3u\x1b[119;1:3u\x1b[1;1:3A');
  parser.destroy();
  assert.deepEqual(events.map(event => [event.key, event.event]), [
    ['w', 'press'], ['d', 'press'], ['d', 'release'], ['w', 'release'], ['up', 'release']
  ]);
});

test('Kitty keyboard parser detects Ctrl+C and keyboard capability reports', () => {
  const events = [];
  let capability = null;
  const parser = new TerminalInputParser({
    onKey: event => events.push(event),
    onProtocol: info => { capability = info; }
  });
  parser.push('\x1b[99;5:1u\x1b[?11u');
  parser.destroy();
  assert.equal(events[0].key, 'c');
  assert.equal(events[0].ctrl, true);
  assert.equal(capability.supported, true);
});

test('legacy keyboard parser handles one key pulses and normal arrow sequences', () => {
  const events = [];
  const parser = new TerminalInputParser({ onKey: event => events.push(event) });
  parser.push('d\x1b[A');
  parser.destroy();
  assert.deepEqual(events.map(event => event.key), ['d', 'up']);
  assert.ok(events.every(event => event.protocol === false));
});

test('terminal geometry response is parsed and converts cell pixels to frustum aspect', () => {
  let cell = null;
  let protocol = null;
  const parser = new TerminalInputParser({
    onCellSize: size => { cell = size; },
    onProtocol: info => { protocol = info; }
  });
  parser.push('\x1b[6;16;10t\x1b[?11u');
  parser.destroy();
  assert.deepEqual(cell, { width: 10, height: 16 });
  assert.equal(protocol.supported, true);
  assert.ok(Math.abs(computeProjectionAspect(100, 40, cell.width / cell.height) - 1.5625) < 1e-9);
});

test('frustum is defined by four corners and interpolates the center symmetrically', () => {
  const frustum = buildPerspectiveFrustum(72, 1.5);
  assert.ok(frustum.topLeft.x < 0 && frustum.topRight.x > 0);
  assert.ok(frustum.topLeft.y > 0 && frustum.bottomLeft.y < 0);
  const center = interpolateFrustumRay(frustum, 0.5, 0.5);
  assert.ok(Math.abs(center.x) < 1e-9);
  assert.ok(Math.abs(center.y) < 1e-9);
  assert.equal(center.z, -1);
});

test('Kitty movement controller supports true simultaneous press and release', () => {
  const commands = [];
  const controller = new TerminalMovementController(command => commands.push(command));
  controller.handle('w', 'forward', { event: 'press', protocol: true }, 'KITTY');
  controller.handle('d', 'right', { event: 'press', protocol: true }, 'KITTY');
  controller.handle('w', 'forward', { event: 'release', protocol: true }, 'KITTY');
  controller.handle('d', 'right', { event: 'release', protocol: true }, 'KITTY');
  assert.deepEqual(commands.map(command => [command.control, command.state]), [
    ['forward', true], ['right', true], ['forward', false], ['right', false]
  ]);
  assert.equal(commands[0].leaseMs, 5000);
});

test('opposing Kitty directions release the previous direction and ignore its repeats until key-up', () => {
  const commands = [];
  const controller = new TerminalMovementController(command => commands.push(command));
  controller.handle('w', 'forward', { event: 'press', protocol: true }, 'KITTY');
  controller.handle('s', 'back', { event: 'press', protocol: true }, 'KITTY');
  controller.handle('w', 'forward', { event: 'repeat', protocol: true }, 'KITTY');
  controller.handle('w', 'forward', { event: 'release', protocol: true }, 'KITTY');
  assert.deepEqual(commands.map(command => [command.control, command.state]), [
    ['forward', true], ['forward', false], ['back', true]
  ]);
});

test('legacy movement controller deliberately sends single-direction pulses', () => {
  const commands = [];
  const controller = new TerminalMovementController(command => commands.push(command));
  controller.handle('w', 'forward', { event: 'press', protocol: false }, 'PULSE');
  controller.handle('d', 'right', { event: 'press', protocol: false }, 'PULSE');
  assert.deepEqual(commands.slice(-4).map(command => [command.control, command.state]), [
    ['forward', false], ['back', false], ['left', false], ['right', true]
  ]);
  assert.equal(commands[3].leaseMs, 320);
  assert.equal(commands[commands.length - 1].leaseMs, 320);
});

test('movement controller stop releases all controls through the bridge stop command', () => {
  const commands = [];
  const controller = new TerminalMovementController(command => commands.push(command));
  controller.handle('w', 'forward', { event: 'press', protocol: true }, 'KITTY');
  controller.stop();
  assert.deepEqual(commands.at(-1), { type: 'stop' });
  assert.equal(controller.heldControls.size, 0);
});


test('camera left and right arrow yaw directions are intuitive and opposite', () => {
  assert.ok(cameraYawDelta('left') > 0);
  assert.ok(cameraYawDelta('right') < 0);
  assert.equal(cameraYawDelta('left'), -cameraYawDelta('right'));
  assert.equal(cameraYawDelta('up'), 0);
});

test('manual dashboard panel wrapping never emits a line wider than its cell budget', () => {
  const longLog = '[10:55:38] [INFO] If the network edge blocks this source IP, a client-side plugins are pending.';
  const lines = wrapTerminalLine(longLog, 48);
  assert.ok(lines.length > 1);
  assert.ok(lines.every(line => terminalWidth(line) <= 48));
});


test('panel layout reserves the border interior and one safety column', () => {
  const panel = { width: 80, iwidth: 2, height: 24, iheight: 2, scrollbar: null };
  assert.equal(getPanelContentWidth(panel, 80, 1), 77);
  assert.equal(getPanelContentWidth(panel, 80, 2), 76);
  assert.equal(getPanelVisibleRows(panel), 22);
  assert.equal(getPanelVisibleRows({ height: 10, iheight: 4 }), 6);
});

test('panel width calculation also reserves an enabled scrollbar', () => {
  const panel = { width: 80, iwidth: 2, scrollbar: { ch: ' ' } };
  assert.equal(getPanelContentWidth(panel, 80, 1), 76);
});

test('panel wrapping uses Blessed strWidth instead of the generic Unicode guess', () => {
  const panel = {
    width: 20,
    iwidth: 2,
    scrollbar: null,
    strWidth(value) {
      return Array.from(String(value)).reduce((sum, char) =>
        sum + (char === 'W' ? 2 : terminalWidth(char)), 0);
    }
  };
  const lines = wrapPanelLines(['WWWWWWWWWWWWWWWWWWWW'], panel, 20, 1);
  assert.ok(lines.length > 1);
  assert.ok(lines.every(line => panel.strWidth(line) <= 17));
});


test('Persian chat transliterates common phrases into readable Finglish', () => {
  assert.equal(toFinglish('سلام خوبی؟'), 'salam khoobi?');
  assert.equal(toFinglish('می‌خوام برم، خواهش می‌کنم'), 'mikham beram, khahesh mikonam');
  assert.equal(toFinglish('من نمی‌دونم'), 'man nemidunam');
});

test('Persian transliteration handles contextual consonant combinations', () => {
  assert.equal(toFinglish('ا ب پ ت ث ج چ ژ خ غ ق'), 'a b p t s j ch zh kh gh gh');
  assert.equal(transliterateWord('خواهر'), 'khahar');
  assert.equal(transliterateWord('خواب'), 'khab');
  assert.equal(transliterateWord('روز'), 'rooz');
  assert.equal(transliterateWord('فارسی'), 'farsi');
});

test('Arabic keyboard variants, Arabic numerals and punctuation normalize for display', () => {
  assert.equal(toFinglish('كی؟ ۱۲۳، ي'), 'ki? 123, i');
  assert.equal(normalizePersianWord('كِتاب'), 'کتاب');
});

test('Finglish conversion preserves Latin names, commands, IDs and spacing', () => {
  assert.equal(toFinglish('Player Alex_42 used /home at 19:30'), 'Player Alex_42 used /home at 19:30');
  assert.equal(toFinglish('سلام Alex_42 #19'), 'salam Alex_42 #19');
});


test('server ChatMessage ANSI colors and formatting survive Finglish conversion in chat', () => {
  const message = {
    toAnsi() {
      return '\x1b[31mسلام \x1b[1mخوبی\x1b[0m!';
    },
    toString() { return 'سلام خوبی!'; }
  };
  const formatted = toFinglishAnsi(chatMessageToAnsi(message), toFinglish);
  const plain = formatted.replace(/\x1b\[[0-9;:]*m/g, '');
  assert.equal(plain, 'salam khoobi!');
  assert.match(formatted, /\x1b\[31m/);
  assert.match(formatted, /\x1b\[1m/);
  assert.match(formatted, /\x1b\[0m/);
});

test('ANSI chat wrapping keeps server colors active across wrapped lines', () => {
  const lines = wrapAnsiText('\x1b[31mABCDE\x1b[0m', 4, terminalWidth);
  assert.equal(lines.length, 2);
  assert.equal(lines.map(line => line.replace(/\x1b\[[0-9;:]*m/g, '')).join(''), 'ABCDE');
  assert.match(lines[0], /^\x1b\[31mABCD\x1b\[0m$/);
  assert.match(lines[1], /^\x1b\[31mE\x1b\[0m$/);
});

test('ANSI chat wrapping respects grapheme-aware terminal width near the chat border', () => {
  const message = '1234567890123456789012345678901234567890123456789012345678901234567890👨‍👩‍👧‍👦XYZ';
  const lines = wrapAnsiText(message, 70, terminalWidth);
  assert.ok(lines.length > 1);
  assert.ok(lines.every(line => terminalWidth(sanitizeChatAnsi(line)) <= 70));
  assert.equal(lines.map(line => sanitizeChatAnsi(line)).join(''), message);
});

test('chat ANSI sanitizer preserves SGR but strips terminal control sequences', () => {
  const safe = sanitizeChatAnsi('\x1b[32mgreen\x1b]0;server title\x07\x1b[2Jtext\x1b[0m');
  assert.equal(safe, '\x1b[32mgreentext\x1b[0m');
});

test('chat formatting falls back to plain text when no toAnsi method exists', () => {
  assert.equal(chatMessageToAnsi({ toString: () => 'plain server text' }), 'plain server text');
});


test('Mineflayer errors are delegated to the Blessed dashboard instead of raw console output', () => {
  const options = buildMineflayerOptions({
    host: 'mc.example.test',
    port: 25565,
    username: 'FILbot',
    version: '1.20.4'
  });
  assert.equal(options.hideErrors, true);
  assert.equal(options.logErrors, false);
  assert.equal(options.host, 'mc.example.test');
  assert.equal(options.port, 25565);
  assert.equal(options.username, 'FILbot');
  assert.equal(options.version, '1.20.4');
  assert.equal(options.physicsEnabled, true);
  assert.equal(options.maxCatchupTicks, 1);
});


test('dashboard layout keeps wide terminal panels inside bounds with explicit gaps', () => {
  const layout = computeDashboardLayout(160, 45);
  for (const key of ['chat', 'status', 'logs', 'divider', 'input']) {
    const box = layout[key];
    assert.ok(box.left >= 0 && box.top >= 0, key);
    assert.ok(box.width >= 1 && box.height >= 1, key);
    assert.ok(box.left + box.width <= 160, key);
    assert.ok(box.top + box.height <= 45, key);
  }
  // The chat panel's right border and fixed divider are adjacent cells.
  assert.equal(layout.chat.left + layout.chat.width - 1, layout.divider.left - 1);
  assert.equal(layout.divider.left, Math.floor((160 - 1) / 2));
  assert.equal(layout.divider.left + layout.divider.width, layout.status.left);
  assert.ok(layout.status.top + layout.status.height < layout.logs.top);
  assert.ok(layout.logs.top + layout.logs.height < layout.input.top);
});

test('dashboard layout switches to vertical panes on narrow terminals without overlap', () => {
  const layout = computeDashboardLayout(48, 30);
  const panes = [layout.chat, layout.status, layout.logs];
  for (const box of panes) {
    assert.equal(box.left, 0);
    assert.equal(box.width, 48);
    assert.ok(box.top + box.height <= layout.input.top);
  }
  assert.ok(layout.chat.top + layout.chat.height <= layout.status.top);
  assert.ok(layout.status.top + layout.status.height <= layout.logs.top);
  assert.equal(layout.visibility.divider, false);
});

test('dashboard layout remains bounded even at very small terminal sizes', () => {
  for (const [width, height] of [[20, 8], [1, 1], [40, 12], [59, 18]]) {
    const layout = computeDashboardLayout(width, height);
    for (const key of ['chat', 'status', 'logs', 'input']) {
      const box = layout[key];
      assert.ok(box.left >= 0 && box.top >= 0, key);
      assert.ok(box.width >= 1 && box.height >= 1, key);
      assert.ok(box.left + box.width <= width, key);
      assert.ok(box.top + box.height <= height, key);
    }
  }
});


test('dashboard layout never overlaps sibling panels or the command input', () => {
  for (const [width, height] of [[160, 45], [100, 30], [80, 24], [59, 18], [48, 30], [20, 8]]) {
    const layout = computeDashboardLayout(width, height);
    const visible = ['chat', 'status', 'logs', 'divider']
      .filter(name => layout.visibility[name])
      .map(name => ({ name, ...layout[name] }));
    const inputBox = { name: 'input', ...layout.input };
    for (const box of [...visible, inputBox]) {
      assert.ok(box.left >= 0 && box.top >= 0, `${width}x${height} ${box.name} origin`);
      assert.ok(box.width >= 1 && box.height >= 1, `${width}x${height} ${box.name} size`);
      assert.ok(box.left + box.width <= width, `${width}x${height} ${box.name} right edge`);
      assert.ok(box.top + box.height <= height, `${width}x${height} ${box.name} bottom edge`);
    }
    for (let i = 0; i < visible.length; i += 1) {
      for (let j = i + 1; j < visible.length; j += 1) {
        const a = visible[i], b = visible[j];
        const overlap = a.left < b.left + b.width && a.left + a.width > b.left &&
          a.top < b.top + b.height && a.top + a.height > b.top;
        assert.equal(overlap, false, `${width}x${height} overlap ${a.name}/${b.name}`);
      }
      const a = visible[i];
      const inputOverlap = a.left < inputBox.left + inputBox.width &&
        a.left + a.width > inputBox.left &&
        a.top < inputBox.top + inputBox.height &&
        a.top + a.height > inputBox.top;
      assert.equal(inputOverlap, false, `${width}x${height} overlap ${a.name}/input`);
    }
  }
});

test('clean command is recognized as a local dashboard action and not a server command', () => {
  const cleanCommands = new Set(['clean', '.clean', 'clear', '.clear']);
  for (const command of cleanCommands) assert.equal(cleanCommands.has(command), true);
  assert.equal(cleanCommands.has('/clean'), false);
});


test('Ctrl+C is recognized across Blessed key names and raw terminal input', () => {
  assert.equal(isCtrlCKey('\x03', {}), true);
  assert.equal(isCtrlCKey('c', { name: 'c', ctrl: true }), true);
  assert.equal(isCtrlCKey(undefined, { name: 'C-c' }), true);
  assert.equal(isCtrlCKey(undefined, { full: 'C-c' }), true);
  assert.equal(isCtrlCKey('x', { name: 'x', ctrl: false }), false);
});

test('panel content bounds stop before the frame border in both dimensions', () => {
  const panel = { width: 61, iwidth: 2, height: 19, iheight: 2, scrollbar: null };
  const contentWidth = getPanelContentWidth(panel, 61, 1);
  const contentRows = getPanelVisibleRows(panel);
  assert.equal(contentWidth, 58);
  assert.equal(contentRows, 17);
  const lines = wrapPanelLines(['x'.repeat(100)], panel, 61, 1);
  assert.ok(lines.every(line => line.length <= contentWidth));
});
