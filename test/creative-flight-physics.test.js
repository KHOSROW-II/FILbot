'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Physics, PlayerState } = require('prismarine-physics');
const { Vec3 } = require('vec3');

const version = '1.20.4';
const mcData = require('minecraft-data')(version);
const Block = require('prismarine-block')(version);

function makeWorld() {
  return {
    getBlock(position) {
      const name = position.y < 60 ? 'stone' : 'air';
      const block = new Block(mcData.blocksByName[name].id, 0, 0);
      block.position = position;
      return block;
    }
  };
}

function fakeBot(position, flying = false) {
  return {
    entity: {
      position,
      velocity: new Vec3(0, 0, 0),
      onGround: false,
      isInWater: false,
      isInLava: false,
      isInWeb: false,
      isCollidedHorizontally: false,
      isCollidedVertically: false,
      elytraFlying: false,
      flying,
      flyingSpeed: 0.05,
      yaw: Math.PI * 3 / 2,
      pitch: 0,
      effects: {}
    },
    jumpTicks: 0,
    jumpQueued: false,
    fireworkRocketDuration: 0,
    version,
    inventory: { slots: [] }
  };
}

function simulate(bot, controls, ticks) {
  const world = makeWorld();
  const physics = Physics(mcData, world);
  const state = new PlayerState(bot, controls);
  for (let tick = 0; tick < ticks; tick += 1) {
    physics.simulatePlayer(state, world).apply(bot);
  }
  return bot.entity;
}

function idleControls() {
  return {
    forward: false, back: false, left: false, right: false,
    jump: false, sprint: false, sneak: false
  };
}

test('Creative flight physics hovers and changes altitude with jump and sneak', () => {
  const hoverBot = fakeBot(new Vec3(0.5, 80, 0.5), true);
  const hover = simulate(hoverBot, idleControls(), 40);
  assert.equal(hover.position.y, 80);
  assert.equal(hover.velocity.y, 0);

  const climbBot = fakeBot(new Vec3(0.5, 80, 0.5), true);
  const climb = simulate(climbBot, { ...idleControls(), jump: true }, 8);
  assert.ok(climb.position.y > 81.5, `expected a climb, got y=${climb.position.y}`);

  const descendBot = fakeBot(new Vec3(0.5, 80, 0.5), true);
  const descend = simulate(descendBot, { ...idleControls(), sneak: true }, 8);
  assert.ok(descend.position.y < 78.5, `expected a descent, got y=${descend.position.y}`);

  const noFlightBot = fakeBot(new Vec3(0.5, 80, 0.5), false);
  const noFlight = simulate(noFlightBot, idleControls(), 8);
  assert.ok(noFlight.position.y < 80, 'without server-granted flight, gravity must still apply');
});
