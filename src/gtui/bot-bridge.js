'use strict';

const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const CONTROL_NAMES = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'];
const OPPOSITE = { forward: 'back', back: 'forward', left: 'right', right: 'left' };

function getSocketPath(root = process.cwd()) {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'user';
  const rootHash = crypto.createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 12);
  return path.join(os.tmpdir(), 'filbot-gtui-' + uid + '-' + rootHash + '.sock');
}

function wrapAngle(angle) {
  let value = angle;
  while (value > Math.PI) value -= Math.PI * 2;
  while (value < -Math.PI) value += Math.PI * 2;
  return value;
}

function mineflayerYawToViewYaw(yaw) {
  return wrapAngle(Number.isFinite(yaw) ? yaw : 0);
}

function viewYawToMineflayerYaw(yaw) {
  return wrapAngle(Number.isFinite(yaw) ? yaw : 0);
}

function entityLabel(entity) {
  if (!entity) return 'entity';
  if (entity.username) return String(entity.username);
  if (entity.name) return String(entity.name);
  try {
    if (entity.displayName && typeof entity.displayName.toString === 'function') {
      const label = entity.displayName.toString();
      if (label && label !== '[object Object]') return String(label);
    }
  } catch (_) {}
  return String(entity.type || 'entity');
}

function snapshotEntities(bot, botEntity, radius = 20) {
  const origin = botEntity && botEntity.position;
  if (!origin || !bot || !bot.entities) return [];
  const radiusSquared = radius * radius;
  const entities = [];
  for (const entity of Object.values(bot.entities)) {
    if (!entity || entity.id === botEntity.id || !entity.position) continue;
    const { x, y, z } = entity.position;
    if (![x, y, z].every(Number.isFinite)) continue;
    const dx = x - origin.x;
    const dy = y - origin.y;
    const dz = z - origin.z;
    if (dx * dx + dy * dy + dz * dz > radiusSquared) continue;
    entities.push({
      id: Number.isFinite(entity.id) ? entity.id : null,
      type: String(entity.type || 'entity'),
      name: entityLabel(entity).slice(0, 32),
      x, y, z,
      height: Number.isFinite(entity.height) ? entity.height : (entity.type === 'player' ? 1.8 : 1.0)
    });
  }
  entities.sort((a, b) => {
    const da = (a.x - origin.x) ** 2 + (a.y - origin.y) ** 2 + (a.z - origin.z) ** 2;
    const db = (b.x - origin.x) ** 2 + (b.y - origin.y) ** 2 + (b.z - origin.z) ** 2;
    return da - db;
  });
  return entities.slice(0, 64);
}

function minecraftMaterial(name) {
  const block = String(name || '').toLowerCase();
  if (!block || block === 'air' || block === 'cave_air' || block === 'void_air') return null;
  if (block.includes('leaves') || block.includes('wart_block')) return 'leaves';
  if (block.includes('water')) return 'water';
  if (block.includes('lava') || block.includes('magma')) return 'lava';
  if (block.includes('ice')) return 'ice';
  if (block.includes('ore') || block.includes('ancient_debris')) return 'ore';
  if (block.includes('sand') || block.includes('gravel') || block.includes('terracotta')) return 'sand';
  if (block.includes('snow')) return 'snow';
  if (block.includes('glass')) return 'glass';
  if (block.includes('obsidian')) return 'obsidian';
  if (block.includes('cobblestone') || block.includes('deepslate') || block.includes('tuff') || block.includes('basalt')) return 'cobblestone';
  if (block.includes('grass_block') || block === 'grass' || block.includes('fern')) return 'grass';
  if (block.includes('dirt') || block.includes('mud') || block.includes('mycelium') || block.includes('podzol')) return 'dirt';
  if (block.includes('log') || block.includes('wood') || block.includes('planks') ||
      block.includes('stem') || block.includes('hyphae') || block.includes('bamboo')) return 'wood';
  if (block.includes('brick')) return 'brick';
  if (block.includes('glowstone') || block.includes('sea_lantern') || block.includes('shroomlight')) return 'glowstone';
  return 'stone';
}

class BotBridge {
  constructor(bot, options = {}) {
    this.bot = bot;
    this.isReady = typeof options.isReady === 'function' ? options.isReady : () => true;
    this.canMove = typeof options.canMove === 'function' ? options.canMove : () => true;
    this.onLog = typeof options.onLog === 'function' ? options.onLog : () => {};
    this.onViewerConnected = typeof options.onViewerConnected === 'function' ? options.onViewerConnected : () => {};
    this.onViewerDisconnected = typeof options.onViewerDisconnected === 'function' ? options.onViewerDisconnected : () => {};
    this.socketPath = options.socketPath || getSocketPath();
    this.radius = Number.isInteger(options.radius) ? Math.max(4, Math.min(24, options.radius)) : 16;
    this.below = Number.isInteger(options.below) ? Math.max(2, Math.min(24, options.below)) : 8;
    this.above = Number.isInteger(options.above) ? Math.max(4, Math.min(32, options.above)) : 14;
    this.controlLeaseMs = Number.isInteger(options.controlLeaseMs)
      ? Math.max(250, Math.min(1500, options.controlLeaseMs)) : 1000;

    this.server = null;
    this.client = null;
    this.stateTimer = null;
    this.worldRefreshTimer = null;
    this.controlTimers = new Map();
    this.worldListeners = null;
    this.scanRunning = false;
    this.scanPending = false;
    this.lastScanCenter = null;
    this.stopped = false;
  }

  start() {
    if (this.server) return Promise.resolve(this.socketPath);
    this.stopped = false;
    return new Promise((resolve, reject) => {
      const listen = () => {
        this.server = net.createServer(socket => this._accept(socket));
        this.server.once('error', error => {
          if (!this.server || !this.server.listening) reject(error);
          else this.onLog('GTUI IPC server error: ' + error.message);
        });
        this.server.listen(this.socketPath, () => {
          try { fs.chmodSync(this.socketPath, 0o600); } catch (_) {}
          resolve(this.socketPath);
        });
      };

      let stat;
      try { stat = fs.lstatSync(this.socketPath); } catch (error) {
        if (error.code === 'ENOENT') return listen();
        return reject(error);
      }
      if (!stat.isSocket()) {
        return reject(new Error('GTUI socket path exists but is not a Unix socket: ' + this.socketPath));
      }

      const probe = net.createConnection(this.socketPath);
      probe.once('connect', () => {
        probe.destroy();
        reject(new Error('Another active FILbot session already owns the GTUI socket.'));
      });
      probe.once('error', error => {
        if (error.code !== 'ECONNREFUSED' && error.code !== 'ENOENT') return reject(error);
        try { fs.unlinkSync(this.socketPath); } catch (_) {}
        listen();
      });
    });
  }

  _write(socket, payload) {
    if (!socket || socket.destroyed || !socket.writable) return false;
    const line = JSON.stringify(payload) + '\n';
    if (socket.writableLength > 2 * 1024 * 1024 && payload.type === 'state') return false;
    return socket.write(line);
  }

  _send(payload) {
    return this._write(this.client, payload);
  }

  _accept(socket) {
    if (this.client && !this.client.destroyed) {
      this._write(socket, { type: 'error', message: 'A GTUI viewer is already attached to this FILbot session.' });
      socket.end();
      return;
    }
    if (!this.isReady() || !this.bot.entity || !this.bot.world) {
      this._write(socket, { type: 'error', message: 'FILbot is not spawned in the Minecraft world yet.' });
      socket.end();
      return;
    }

    this.client = socket;
    socket.setEncoding('utf8');
    socket.setNoDelay(true);
    let inputBuffer = '';
    socket.on('data', chunk => {
      inputBuffer += chunk;
      if (inputBuffer.length > 65536) {
        this._write(socket, { type: 'error', message: 'GTUI command buffer exceeded its limit.' });
        socket.destroy();
        return;
      }
      let newline;
      while ((newline = inputBuffer.indexOf('\n')) >= 0) {
        const line = inputBuffer.slice(0, newline);
        inputBuffer = inputBuffer.slice(newline + 1);
        if (!line.trim()) continue;
        try {
          this.handleCommand(JSON.parse(line));
        } catch (error) {
          this.onLog('Ignored invalid GTUI command: ' + error.message);
        }
      }
    });
    socket.on('error', error => this.onLog('GTUI viewer socket error: ' + error.message));
    socket.on('close', () => this._viewerClosed(socket));

    this._send({
      type: 'hello',
      protocol: 1,
      username: this.bot.username,
      host: this.bot._client && this.bot._client.socket
        ? this.bot._client.socket.remoteAddress || 'Minecraft server'
        : 'Minecraft server',
      version: this.bot.version,
      dimension: this.bot.game && this.bot.game.dimension || 'unknown'
    });

    this.onViewerConnected();
    this._attachWorldEvents();
    this._sendState();
    this.refreshWorld().catch(error => this.onLog('GTUI world snapshot failed: ' + error.message));
    this.stateTimer = setInterval(() => this._sendState(), 50);
    if (this.stateTimer.unref) this.stateTimer.unref();
    this.onLog('Live GTUI viewer attached.');
  }

  _viewerClosed(socket) {
    if (this.client !== socket) return;
    this.client = null;
    if (this.stateTimer) clearInterval(this.stateTimer);
    this.stateTimer = null;
    if (this.worldRefreshTimer) clearTimeout(this.worldRefreshTimer);
    this.worldRefreshTimer = null;
    this._detachWorldEvents();
    this.releaseAllControls();
    this.onViewerDisconnected();
    this.onLog('Live GTUI viewer detached; all movement controls released.');
  }

  _sendState() {
    if (!this.client || !this.bot.entity || !this.isReady()) return;
    const entity = this.bot.entity;
    const position = entity.position;
    if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) return;

    // Mineflayer's internal entity yaw/pitch already use the same radian
    // convention as the GTUI camera. Do not add a 90-degree offset.
    const viewerYaw = mineflayerYawToViewYaw(Number(entity.yaw || 0));
    const viewerPitch = Math.max(-1.25, Math.min(1.25, Number(entity.pitch || 0)));
    const controls = {};
    for (const control of CONTROL_NAMES) {
      try { controls[control] = Boolean(this.bot.getControlState(control)); } catch (_) { controls[control] = false; }
    }

    this._send({
      type: 'state',
      x: position.x,
      y: position.y,
      z: position.z,
      yaw: viewerYaw,
      pitch: viewerPitch,
      health: Number.isFinite(this.bot.health) ? this.bot.health : null,
      food: Number.isFinite(this.bot.food) ? this.bot.food : null,
      dimension: this.bot.game && this.bot.game.dimension || 'unknown',
      gameMode: this.bot.game && this.bot.game.gameMode || 'unknown',
      controls,
      entities: snapshotEntities(this.bot, entity, this.radius + 6),
      blockCount: this.lastBlockCount || 0
    });

    if (this.lastScanCenter) {
      const dx = Math.abs(Math.floor(position.x) - this.lastScanCenter.x);
      const dz = Math.abs(Math.floor(position.z) - this.lastScanCenter.z);
      if ((dx >= Math.floor(this.radius / 2) || dz >= Math.floor(this.radius / 2)) &&
          !this.worldRefreshTimer && !this.scanRunning) {
        this.scheduleWorldRefresh(100);
      }
    }
  }

  handleCommand(command) {
    if (!command || typeof command !== 'object' || !this.isReady()) return;
    if (command.type === 'stop') {
      this.releaseAllControls();
      return;
    }
    if (command.type === 'control') {
      const control = String(command.control || '');
      if (!CONTROL_NAMES.includes(control)) return;
      if (command.state === false) {
        this._releaseControl(control);
      } else if (this.canMove()) {
        this._pressControl(control, command.leaseMs);
      }
      return;
    }
    if (command.type === 'look') {
      if (!this.canMove()) return;
      const yaw = Number(command.yaw);
      const pitch = Number(command.pitch);
      if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
      const mcYaw = viewYawToMineflayerYaw(yaw);
      const mcPitch = Math.max(-1.25, Math.min(1.25, pitch));
      try {
        const result = this.bot.look(mcYaw, mcPitch, true);
        if (result && typeof result.catch === 'function') result.catch(error => this.onLog('GTUI look failed: ' + error.message));
      } catch (error) {
        this.onLog('GTUI look failed: ' + error.message);
      }
    }
  }

  _pressControl(control, requestedLeaseMs = null) {
    if (!this.canMove()) return;
    const opposite = OPPOSITE[control];
    if (opposite) this._releaseControl(opposite);
    const previous = this.controlTimers.get(control);
    if (previous) clearTimeout(previous);
    try { this.bot.setControlState(control, true); } catch (_) { return; }

    const requested = Number(requestedLeaseMs);
    const lease = control === 'jump' ? 220 :
      (Number.isInteger(requested) ? Math.max(250, Math.min(8000, requested)) : this.controlLeaseMs);
    const timer = setTimeout(() => this._releaseControl(control), lease);
    if (timer.unref) timer.unref();
    this.controlTimers.set(control, timer);
  }

  _releaseControl(control, force = false) {
    const timer = this.controlTimers.get(control);
    if (timer) clearTimeout(timer);
    this.controlTimers.delete(control);
    if (!force && !this.canMove()) return;
    try { this.bot.setControlState(control, false); } catch (_) {}
  }

  releaseAllControls(options = {}) {
    const force = options.force === true;
    for (const control of CONTROL_NAMES) this._releaseControl(control, force);
  }

  _attachWorldEvents() {
    const world = this.bot.world;
    if (!world || typeof world.on !== 'function') return;
    const onBlockUpdate = (oldBlock, newBlock) => {
      const source = newBlock || oldBlock;
      const position = source && source.position;
      if (!position) return;
      this._send({
        type: 'block',
        x: position.x,
        y: position.y,
        z: position.z,
        material: newBlock ? minecraftMaterial(newBlock.name) : null
      });
    };
    const onChunkChange = () => this.scheduleWorldRefresh(180);
    this.worldListeners = { world, onBlockUpdate, onChunkChange };
    world.on('blockUpdate', onBlockUpdate);
    world.on('chunkColumnLoad', onChunkChange);
    world.on('chunkColumnUnload', onChunkChange);
  }

  _detachWorldEvents() {
    if (!this.worldListeners) return;
    const { world, onBlockUpdate, onChunkChange } = this.worldListeners;
    world.removeListener('blockUpdate', onBlockUpdate);
    world.removeListener('chunkColumnLoad', onChunkChange);
    world.removeListener('chunkColumnUnload', onChunkChange);
    this.worldListeners = null;
  }

  scheduleWorldRefresh(delay = 250) {
    if (!this.client) return;
    if (this.worldRefreshTimer) clearTimeout(this.worldRefreshTimer);
    this.worldRefreshTimer = setTimeout(() => {
      this.worldRefreshTimer = null;
      this.refreshWorld().catch(error => this.onLog('GTUI world refresh failed: ' + error.message));
    }, delay);
    if (this.worldRefreshTimer.unref) this.worldRefreshTimer.unref();
  }

  async refreshWorld() {
    if (!this.client || !this.bot.entity || !this.bot.world) return;
    if (this.scanRunning) {
      this.scanPending = true;
      return;
    }
    this.scanRunning = true;
    try {
      do {
        this.scanPending = false;
        const origin = this.bot.entity.position;
        const center = {
          x: Math.floor(origin.x),
          y: Math.floor(origin.y),
          z: Math.floor(origin.z)
        };
        const minY = Math.max(
          Number.isFinite(this.bot.game && this.bot.game.minY) ? this.bot.game.minY : center.y - this.below,
          center.y - this.below
        );
        const maxWorldY = Number.isFinite(this.bot.game && this.bot.game.height)
          ? (Number.isFinite(this.bot.game.minY) ? this.bot.game.minY : 0) + this.bot.game.height - 1
          : center.y + this.above;
        const maxY = Math.min(maxWorldY, center.y + this.above);
        const blocks = [];
        let columns = 0;

        for (let x = center.x - this.radius; x <= center.x + this.radius; x += 1) {
          for (let z = center.z - this.radius; z <= center.z + this.radius; z += 1) {
            for (let y = minY; y <= maxY; y += 1) {
              let block = null;
              try {
                const point = typeof origin.offset === 'function'
                  ? origin.offset(x + 0.5 - origin.x, y + 0.5 - origin.y, z + 0.5 - origin.z)
                  : { x: x + 0.5, y: y + 0.5, z: z + 0.5 };
                block = this.bot.blockAt(point, false);
              } catch (_) {}
              if (!block) continue;
              const material = minecraftMaterial(block.name);
              if (material) blocks.push([x, y, z, material]);
            }
            columns += 1;
            if (columns % 12 === 0) await new Promise(resolve => setImmediate(resolve));
            if (!this.client || this.stopped) return;
          }
        }

        this.lastScanCenter = center;
        this.lastBlockCount = blocks.length;
        this._send({
          type: 'world',
          center,
          radius: this.radius,
          minY,
          maxY,
          blocks
        });
      } while (this.scanPending && this.client && !this.stopped);
    } finally {
      this.scanRunning = false;
    }
  }

  stop(reason = 'FILbot session ended') {
    this.stopped = true;
    this.releaseAllControls();
    if (this.stateTimer) clearInterval(this.stateTimer);
    if (this.worldRefreshTimer) clearTimeout(this.worldRefreshTimer);
    this.stateTimer = null;
    this.worldRefreshTimer = null;
    this._detachWorldEvents();

    if (this.client && !this.client.destroyed) {
      this._send({ type: 'offline', reason });
      this.client.end();
    }
    this.client = null;

    if (this.server) {
      const server = this.server;
      this.server = null;
      server.close(() => {
        try { fs.unlinkSync(this.socketPath); } catch (_) {}
      });
    } else {
      try { fs.unlinkSync(this.socketPath); } catch (_) {}
    }
  }
}

module.exports = { BotBridge, getSocketPath, minecraftMaterial, wrapAngle, CONTROL_NAMES, mineflayerYawToViewYaw, viewYawToMineflayerYaw, snapshotEntities };
