'use strict';

process.stdout.write('[FILbot] dashboard bootstrap entered (Node ' + process.version + ')\n');

try {
  const environment = require('../bootstrap/environment').loadEnvironment();
  process.stdout.write('[FILbot] environment bootstrap completed (project .env loaded: ' + environment.loaded + ')\n');
} catch (error) {
  process.stderr.write('FILbot dashboard-base environment error: ' + error.message + '\n');
  process.exit(2);
}

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createDashboardBase } = require('../web/dashboard-base');

const root = path.resolve(__dirname, '..', '..');
const policy = spawnSync(process.execPath, [path.join(root, 'tools', 'check-data-policy.js'), path.join(root, 'DATA_POLICY.txt')], {
  cwd: root,
  stdio: 'inherit',
  env: process.env
});
if (policy.error || policy.status !== 0) {
  process.stderr.write('FILbot dashboard-base cannot start until DATA_POLICY.txt is accepted.\n');
  process.exit(Number.isInteger(policy.status) ? policy.status : 78);
}
process.stdout.write('[FILbot] DATA_POLICY check passed\n');

let dashboard;
let closing = false;

async function shutdown(signal, exitCode = 0) {
  if (closing) return;
  closing = true;
  process.stdout.write('\nFILbot dashboard-base: shutting down' + (signal ? ' (' + signal + ')' : '') + '…\n');
  if (dashboard) {
    try { await dashboard.close(); } catch (error) {
      process.stderr.write('Dashboard shutdown error: ' + error.message + '\n');
      exitCode = exitCode || 1;
    }
  }
  process.exit(exitCode);
}

async function main() {
  process.stdout.write('[FILbot] creating dashboard services\n');
  dashboard = createDashboardBase({ root });
  const storage = dashboard.getStorageStatus();
  process.stdout.write('[FILbot] persistent data directory: ' + path.resolve(root, storage.dataDirectory || 'data') + '\\n');
  process.stdout.write('[FILbot] Bot definitions: ' + (storage.botDefinitions.exists ? 'saved' : 'not found') +
    ' · restored ' + storage.restoredBots + '/' + storage.configuredBots + '\\n');
  if (storage.writable === false) process.stderr.write('[FILbot] WARNING: data directory is not writable; changes cannot be persisted.\\n');
  if (storage.restoreErrors.length) {
    for (const restoreError of storage.restoreErrors) process.stderr.write('[FILbot] Bot restore failed: ' + restoreError + '\\n');
  }
  process.stdout.write('[FILbot] dashboard services created; opening HTTP listener\\n');
  const address = await dashboard.start();
  const shownHost = address.address === '::' ? '[::]' : address.address;
  const passwordConfigured = Boolean(process.env.FILBOT_WEB_DASHBOARD_PASSWORD);
  process.stdout.write('[FILbot] HTTP listener ready at http://' + shownHost + ':' + address.port + '\n');
  process.stdout.write('No Minecraft bot is started automatically. Add an authorized server and create bot sessions in Dashboard Settings.\n');
  process.stdout.write(passwordConfigured
    ? 'Dashboard authentication: FILBOT_WEB_DASHBOARD_PASSWORD\n'
    : 'Dashboard authentication: temporary Owner code ' + dashboard.ownerAuth.snapshot().code + '\n');
  if (address.address !== '127.0.0.1' && address.address !== '::1' && address.address !== '::ffff:127.0.0.1') {
    process.stdout.write('WARNING: Dashboard is bound beyond loopback. Use a firewall and HTTPS reverse proxy.\n');
  }
  process.stdout.write('Press Ctrl+C to stop the dashboard and all child bots.\n');
}

process.once('SIGINT', () => { shutdown('SIGINT').catch(() => process.exit(1)); });
process.once('SIGTERM', () => { shutdown('SIGTERM').catch(() => process.exit(1)); });
main().catch(error => {
  process.stderr.write('FILbot dashboard-base failed: ' + String(error && error.stack || error) + '\n');
  shutdown('startup failure', 1).catch(() => process.exit(1));
});
