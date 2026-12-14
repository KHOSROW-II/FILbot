#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { assertOperatorAcceptance } = require('../src/policy/operator-acknowledgement');

try {
  require('../src/bootstrap/environment').loadEnvironment();
} catch (error) {
  console.error('FILbot environment configuration error: ' + error.message);
  process.exit(2);
}

const filename = path.resolve(process.argv[2] || path.join(__dirname, '..', 'DATA_POLICY.txt'));
try {
  assertOperatorAcceptance(filename);
} catch (error) {
  console.error(error.message);
  process.exitCode = 78;
}
