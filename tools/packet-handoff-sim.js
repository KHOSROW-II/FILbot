#!/usr/bin/env node
'use strict';

const { DEFAULTS, simulateWorkerHandoff } = require('../src/web/packet-handoff-simulator');

const FLAGS = Object.freeze({
  '--workers': 'workerCount',
  '--handoffs': 'handoffCount',
  '--lease-ms': 'connectionLeaseMs',
  '--latency-ms': 'baseConnectLatencyMs',
  '--jitter-ms': 'jitterMs',
  '--safety-ms': 'safetyMarginMs',
  '--producer-pps': 'producerPacketsPerSecond',
  '--packets-per-lease': 'packetsPerLease',
  '--seed': 'seed'
});

function parseArgs(argv) {
  const options = { ...DEFAULTS };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--help' || flag === '-h') return { help: true };
    const key = FLAGS[flag];
    if (!key) throw new Error('Unknown option: ' + flag);
    const raw = argv[index + 1];
    if (raw === undefined || raw.startsWith('--')) throw new Error('Missing value for ' + flag);
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new Error('Invalid numeric value for ' + flag);
    options[key] = value;
    index += 1;
  }
  return options;
}

function help() {
  return [
    'FILbot offline worker handoff simulator',
    '',
    'This command never opens sockets, contacts a server, or sends packets.',
    '',
    'Usage: node tools/packet-handoff-sim.js [options]',
    '',
    ...Object.entries(FLAGS).map(([flag, key]) => '  ' + flag.padEnd(22) + ' default: ' + DEFAULTS[key]),
    '  --help, -h            show this help'
  ].join('\n');
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(help() + '\n');
  } else {
    const report = simulateWorkerHandoff(options);
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  }
} catch (error) {
  process.stderr.write('Simulation failed: ' + error.message + '\n\nRun with --help for usage.\n');
  process.exitCode = 1;
}
