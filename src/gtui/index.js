'use strict';

const net = require('node:net');
const { performance } = require('node:perf_hooks');
const { VoxelWorld } = require('./voxel-world');
const { BrailleRenderer } = require('./renderer');
const { getSocketPath } = require('./bot-bridge');
const { mapMovementKey, cameraYawDelta } = require('./input-map');
const { TerminalInputParser } = require('./keyboard-input');
const { TerminalMovementController } = require('./movement-controller');

const EYE_HEIGHT = 1.62;
const MAX_INPUT_BUFFER = 8 * 1024 * 1024;

function printHelp() {
  process.stdout.write([
    'GTUI — live Mineflayer terminal viewer',
    '',
    'Start FILbot in another terminal and wait until it has spawned:',
    '  ./start --host HOST [--port PORT] [--username NAME]',
    'Then run in this terminal:',
    '  ./GTUI.sh',
    '',
    'W/A/S/D move; Kitty terminals support held combinations, older terminals use short single-key pulses',
    'SPACE jump, R sprint, F sneak, X stop, arrows look, Q/ESC detach',
    'Aspect override when needed: GTUI_CELL_ASPECT=0.625 ./GTUI.sh',
    'ARROWS look, Q/ESC detach the viewer and release all movement.',
    ''
  ].join('\n'));
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  printHelp();
  process.exit(0);
}

if (!process.stdin.isTTY || !process.stdout.isTTY || typeof process.stdin.setRawMode !== 'function') {
  process.stderr.write('GTUI needs an interactive terminal (TTY).\n');
  process.exit(1);
}

const socketPath = getSocketPath();
const world = new VoxelWorld();
const configuredCellAspect = Number(process.env.GTUI_CELL_ASPECT);
const renderer = new BrailleRenderer({
  maxDistance: 18,
  verticalFov: 72,
  fogDistance: 15,
  maxRaySamples: 8192,
  cellAspect: Number.isFinite(configuredCellAspect) && configuredCellAspect > 0
    ? configuredCellAspect : 0.5
});
const camera = {
  position: { x: 0, y: EYE_HEIGHT, z: 0 },
  yaw: 0,
  pitch: 0
};

let connected = false;
let terminalActive = false;
let stopped = false;
let username = 'FILbot';
let dimension = 'unknown';
let health = null;
let food = null;
let blockCount = 0;
let entities = [];
let worldSnapshotReceived = false;
let lastInput = '—';
let keyboardMode = 'PULSE';
let cellSize = null;

let fps = 0;
let frames = 0;
let fpsWindowStart = performance.now();
let lastRender = 0;
let timer = null;
let inputBuffer = '';
let socket = null;

function send(payload) {
  if (!socket || socket.destroyed || !socket.writable) return;
  socket.write(JSON.stringify(payload) + '\n');
}

const movementController = new TerminalMovementController(send);

const inputParser = new TerminalInputParser({
  onKey: handleKeyEvent,
  onProtocol(info) {
    if (info.supported) {
      keyboardMode = 'KITTY';
      lastInput = 'KITTY KEY EVENTS';
    } else {
      keyboardMode = 'PULSE';
      lastInput = 'LEGACY KEY INPUT';
    }
    draw();
  },
  onCellSize(size) {
    cellSize = size;
    renderer.setCellSize(size.width, size.height);
    lastInput = 'CELL ' + size.width + 'x' + size.height;
    draw();
  }
});

function handleKeyEvent(event) {
  const name = event.key;
  if (event.protocol) keyboardMode = 'KITTY';
  if (event.ctrl && name === 'c') return shutdown();
  if (name === 'q' || name === 'escape') {
    if (event.event !== 'release') shutdown();
    return;
  }

  if (name === 'x' && event.event !== 'release') {
    movementController.stop();
    lastInput = 'X → STOP';
    draw();
    return;
  }

  const control = mapMovementKey(name);
  if (control) {
    handleMovementKey(name, control, event);
    return;
  }

  if (name === 'left' || name === 'right' || name === 'up' || name === 'down') {
    if (event.event === 'release') return;
    const yawStep = 0.075;
    const pitchStep = 0.06;
    camera.yaw += cameraYawDelta(name, yawStep);
    if (name === 'up') camera.pitch = Math.min(1.25, camera.pitch + pitchStep);
    else if (name === 'down') camera.pitch = Math.max(-1.25, camera.pitch - pitchStep);
    send({ type: 'look', yaw: camera.yaw, pitch: camera.pitch });
    lastInput = 'LOOK ' + name.toUpperCase();
  }
}

function handleMovementKey(name, control, event) {
  movementController.handle(name, control, event, keyboardMode);
  if (keyboardMode === 'KITTY' && event.protocol) {
    lastInput = event.event === 'release'
      ? 'UP ' + name.toUpperCase()
      : 'HOLD ' + Array.from(movementController.heldControls)
        .map(item => item.toUpperCase()).join('+');
  } else {
    lastInput = (control === 'jump' ? 'JUMP' : 'PULSE') +
      ' ' + name.toUpperCase() + ' → ' + control.toUpperCase();
  }
}

function onTerminalData(chunk) {
  inputParser.push(chunk);
}

function enterTerminal() {
  if (terminalActive || stopped) return;
  terminalActive = true;
  process.stdin.setEncoding('utf8');
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('data', onTerminalData);
  process.stdout.write('\u001b[?1049h\u001b[?7l\u001b[?25l\u001b[2J\u001b[H' +
    '\u001b[>11u' + // request key press/repeat/release events for printable keys
    '\u001b[?u' + '\u001b[16t'); // query keyboard flags and terminal cell pixel size
  process.stdout.on('resize', draw);
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  timer = setInterval(() => {
    const now = performance.now();
    if (now - fpsWindowStart >= 1000) {
      fps = frames;
      frames = 0;
      fpsWindowStart = now;
    }
    if (now - lastRender >= 50) {
      draw();
      lastRender = now;
      frames += 1;
    }
  }, 16);
  draw();
}

function applyState(state) {
  if (![state.x, state.y, state.z, state.yaw, state.pitch].every(Number.isFinite)) return;
  camera.position = {
    x: state.x,
    y: state.y + EYE_HEIGHT,
    z: state.z
  };
  camera.yaw = state.yaw;
  camera.pitch = state.pitch;
  health = state.health;
  food = state.food;
  dimension = state.dimension || dimension;
  if (Number.isFinite(state.blockCount)) blockCount = state.blockCount;
  entities = Array.isArray(state.entities) ? state.entities.slice(0, 64) : [];
}

function handleMessage(message) {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'error') {
    process.stderr.write('GTUI could not attach: ' + message.message + '\n');
    shutdown(false);
    return;
  }
  if (message.type === 'hello') {
    username = message.username || username;
    dimension = message.dimension || dimension;
    connected = true;
    enterTerminal();
    return;
  }
  if (message.type === 'state') {
    applyState(message);
    return;
  }
  if (message.type === 'world') {
    worldSnapshotReceived = true;
    world.clear();
    for (const entry of Array.isArray(message.blocks) ? message.blocks : []) {
      if (!Array.isArray(entry) || entry.length < 4) continue;
      const [x, y, z, material] = entry;
      try { world.setBlock(x, y, z, material); } catch (_) {}
    }
    blockCount = world.size;
    draw();
    return;
  }
  if (message.type === 'block') {
    if (![message.x, message.y, message.z].every(Number.isInteger)) return;
    world.setBlock(message.x, message.y, message.z, message.material || null);
    blockCount = world.size;
    return;
  }
  if (message.type === 'offline') {
    process.stderr.write('\nFILbot disconnected: ' + (message.reason || 'session ended') + '\n');
    shutdown(false);
  }
}


function draw() {
  if (!terminalActive || stopped) return;
  const columns = Math.max(1, process.stdout.columns || 80);
  const terminalRows = Math.max(3, process.stdout.rows || 24);
  const viewRows = Math.max(1, terminalRows - 2);
  const image = renderer.render(world, camera, columns, viewRows, entities);
  const position = camera.position;
  const positionText = 'XYZ ' + position.x.toFixed(2) + ' / ' +
    (position.y - EYE_HEIGHT).toFixed(2) + ' / ' + position.z.toFixed(2);
  const status = '\u001b[1;38;2;120;200;145m GTUI LIVE \u001b[0m' +
    '\u001b[38;2;150;165;180m  ' + username +
    '  ' + dimension +
    '  ' + positionText +
    '  BLOCKS ' + blockCount +
    '  ENTITIES ' + entities.length +
    '  INPUT ' + keyboardMode +
    (cellSize ? ' CELL ' + cellSize.width + 'x' + cellSize.height : '') +
    '  KEY ' + lastInput +
    '  HP ' + (health === null ? '?' : health) +
    '  FOOD ' + (food === null ? '?' : food) +
    '  ' + fps + ' FPS \u001b[0m';
  const controls = '\u001b[38;2;190;190;190m' +
    (keyboardMode === 'KITTY'
      ? 'HOLD W/A/S/D (combine freely)  RELEASE to stop  X all stop'
      : 'W/A/S/D = short single-direction pulse  no diagonal  X stop') +
    '  SPACE jump  R sprint  F sneak  ARROWS look  Q detach\u001b[0m';
  const waiting = world.size ? '' : worldSnapshotReceived
    ? '\n\u001b[38;2;220;190;110mWorld snapshot received; no nearby loaded blocks are renderable yet.\u001b[0m'
    : '\n\u001b[38;2;220;190;110mWaiting for the world bridge snapshot...\u001b[0m';
  process.stdout.write('\u001b[H' + image + '\n' + status + controls + waiting + '\u001b[0m');
}

function shutdown(release = true) {
  if (stopped) return;
  stopped = true;
  if (timer) clearInterval(timer);
  if (release && connected) send({ type: 'stop' });
  if (terminalActive) {
    process.stdin.removeListener('data', onTerminalData);
    process.stdout.removeListener('resize', draw);
    inputParser.destroy();
    try {
      process.stdin.setRawMode(false);
      process.stdin.pause();
    } catch (_) {}
    process.stdout.write('\u001b[<u' + '\u001b[?7h\u001b[0m\u001b[?25h\u001b[?1049l\n');
  }
  if (socket && !socket.destroyed) socket.end();
}

function failNoBot(error) {
  const details = error && error.code === 'ECONNREFUSED'
    ? 'The FILbot socket is stale or the bot process has stopped.'
    : 'No active, spawned FILbot session was found.';
  process.stderr.write(
    'GTUI requires a running FILbot session.\n' +
    details + '\n' +
    'Start the bot in another terminal with ./start --host HOST, wait for the spawn message, then run ./GTUI.sh here.\n'
  );
  process.exitCode = 1;
}

socket = net.createConnection({ path: socketPath });
socket.setEncoding('utf8');
socket.on('connect', () => {});
socket.on('data', chunk => {
  inputBuffer += chunk;
  if (inputBuffer.length > MAX_INPUT_BUFFER) {
    process.stderr.write('GTUI IPC frame exceeded the safe input limit.\n');
    return shutdown(false);
  }
  let newline;
  while ((newline = inputBuffer.indexOf('\n')) >= 0) {
    const line = inputBuffer.slice(0, newline);
    inputBuffer = inputBuffer.slice(newline + 1);
    if (!line.trim()) continue;
    try { handleMessage(JSON.parse(line)); } catch (error) {
      process.stderr.write('GTUI received invalid live data: ' + error.message + '\n');
    }
  }
});
socket.once('error', error => {
  if (!connected) failNoBot(error);
  else process.stderr.write('GTUI connection error: ' + error.message + '\n');
});
socket.once('close', () => {
  if (!stopped && connected) {
    process.stderr.write('\nThe FILbot session ended; GTUI is closing.\n');
    shutdown(false);
  }
});
