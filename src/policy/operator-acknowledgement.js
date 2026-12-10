'use strict';

const fs = require('node:fs');

const PLACEHOLDER = '[REPLACE WITH TRUE]';

function assertOperatorAcceptance(filename, io = fs, env = process.env) {
  let stat;
  try { stat = io.lstatSync(filename); }
  catch (error) { throw new Error('Required DATA_POLICY.txt is missing or unreadable.', { cause: error }); }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) {
    throw new Error('DATA_POLICY.txt must be a regular, non-symlink file no larger than 128 KiB.');
  }

  let content;
  try { content = io.readFileSync(filename, 'utf8'); }
  catch (error) { throw new Error('DATA_POLICY.txt cannot be read.', { cause: error }); }

  // Deployment operators acknowledge the public policy through their own
  // environment rather than committing a shared acceptance into the repo.
  const environmentAcknowledged =
    String(env?.FILBOT_DATA_POLICY_ACKNOWLEDGED ?? '').trim().toLowerCase() === 'true';
  if (environmentAcknowledged) return true;

  // Keep the local-file acknowledgement for standalone/local installations.
  if (content.includes(PLACEHOLDER) || !content.split(/\r?\n/u).includes('TRUE')) {
    throw new Error(
      'Operator data policy has not been accepted. After reviewing DATA_POLICY.txt, set ' +
      'FILBOT_DATA_POLICY_ACKNOWLEDGED=true in the deployment environment, or replace ' +
      '[REPLACE WITH TRUE] with a standalone line containing exactly TRUE in your local policy file.'
    );
  }
  return true;
}

module.exports = { assertOperatorAcceptance, PLACEHOLDER };
