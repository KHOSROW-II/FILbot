'use strict';

const fs = require('node:fs');
const path = require('node:path');

const entryPath = require.resolve('mineflayer-pathfinder');
const packageRoot = path.dirname(entryPath);
const packageInfo = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
if (packageInfo.version !== '2.4.5') {
  throw new Error(`Expected mineflayer-pathfinder@2.4.5, found ${packageInfo.version}`);
}

const file = fs.readFileSync(entryPath, 'utf8');
const replacements = [
  {
    before: `  /**
   * Stop the bot's movement and recenter to the center off the block when the bot's hitbox is partially beyond the
   * current blocks dimensions.
   */
  function fullStop () {
    bot.clearControlStates()

    // Force horizontal velocity to 0 (otherwise inertia can move us too far)
    // Kind of cheaty, but the server will not tell the difference
    bot.entity.velocity.x = 0
    bot.entity.velocity.z = 0

    const blockX = Math.floor(bot.entity.position.x) + 0.5
    const blockZ = Math.floor(bot.entity.position.z) + 0.5

    // Make sure our bounding box don't collide with neighboring blocks
    // otherwise recenter the position
    if (Math.abs(bot.entity.position.x - blockX) > 0.2) { bot.entity.position.x = blockX }
    if (Math.abs(bot.entity.position.z - blockZ) > 0.2) { bot.entity.position.z = blockZ }
  }`,
    after: `  /**
   * Stop pathfinder-owned movement inputs. Mineflayer physics owns position
   * and velocity; preserve inertia and let the normal simulation resolve it.
   */
  function fullStop () {
    bot.clearControlStates()
  }`
  },
  {
    before: `          if (!dynamicGoal) {
            bot.emit('goal_reached', stateGoal)
            stateGoal = null
            fullStop()
          }`,
    after: `          if (!dynamicGoal) {
            bot.emit('goal_reached', stateGoal)
            stateGoal = null
          }
          // A dynamic goal stays active, but its current path may be complete.
          // Clear only pathfinder-owned controls until the goal moves again.
          fullStop()`
  }
];

function countOccurrences(text, snippet) {
  let count = 0;
  let offset = 0;
  while ((offset = text.indexOf(snippet, offset)) !== -1) {
    count += 1;
    offset += snippet.length;
  }
  return count;
}

const originalsPresent = replacements.every(({ before }) => countOccurrences(file, before) === 1);
const patchedPresent = replacements.every(({ after }) => countOccurrences(file, after) === 1);
if (patchedPresent && replacements.every(({ before }) => countOccurrences(file, before) === 0)) {
  console.log('mineflayer-pathfinder@2.4.5 movement patch is already applied');
  process.exit(0);
}
if (!originalsPresent || replacements.some(({ after }) => countOccurrences(file, after) !== 0)) {
  throw new Error('mineflayer-pathfinder@2.4.5 does not match the expected unpatched source; refusing a partial patch');
}

const patchedFile = replacements.reduce((content, { before, after }) => content.replace(before, after), file);
fs.writeFileSync(entryPath, patchedFile, 'utf8');
console.log('Applied the FILbot movement-ownership patch to mineflayer-pathfinder@2.4.5');
