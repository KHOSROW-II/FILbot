'use strict';

const fs = require('node:fs');

const PLACEHOLDER = '[REPLACE WITH TRUE]';
function assertOperatorAcceptance(filename, io = fs) {
  let stat;
  try { stat = io.lstatSync(filename); }
  catch (error) { throw new Error('Required DATA_POLICY.txt is missing or unreadable.', { cause: error }); }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) {
    throw new Error('DATA_POLICY.txt must be a regular, non-symlink file no larger than 128 KiB.');
  }
  let content;
  try { content = io.readFileSync(filename, 'utf8'); }
  catch (error) { throw new Error('Required DATA_POLICY.txt cannot be read.', { cause: error }); }
  if (content.includes(PLACEHOLDER) || !content.split(/\r?\n/u).includes('TRUE')) {
    throw new Error('DATA_POLICY.txt has not been accepted. Replace [REPLACE WITH TRUE] with a standalone line containing exactly TRUE.');
  }
  return true;
}

module.exports = { assertOperatorAcceptance, PLACEHOLDER };
