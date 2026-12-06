'use strict';

const readline = require('node:readline');
const { performance } = require('node:perf_hooks');
const { generateTestScene } = require('./test-scene');
const { BrailleRenderer } = require('./renderer');

function printHelp() {
  process.stdout.write([
    'GTUI — 3D terminal renderer prototype',
    '',
    'Run: ./GTUI.sh',
    '',
    'W/A/S/D  move   SPACE jump   R sprint   F sneak',
    'MOUSE    look                 Q or ESC quit',
    '',
    'This prototype renders a procedural voxel scene. Minecraft world streaming',
    'and Mineflayer controls are the next integration stage.',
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

const world = generateTestScene();
const renderer = new BrailleRenderer({ maxDistance: 48, verticalFov: 72, fogDistance: 35 });
const camera = {
  position: { x: 0.5, y: 2.62, z: 10.5 },
  yaw: 0,
  pitch: -0.035
};

const activeKeys = new Map();
let verticalVelocity = 0;
let grounded = false;
let jumpRequested = false;
let stopped = false;
let lastUpdate = performance.now();
let lastRender = 0;
let frames = 0;
let fps = 0;
let fpsWindowStart = performance.now();
let showHelp = true;
let timer = null;
let lastMouseX = null;
let lastMouseY = null;
let mouseBuffer = '';

const EYE_HEIGHT = 1.62;
const PLAYER_RADIUS = 0.30;
const PLAYER_HEIGHT = 1.80;

function activate(action) {
  activeKeys.set(action, performance.now() + 150);
}

function keypress(ch, key = {}) {
  const name = key.name || String(ch || '').toLowerCase();
  if (key.ctrl && name === 'c') return shutdown();
  if (name === 'q' || name === 'escape') return shutdown();

  if (name === 'w') activate('forward');
  else if (name === 's') activate('back');
  else if (name === 'a') activate('left');
  else if (name === 'd') activate('right');
  else if (name === 'r') activate('sprint');
  else if (name === 'f') activate('sneak');
  else if (name === 'space') jumpRequested = true;
  else if (name === 'up') camera.pitch = Math.min(1.25, camera.pitch + 0.075);
  else if (name === 'down') camera.pitch = Math.max(-1.25, camera.pitch - 0.075);
  else if (name === 'left') camera.yaw -= 0.085;
  else if (name === 'right') camera.yaw += 0.085;
  else if (name === 'h') showHelp = !showHelp;
}

function handleMouseData(chunk) {
  mouseBuffer += chunk.toString('utf8');
  if (mouseBuffer.length > 4096) mouseBuffer = mouseBuffer.slice(-1024);
  const pattern = /\u001b\[<(\d+);(\d+);(\d+)([mM])/g;
  let match;
  while ((match = pattern.exec(mouseBuffer)) !== null) {
    const button = Number(match[1]);
    const x = Number(match[2]);
    const y = Number(match[3]);
    if ((button & 32) !== 0) {
      if (lastMouseX !== null && lastMouseY !== null) {
        camera.yaw += (x - lastMouseX) * 0.012;
        camera.pitch = Math.max(-1.25, Math.min(1.25,
          camera.pitch - (y - lastMouseY) * 0.012));
      }
      lastMouseX = x;
      lastMouseY = y;
    } else if (match[4] === 'm') {
      lastMouseX = null;
      lastMouseY = null;
    }
  }
  const lastEnd = mouseBuffer.lastIndexOf('M');
  const lastLowerEnd = mouseBuffer.lastIndexOf('m');
  const consumed = Math.max(lastEnd, lastLowerEnd);
  if (consumed >= 0) mouseBuffer = mouseBuffer.slice(consumed + 1);
}

function update(deltaSeconds) {
  const now = performance.now();
  for (const [action, expiresAt] of activeKeys.entries()) {
    if (expiresAt < now) activeKeys.delete(action);
  }
  const held = action => activeKeys.has(action);

  const forwardAmount = (held('forward') ? 1 : 0) - (held('back') ? 1 : 0);
  const strafeAmount = (held('right') ? 1 : 0) - (held('left') ? 1 : 0);
  const movementLength = Math.hypot(forwardAmount, strafeAmount) || 1;
  const speed = held('sneak') ? 1.45 : (held('sprint') ? 7.2 : 4.4);
  const forwardX = -Math.sin(camera.yaw);
  const forwardZ = -Math.cos(camera.yaw);
  const rightX = Math.cos(camera.yaw);
  const rightZ = Math.sin(camera.yaw);
  const moveX = ((forwardX * forwardAmount + rightX * strafeAmount) / movementLength) * speed * deltaSeconds;
  const moveZ = ((forwardZ * forwardAmount + rightZ * strafeAmount) / movementLength) * speed * deltaSeconds;

  const candidateX = { x: camera.position.x + moveX, y: camera.position.y, z: camera.position.z };
  if (!world.collidesPlayer(candidateX, PLAYER_RADIUS, PLAYER_HEIGHT, EYE_HEIGHT)) {
    camera.position.x = candidateX.x;
  }
  const candidateZ = { x: camera.position.x, y: camera.position.y, z: camera.position.z + moveZ };
  if (!world.collidesPlayer(candidateZ, PLAYER_RADIUS, PLAYER_HEIGHT, EYE_HEIGHT)) {
    camera.position.z = candidateZ.z;
  }

  grounded = world.collidesPlayer({
    x: camera.position.x,
    y: camera.position.y - 0.055,
    z: camera.position.z
  }, PLAYER_RADIUS, PLAYER_HEIGHT, EYE_HEIGHT);

  if (jumpRequested && grounded) {
    verticalVelocity = 7.2;
    grounded = false;
  }
  jumpRequested = false;

  verticalVelocity -= 19.0 * deltaSeconds;
  const candidateY = {
    x: camera.position.x,
    y: camera.position.y + verticalVelocity * deltaSeconds,
    z: camera.position.z
  };
  if (!world.collidesPlayer(candidateY, PLAYER_RADIUS, PLAYER_HEIGHT, EYE_HEIGHT)) {
    camera.position.y = candidateY.y;
  } else {
    // Resolve the vertical collision boundary instead of leaving the camera
    // at its previous position (which can cause a small floating gap).
    let freeY = camera.position.y;
    let blockedY = candidateY.y;
    for (let iteration = 0; iteration < 10; iteration += 1) {
      const middleY = (freeY + blockedY) / 2;
      const probe = { x: camera.position.x, y: middleY, z: camera.position.z };
      if (world.collidesPlayer(probe, PLAYER_RADIUS, PLAYER_HEIGHT, EYE_HEIGHT)) {
        blockedY = middleY;
      } else {
        freeY = middleY;
      }
    }
    camera.position.y = freeY;
    if (verticalVelocity < 0) grounded = true;
    verticalVelocity = 0;
  }
}

function draw() {
  // Bound ray count independently of terminal size; very wide terminals
  // otherwise multiply the CPU cost with little perceptual gain.
  const columns = Math.min(80, Math.max(24, process.stdout.columns || 100));
  const terminalRows = Math.max(12, process.stdout.rows || 34);
  const viewRows = Math.min(24, Math.max(8, terminalRows - 2));
  const image = renderer.render(world, camera, columns, viewRows);
  const position = camera.position;
  const positionText = 'XYZ ' + position.x.toFixed(2) + ' / ' +
    (position.y - EYE_HEIGHT).toFixed(2) + ' / ' + position.z.toFixed(2);
  const status = '\u001b[1;38;2;120;200;145m GTUI 3D \u001b[0m' +
    '\u001b[38;2;150;165;180m  ' + positionText +
    '   YAW ' + camera.yaw.toFixed(2) +
    '   PITCH ' + camera.pitch.toFixed(2) +
    '   ' + fps + ' FPS \u001b[0m';
  const controls = showHelp
    ? '\u001b[38;2;190;190;190mWASD move  SPACE jump  R sprint  F sneak  ARROWS look  H hide help  Q quit\u001b[0m'
    : '\u001b[38;2;190;190;190mWASD move  SPACE jump  R sprint  F sneak  ARROWS look  H help  Q quit\u001b[0m';
  process.stdout.write('\u001b[H' + image + '\n' + status + '\n' + controls + '\u001b[0m');
}

function shutdown() {
  if (stopped) return;
  stopped = true;
  if (timer) clearInterval(timer);
  process.stdin.removeListener('keypress', keypress);
  process.stdin.removeListener('data', handleMouseData);
  try {
    process.stdin.setRawMode(false);
    process.stdin.pause();
  } catch (_) {}
  process.stdout.write('\u001b[?1003l\u001b[?1006l\u001b[0m\u001b[?25h\u001b[?1049l\n');
}

readline.emitKeypressEvents(process.stdin);
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on('keypress', keypress);
process.stdin.on('data', handleMouseData);
process.stdout.write('\u001b[?1049h\u001b[?25l\u001b[?1003h\u001b[?1006h\u001b[2J\u001b[H');
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
process.stdout.on('resize', draw);

timer = setInterval(() => {
  const now = performance.now();
  const deltaSeconds = Math.min(0.05, Math.max(0.001, (now - lastUpdate) / 1000));
  lastUpdate = now;
  update(deltaSeconds);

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