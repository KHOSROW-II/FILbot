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
  },
  {
    before: `  bot.pathfinder.stop = () => {\n    stopPathing = true\n  }`,
    after: `  bot.pathfinder.stop = () => {\n    // Do not leave a stop request latched when no route is active.\n    if (!stateGoal && path.length === 0) return\n    stopPathing = true\n  }`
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

// The upstream 2.4.5 goto wrapper incorrectly treats an empty path as success
// before checking status. A failed A* search also returns an empty best path.
const gotoPath = path.join(packageRoot, 'lib', 'goto.js');
const gotoFile = fs.readFileSync(gotoPath, 'utf8');
const gotoBefore = `    function noPathListener (results) {
      if (results.path.length === 0) {
        cleanup()
      } else if (results.status === 'noPath') {
        cleanup(error('NoPath', 'No path to the goal!'))
      } else if (results.status === 'timeout') {
        cleanup(error('Timeout', 'Took to long to decide path to goal!'))
      }
    }`;
const gotoAfter = `    function noPathListener (results) {
      // An empty best path can mean A* failed or is still slicing. Only a
      // successful empty path means the bot is already at the goal.
      if (results.status === 'noPath') {
        cleanup(error('NoPath', 'No path to the goal!'))
      } else if (results.status === 'timeout') {
        cleanup(error('Timeout', 'Took to long to decide path to goal!'))
      } else if (results.status === 'success' && results.path.length === 0) {
        cleanup()
      }
    }`;
if (gotoFile.includes(gotoAfter)) {
  console.log('mineflayer-pathfinder@2.4.5 unreachable-goal patch is already applied');
} else if (countOccurrences(gotoFile, gotoBefore) === 1) {
  fs.writeFileSync(gotoPath, gotoFile.replace(gotoBefore, gotoAfter), 'utf8');
  console.log('Applied the FILbot unreachable-goal patch to mineflayer-pathfinder@2.4.5');
} else {
  throw new Error('mineflayer-pathfinder@2.4.5 lib/goto.js does not match expected source; refusing a partial patch');
}

