'use strict';

const readline = require('node:readline');
const { performance } = require('node:perf_hooks');
const { generateTestScene } = require('./test-scene');
const { BrailleRenderer } = require('./renderer');
const { KeyboardControls } = require('./keyboard-controls');

function printHelp() {
  process.stdout.write([
    'GTUI — 3D terminal renderer prototype',
    '',
    'Run: ./GTUI.sh',
    '',
    'W/A/S/D  set direction   X stop   SPACE jump',
    'ARROWS   look   R sprint   F sneak   Q or ESC quit',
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

const controls = new KeyboardControls({ lookLeaseMs: 120, sprintLeaseMs: 180, sneakLeaseMs: 180 });
let verticalVelocity = 0;
let grounded = false;
let stopped = false;
let lastUpdate = performance.now();
let lastRender = 0;
let frames = 0;
let fps = 0;
let fpsWindowStart = performance.now();
let showHelp = true;
let timer = null;

const EYE_HEIGHT = 1.62;
const PLAYER_RADIUS = 0.30;
const PLAYER_HEIGHT = 1.80;

function keypress(ch, key = {}) {
  const name = key.name || String(ch || '').toLowerCase();
  if (key.ctrl && name === 'c') return shutdown();
  if (name === 'q' || name === 'escape') return shutdown();

  if (name === 'h') showHelp = !showHelp;
  else controls.press(name, performance.now());
}

function update(deltaSeconds) {
  const now = performance.now();
  const input = controls.snapshot(now);

  // Arrow-key motion is time-based and renewed by terminal key-repeat events.
  const lookSpeed = 1.25;
  camera.yaw += input.lookYaw * lookSpeed * deltaSeconds;
  camera.pitch = Math.max(-1.25, Math.min(1.25,
    camera.pitch + input.lookPitch * lookSpeed * deltaSeconds));

  const forwardAmount = input.forward;
  const strafeAmount = input.strafe;
  const movementLength = Math.hypot(forwardAmount, strafeAmount) || 1;
  const speed = input.sneak ? 1.45 : (input.sprint ? 7.2 : 4.4);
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

  if (input.jump && grounded) {
    verticalVelocity = 7.2;
    grounded = false;
  }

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
  // Use the entire available terminal canvas. The renderer lowers internal
  // sampling resolution on large terminals while preserving the full viewport.
  const columns = Math.max(1, process.stdout.columns || 80);
  const terminalRows = Math.max(3, process.stdout.rows || 24);
  const viewRows = Math.max(1, terminalRows - 2);
  const image = renderer.render(world, camera, columns, viewRows);
  const position = camera.position;
  const positionText = 'XYZ ' + position.x.toFixed(2) + ' / ' +
    (position.y - EYE_HEIGHT).toFixed(2) + ' / ' + position.z.toFixed(2);
  const status = '\u001b[1;38;2;120;200;145m GTUI 3D \u001b[0m' +
    '\u001b[38;2;150;165;180m  ' + positionText +
    '   MOVE ' + controls.movementLabel() +
    '   YAW ' + camera.yaw.toFixed(2) +
    '   PITCH ' + camera.pitch.toFixed(2) +
    '   ' + fps + ' FPS \u001b[0m';
  const controlsText = showHelp
    ? '\u001b[38;2;190;190;190mWASD set direction  X stop  SPACE jump  R sprint  F sneak  ARROWS look  H hide help  Q quit\u001b[0m'
    : '\u001b[38;2;190;190;190mWASD set direction  X stop  SPACE jump  R sprint  F sneak  ARROWS look  H help  Q quit\u001b[0m';
  process.stdout.write('\u001b[H' + image + '\n' + status + '\n' + controlsText + '\u001b[0m');
}

function shutdown() {
  if (stopped) return;
  stopped = true;
  if (timer) clearInterval(timer);
  process.stdin.removeListener('keypress', keypress);
  try {
    process.stdin.setRawMode(false);
    process.stdin.pause();
  } catch (_) {}
  process.stdout.write('\u001b[?7h\u001b[0m\u001b[?25h\u001b[?1049l\n');
}

readline.emitKeypressEvents(process.stdin);
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on('keypress', keypress);
process.stdout.write('\u001b[?1049h\u001b[?7l\u001b[?25l\u001b[2J\u001b[H');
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