'use strict';

const net = require('node:net');
const readline = require('node:readline');
const { performance } = require('node:perf_hooks');
const { VoxelWorld } = require('./voxel-world');
const { BrailleRenderer } = require('./renderer');
const { getSocketPath } = require('./bot-bridge');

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
    'W/A/S/D move the live bot, X stop, SPACE jump, R sprint, F sneak',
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
const renderer = new BrailleRenderer({
  maxDistance: 18,
  verticalFov: 72,
  fogDistance: 15,
  maxRaySamples: 4096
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

function enterTerminal() {
  if (terminalActive || stopped) return;
  terminalActive = true;
  readline.emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('keypress', keypress);
  process.stdout.write('\u001b[?1049h\u001b[?7l\u001b[?25l\u001b[2J\u001b[H');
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

function keypress(ch, key = {}) {
  const name = key.name || String(ch || '').toLowerCase();
  if (key.ctrl && name === 'c') return shutdown();
  if (name === 'q' || name === 'escape') return shutdown();

  if (name === 'x') {
    send({ type: 'stop' });
  } else if (name === 'w') {
    send({ type: 'control', control: 'forward', state: true });
  } else if (name === 's') {
    send({ type: 'control', control: 'back', state: true });
  } else if (name === 'a') {
    send({ type: 'control', control: 'left', state: true });
  } else if (name === 'd') {
    send({ type: 'control', control: 'right', state: true });
  } else if (name === 'space') {
    send({ type: 'control', control: 'jump', state: true });
  } else if (name === 'r') {
    send({ type: 'control', control: 'sprint', state: true });
  } else if (name === 'f') {
    send({ type: 'control', control: 'sneak', state: true });
  } else if (name === 'left' || name === 'right' || name === 'up' || name === 'down') {
    const yawStep = 0.075;
    const pitchStep = 0.06;
    if (name === 'left') camera.yaw -= yawStep;
    else if (name === 'right') camera.yaw += yawStep;
    else if (name === 'up') camera.pitch = Math.min(1.25, camera.pitch + pitchStep);
    else if (name === 'down') camera.pitch = Math.max(-1.25, camera.pitch - pitchStep);
    send({ type: 'look', yaw: camera.yaw, pitch: camera.pitch });
  }
}

function draw() {
  if (!terminalActive || stopped) return;
  const columns = Math.max(1, process.stdout.columns || 80);
  const terminalRows = Math.max(3, process.stdout.rows || 24);
  const viewRows = Math.max(1, terminalRows - 2);
  const image = renderer.render(world, camera, columns, viewRows);
  const position = camera.position;
  const positionText = 'XYZ ' + position.x.toFixed(2) + ' / ' +
    (position.y - EYE_HEIGHT).toFixed(2) + ' / ' + position.z.toFixed(2);
  const status = '\u001b[1;38;2;120;200;145m GTUI LIVE \u001b[0m' +
    '\u001b[38;2;150;165;180m  ' + username +
    '  ' + dimension +
    '  ' + positionText +
    '  BLOCKS ' + blockCount +
    '  HP ' + (health === null ? '?' : health) +
    '  FOOD ' + (food === null ? '?' : food) +
    '  ' + fps + ' FPS \u001b[0m';
  const controls = '\u001b[38;2;190;190;190mWASD move  X stop  SPACE jump  R sprint  F sneak  ARROWS look  Q detach\u001b[0m';
  const waiting = world.size ? '' : '\n\u001b[38;2;220;190;110mWaiting for nearby loaded chunks...\u001b[0m';
  process.stdout.write('\u001b[H' + image + '\n' + status + controls + waiting + '\u001b[0m');
}

function shutdown(release = true) {
  if (stopped) return;
  stopped = true;
  if (timer) clearInterval(timer);
  if (release && connected) send({ type: 'stop' });
  if (terminalActive) {
    process.stdin.removeListener('keypress', keypress);
    process.stdout.removeListener('resize', draw);
    try {
      process.stdin.setRawMode(false);
      process.stdin.pause();
    } catch (_) {}
    process.stdout.write('\u001b[?7h\u001b[0m\u001b[?25h\u001b[?1049l\n');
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
