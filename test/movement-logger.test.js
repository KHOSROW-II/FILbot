'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { MovementLogger } = require('../src/diagnostics/movement-logger');
const { parseMovementLog } = require('../tools/follow-log');

function makeBot() {
  const bot = new EventEmitter(), client = new EventEmitter();
  client.state = 'play'; client.writes = [];
  client.write = function(name, packet) { this.writes.push({ name, packet }); return 'write-result'; };
  const controls = new Set(['forward']);
  const target = { id:91, position:{x:0,y:64,z:0}, velocity:{x:0.1,y:0,z:0}, yaw:0.5, headYaw:0.6, onGround:true };
  bot._client = client;
  bot.entity = {
    id:42, position:{x:10,y:64,z:10}, velocity:{x:-0.1,y:0,z:-0.05},
    yaw:Math.atan2(0.1,0.05), pitch:0.02, headYaw:Math.atan2(0.1,0.05)+0.1,
    onGround:true, flying:false, isInWater:false, isInLava:false, isInWeb:false,
    isCollidedHorizontally:false, isCollidedVertically:true
  };
  bot.physics = { yawSpeed:4, pitchSpeed:2 };
  bot.players = { target:{ username:'target', gamemode:0, entity:target } };
  bot.game = { gameMode:'survival' };
  bot.abilities = { mayFly:false, flying:false, invulnerable:false, instantBuild:false };
  bot._filbotAbilitiesKnown = true;
  bot.pathfinder = { goal:{x:0,y:64,z:0,rangeSq:6.25} };
  bot.getControlState = name => controls.has(name);
  return bot;
}
async function flush(logger) {
  if (logger.stream && !logger.stream.destroyed) await new Promise(resolve => logger.stream.on('finish', resolve));
}

test('creates a private movement JSONL with physics, look, packet and head-rotation detail', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'filbot-movement-'));
  const bot = makeBot();
  const logger = new MovementLogger({ bot, directory, defaultLevel: 'DEBUG', getContext: () => ({
    active:true, target:{username:'target',entityId:91,sprinting:false},
    pathfinder:{mode:'ground_pathfinding',status:'success'}
  }) });
  const originalWrite = bot._client.write;
  const filePath = logger.start({target:'target',targetEntityId:91});
  bot.emit('physicsTick'); await Promise.resolve();
  logger.recordLook({
    requested:{yaw:1,pitch:0.1}, current:{yaw:0.9,pitch:0}, actual:{yaw:0.95,pitch:0.05},
    limited:true, forceRequested:true, forceApplied:false, maxYawStep:0.2, maxPitchStep:0.1
  });
  bot._client.emit('packet',{flags:0x04,flyingSpeed:0.05,walkingSpeed:0.1},{name:'abilities',state:'play'});
  bot._client.emit('packet',{x:10.1,y:64,z:10.05,yaw:0,pitch:0,flags:24,teleportId:7,velocityX:0.1,velocityY:0,velocityZ:-0.2},{name:'position',state:'play'});
  bot._client.emit('packet',{entityId:91,headYaw:64},{name:'entity_head_rotation',state:'play'});
  assert.equal(bot._client.write('position_look',{x:10,y:64,z:10,yaw:121,pitch:-1,onGround:true}),'write-result');
  assert.equal(bot._client.write('teleport_confirm',{teleportId:7}),'write-result');
  bot.emit('forcedMove'); logger.record('path_update',{status:'success',pathLength:4});
  logger.stop('test_complete'); await flush(logger);

  const records = parseMovementLog(fs.readFileSync(filePath,'utf8')).records;
  const types = records.map(record=>record.type);
  for (const type of ['movement_session_start','physics_tick','look_request','server_position_correction','server_abilities_packet','target_packet','outbound_movement_packet','server_forced_move','teleport_confirm','path_update','movement_session_end']) assert.ok(types.includes(type),type);
  assert.equal(records.at(-1).detail.reason,'test_complete');
  assert.equal(fs.statSync(filePath).mode & 0o777,0o600);
  const abilityPacket = records.find(record=>record.type==='server_abilities_packet').detail.packet;
  assert.equal(abilityPacket.flags, 0x04);
  const start = records.find(record=>record.type==='movement_session_start').detail;
  assert.equal(start.gameMode, 'survival');
  assert.equal(start.abilities.mayFly, false);
  const physicsSnapshot = records.find(record=>record.type==='physics_tick').detail.bot;
  assert.equal(physicsSnapshot.gameMode, 'survival');
  assert.equal(physicsSnapshot.abilities.mayFly, false);
  const correction = records.find(record=>record.type==='server_position_correction').detail.packet;
  assert.equal(correction.flags,24);
  assert.equal(correction.velocityX,0.1);
  const teleportAck = records.find(record=>record.type==='teleport_confirm').detail.packet;
  assert.equal(teleportAck.teleportId,7);
  const physics = records.find(record=>record.type==='physics_tick').detail;
  assert.equal(physics.target.onGround, null);
  assert.equal(physics.target.onGroundField, true);
  assert.equal(physics.target.groundStateReliable, false);
  assert.equal(physics.bot.headYawAvailable,true);
  assert.ok(Math.abs(physics.geometry.bodyToMovementDeltaDegrees)<1e-9);
  assert.ok(Math.abs(physics.geometry.targetBearing.degrees-45)<1e-9);
  const head = records.find(record=>record.type==='target_packet').detail.packet;
  assert.equal(head.headYaw,64); assert.equal(head.headYawDegrees,90);
  assert.equal(bot._client.write,originalWrite);
  fs.rmSync(directory,{recursive:true,force:true});
});

test('records only the selected follow target head movement packets', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'filbot-target-head-'));
  const bot = makeBot(), logger = new MovementLogger({bot,directory,defaultLevel:'DEBUG',getContext:()=>({active:true})});
  logger.start({target:'target',targetEntityId:91});
  bot._client.emit('packet',{entityId:92,headYaw:10},{name:'entity_head_rotation',state:'play'});
  bot._client.emit('packet',{entityId:91,headYaw:20},{name:'entity_head_rotation',state:'play'});
  logger.stop(); await flush(logger);
  const records = parseMovementLog(fs.readFileSync(logger.filePath,'utf8')).records;
  const headRecords = records.filter(record=>record.type==='target_packet');
  assert.equal(headRecords.length,1); assert.equal(headRecords[0].detail.packet.entityId,91);
  fs.rmSync(directory,{recursive:true,force:true});
});

test('movement logger can bind a target that becomes visible after TPA', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-target-bind-'));
  const bot = makeBot();
  const logger = new MovementLogger({ bot, directory, defaultLevel: 'DEBUG' });
  logger.start({ target: 'target', targetEntityId: null });

  assert.equal(logger.setTargetEntityId(91), true);
  bot._client.emit('packet', { entityId: 91, dX: 2, dY: 0, dZ: -1 }, {
    name: 'rel_entity_move', state: 'play'
  });
  assert.equal(logger.setTargetEntityId(-1), false);

  logger.stop('test');
  await flush(logger);
  const records = parseMovementLog(fs.readFileSync(logger.filePath, 'utf8')).records;
  assert.equal(records.find(record => record.type === 'movement_target_bound').detail.targetEntityId, 91);
  assert.equal(records.filter(record => record.type === 'target_packet').length, 1);
  fs.rmSync(directory, { recursive: true, force: true });
});

test('movement logger records outbound flight ability requests without changing permission', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'filbot-flight-'));
  const bot = makeBot();
  bot.game = { gameMode: 'creative' };
  bot.abilities = { mayFly: true, flying: false };
  bot.entity.flying = true;
  const logger = new MovementLogger({ bot, directory, defaultLevel: 'DEBUG' });
  logger.start({ target: 'target' });
  bot._client.write('abilities', { flags: 0x02 });
  logger.stop('test');
  await flush(logger);
  const records = parseMovementLog(fs.readFileSync(logger.filePath, 'utf8')).records;
  const request = records.find(record => record.type === 'client_abilities_request');
  assert.ok(request);
  assert.deepEqual(request.detail.packet, { flags: 0x02 });
  assert.equal(request.detail.localFlying, true);
  assert.equal(request.detail.serverReportedFlying, false);
  assert.equal(request.detail.mayFly, true);
  fs.rmSync(directory, { recursive: true, force: true });
});
