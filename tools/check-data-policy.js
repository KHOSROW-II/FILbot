#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { assertOperatorAcceptance } = require('../src/policy/operator-acknowledgement');

const filename = path.resolve(process.argv[2] || path.join(__dirname, '..', 'DATA_POLICY.txt'));
try {
  assertOperatorAcceptance(filename);
} catch (error) {
  console.error(error.message);
  process.exitCode = 78;
}
