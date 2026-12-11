'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { scopeForServer } = require('../social/memory-store');
const { getEncryptedProfileFilename, MAX_PROFILE_BYTES } = require('../social/encrypted-player-profile-store');
const { main: decryptProfilesMain } = require('../../tools/decrypt-player-profiles');

const PLAYER = /^[A-Za-z0-9_]{1,16}$/u;
const LEVELS = new Set(['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL']);
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const TOOL_CATALOG = Object.freeze([
  {
    id: 'decrypt-player-profiles', title: 'Decrypt player profiles', script: 'decrypt-player-profiles.js',
    category: 'Privacy & player data', enabled: true, sensitive: true,
    description: 'Decrypt one selected player profile using this runtime’s server scope and configured encryption keys. Source files are never modified.',
    warning: 'Profile exports can contain private messages and personal details. Keep the output private. Encrypted filenames are intentionally unlinkable to usernames, so the selector is populated from known players; a username can also be entered manually.',
    fields: [
      { name: 'player', label: 'Player', type: 'profile-player', required: true },
      { name: 'confirmSensitive', label: 'I understand this decrypted profile can contain private player data.', type: 'checkbox', required: true }
    ]
  },
  {
    id: 'recover-player-profile', title: 'Emergency profile recovery', script: 'recover-player-profile.js',
    category: 'Privacy & player data', enabled: true, sensitive: true,
    description: 'Search this server’s previously recorded offline chat for one player, use the configured AI API to extract evidence-backed profile facts, and merge them into the existing encrypted profile.',
    warning: 'Offline chat logging must have been enabled while those messages were sent (use “offline logs on” before testing). Eligible public messages are sent to the configured AI provider; known credentials, payment-card values and recognized personal disclosures are filtered first. Contextual personal disclosures may still be sent for semantic privacy classification. The original logs are not changed; recovered facts are written through the running bot’s encrypted profile store.',
    fields: [
      { name: 'player', label: 'Player', type: 'profile-player', required: true },
      { name: 'confirmSensitive', label: 'I authorize AI analysis of this player’s offline chat for emergency profile recovery.', type: 'checkbox', required: true }
    ]
  },
  {
    id: 'diagnose', title: 'Network diagnostic', script: 'diagnose.js',
    category: 'Connectivity', enabled: true,
    description: 'Check DNS resolution and TCP reachability for the Minecraft server configured for this process. It does not send a Minecraft login.',
    fields: []
  },
  {
    id: 'check-data-policy', title: 'Data policy check', script: 'check-data-policy.js',
    category: 'Configuration', enabled: true,
    description: 'Verify that the deployment has the required operator data-policy acknowledgement.',
    fields: []
  },
  {
    id: 'logs-status', title: 'Log storage status', script: 'logs-status.js',
    category: 'Diagnostics', enabled: true,
    description: 'Inspect log storage usage, archives, integrity, recovery artifacts and configured limits without changing files.',
    fields: []
  },
  {
    id: 'logs-admin', title: 'Log maintenance', script: 'logs-admin.js',
    category: 'Diagnostics', enabled: true,
    description: 'Run log verification or view recovery and cleanup plans. The web panel never enables recovery writes or deletion.',
    fields: [{ name: 'action', label: 'Operation', type: 'select', required: true, options: [
      { value: 'verify', label: 'Verify integrity (read-only)' },
      { value: 'recover', label: 'Preview recovery (read-only)' },
      { value: 'cleanup', label: 'Preview cleanup plan (read-only)' }
    ] }]
  },
  {
    id: 'logs-range', title: 'Search structured logs', script: 'logs-range.js',
    category: 'Diagnostics', enabled: true,
    description: 'Search a bounded time range in structured logs. Raw, unredacted export and file output are not exposed in the web panel.',
    fields: [
      { name: 'from', label: 'From (ISO 8601)', type: 'text', placeholder: 'Optional; defaults to 24 hours ago' },
      { name: 'to', label: 'To (ISO 8601)', type: 'text', placeholder: 'Optional; defaults to now' },
      { name: 'minLevel', label: 'Minimum level', type: 'select', options: [
        { value: '', label: 'Any level' }, { value: 'DEBUG', label: 'DEBUG' }, { value: 'INFO', label: 'INFO' },
        { value: 'WARN', label: 'WARN' }, { value: 'ERROR', label: 'ERROR' }, { value: 'FATAL', label: 'FATAL' }
      ] },
      { name: 'limit', label: 'Maximum records (1–250)', type: 'number', min: 1, max: 250, placeholder: '250' }
    ]
  },
  {
    id: 'logs-follow', title: 'Recent log snapshot', script: 'logs-follow.js',
    category: 'Diagnostics', enabled: true,
    description: 'Read a one-time snapshot of recent active structured logs. This is intentionally not a permanent background follower.',
    fields: []
  },
  {
    id: 'movement-report', title: 'Movement report', script: 'follow-log.js',
    category: 'Movement diagnostics', enabled: true,
    description: 'Summarize the latest movement log, including pathfinder state, target distance and motion/physics records.',
    fields: []
  },
  {
    id: 'apply-pathfinder-patch', title: 'Apply pathfinder compatibility patch', script: 'apply-pathfinder-patch.js',
    category: 'Runtime maintenance', enabled: true, requiresConfirmation: true,
    description: 'Apply the repository’s exact-version patch to the installed mineflayer-pathfinder dependency.',
    warning: 'This writes to node_modules. It does not alter the running process already loaded in memory; restart FILbot before expecting the patch to take effect.',
    fields: [{ name: 'confirmed', label: 'I understand this changes node_modules and requires a restart.', type: 'checkbox', required: true }]
  },
  {
    id: 'run-tests', title: 'Run all tests', script: 'run-tests.js',
    category: 'Development', enabled: false,
    description: 'Runs the complete test suite sequentially. This is disabled in the live web panel because it can consume substantial CPU and interfere with a running Minecraft session.',
    disabledReason: 'Run the full test suite in an isolated development or CI environment, not alongside the live bot.',
    fields: []
  }
]);

function getDeveloperToolCatalog() {
  return TOOL_CATALOG.map(tool => ({
    ...tool,
    fields: tool.fields.map(field => ({ ...field, options: field.options ? field.options.map(option => ({ ...option })) : undefined }))
  }));
}

async function isSafePrivateDirectory(directory) {
  const resolved = path.resolve(directory);
  const filesystemRoot = path.parse(resolved).root;
  let current = filesystemRoot;
  for (const part of resolved.slice(filesystemRoot.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    let stat;
    try { stat = await fs.lstat(current); }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    if (current === resolved && (stat.mode & 0o077) !== 0) return false;
  }
  return true;
}

async function listStoredProfilePlayers({ root = process.cwd(), host, port = 25565, candidates = [], env = process.env } = {}) {
  if (typeof host !== 'string' || !host.trim() || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw TypeError('A valid runtime server host and port are required.');
  }
  const names = [...new Set(candidates.map(value => String(value || '').trim()).filter(value => PLAYER.test(value)).map(value => value.toLowerCase()))];
  if (!names.length) return [];
  let server;
  try { server = scopeForServer(host.trim(), port); }
  catch (_) { return []; }
  const directory = path.resolve(root, 'data/player-profiles');
  const serverDirectory = path.join(directory, server);
  try {
    if (!await isSafePrivateDirectory(directory) || !await isSafePrivateDirectory(serverDirectory)) return [];
    const entries = new Set((await fs.readdir(serverDirectory)).filter(name => /^[a-f0-9]{64}\.json\.enc$/u.test(name)));
    const found = [];
    for (const player of names) {
      let filename;
      try { filename = getEncryptedProfileFilename(player, server, env); }
      catch (_) { return []; }
      if (!entries.has(filename)) continue;
      const stat = await fs.lstat(path.join(serverDirectory, filename));
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0 ||
          stat.size > MAX_PROFILE_BYTES) continue;
      found.push(player);
    }
    return found.sort((a, b) => a.localeCompare(b));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function cleanOutput(value, max = MAX_OUTPUT_BYTES) {
  return String(value || '').replace(/\u0000/g, '').slice(0, max);
}

function spawnTool({ root, script, args = [], env = process.env, timeoutMs = 30000 }) {
  const scriptPath = path.join(root, 'tools', script);
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(process.execPath, [scriptPath, ...args], {
        cwd: root,
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
    } catch (error) { reject(error); return; }

    let stdout = '', stderr = '', timedOut = false, outputLimited = false, settled = false;
    const finish = (error, code = null, signal = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) { reject(error); return; }
      resolve({
        exitCode: Number.isInteger(code) ? code : 1,
        signal: signal || null,
        timedOut,
        outputLimited,
        stdout: cleanOutput(stdout),
        stderr: cleanOutput(stderr, 32768)
      });
    };
    const append = (current, chunk) => {
      const remaining = Math.max(0, MAX_OUTPUT_BYTES - Buffer.byteLength(stdout) - Buffer.byteLength(stderr));
      const keep = Math.min(chunk.length, remaining);
      if (keep < chunk.length) {
        outputLimited = true;
        child.kill('SIGTERM');
      }
      return keep > 0 ? current + chunk.toString('utf8', 0, keep) : current;
    };
    child.stdout.on('data', chunk => { stdout = append(stdout, chunk); });
    child.stderr.on('data', chunk => { stderr = append(stderr, chunk); });
    child.once('error', error => finish(error));
    child.once('close', (code, signal) => finish(null, code, signal));
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      const force = setTimeout(() => child.kill('SIGKILL'), 1000);
      force.unref();
    }, timeoutMs);
    timer.unref();
  });
}

function parseIso(value, label) {
  if (typeof value !== 'string' || !value.trim()) return null;
  if (value.length > 64 || !Number.isFinite(Date.parse(value))) throw Error(label + ' must be a valid ISO 8601 date/time.');
  return new Date(value).toISOString();
}

function buildInvocation(name, args, { host, port } = {}) {
  switch (name) {
    case 'diagnose':
      if (typeof host !== 'string' || !host.trim() || host.length > 253 ||
          !Number.isInteger(port) || port < 1 || port > 65535) throw Error('The active Minecraft server scope is unavailable.');
      return { script: 'diagnose.js', args: [host.trim(), String(port)], timeoutMs: 10000 };
    case 'check-data-policy':
      return { script: 'check-data-policy.js', args: [], timeoutMs: 10000 };
    case 'logs-status':
      return { script: 'logs-status.js', args: [], timeoutMs: 45000 };
    case 'logs-admin':
      if (!['verify', 'recover', 'cleanup'].includes(args.action)) throw Error('Choose a supported read-only log operation.');
      return { script: 'logs-admin.js', args: [args.action], timeoutMs: 45000 };
    case 'logs-range': {
      const now = Date.now();
      const from = parseIso(args.from, 'From') || new Date(now - 24 * 60 * 60 * 1000).toISOString();
      const to = parseIso(args.to, 'To') || new Date(now).toISOString();
      if (Date.parse(from) >= Date.parse(to)) throw Error('From must be earlier than To.');
      const level = args.minLevel === undefined ? '' : String(args.minLevel).toUpperCase();
      if (level && !LEVELS.has(level)) throw Error('Choose a valid minimum log level.');
      const limit = args.limit === undefined || args.limit === '' ? 250 : Number(args.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 250) throw Error('Limit must be between 1 and 250.');
      const argv = ['--from', from, '--to', to, '--limit', String(limit)];
      if (level) argv.push('--min-level', level);
      return { script: 'logs-range.js', args: argv, timeoutMs: 45000 };
    }
    case 'logs-follow':
      return { script: 'logs-follow.js', args: ['--once', '--tail', '100', '--format', 'text'], timeoutMs: 15000 };
    case 'movement-report':
      return { script: 'follow-log.js', args: [], timeoutMs: 20000 };
    case 'apply-pathfinder-patch':
      if (args.confirmed !== true) throw Error('Confirm the node_modules modification before running this tool.');
      return { script: 'apply-pathfinder-patch.js', args: [], timeoutMs: 15000 };
    default:
      throw Error('Unknown or unavailable developer tool.');
  }
}

async function runDeveloperTool({ name, arguments: args = {}, root = process.cwd(), host, port = 25565, env = process.env, recoverPlayerProfile = null } = {}) {
  if (typeof name !== 'string' || !TOOL_CATALOG.some(tool => tool.id === name && tool.enabled)) {
    throw Error('Unknown or unavailable developer tool.');
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw TypeError('Tool arguments must be an object.');
  if (name === 'recover-player-profile') {
    const player = typeof args.player === 'string' ? args.player.trim() : '';
    if (!PLAYER.test(player)) throw Error('Select or enter a valid Minecraft player name.');
    if (args.confirmSensitive !== true) throw Error('Confirm that you authorize AI analysis of this player’s offline chat.');
    if (typeof host !== 'string' || !host.trim() || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw Error('The active Minecraft server scope is unavailable.');
    }
    if (typeof recoverPlayerProfile !== 'function') {
      throw Error('Emergency profile recovery is unavailable in this runtime.');
    }
    return recoverPlayerProfile({ player, root, host: host.trim(), port });
  }
  if (name === 'decrypt-player-profiles') {
    const player = typeof args.player === 'string' ? args.player.trim() : '';
    if (!PLAYER.test(player)) throw Error('Select or enter a valid Minecraft player name.');
    if (args.confirmSensitive !== true) throw Error('Confirm that you understand the decrypted profile contains private player data.');
    if (typeof host !== 'string' || !host.trim() || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw Error('The active Minecraft server scope is unavailable.');
    }
    let output = '';
    const exitCode = await decryptProfilesMain([
      '--host', host.trim(), '--port', String(port),
      '--directory', path.join(root, 'data/player-profiles'),
      '--player', player, '--compact'
    ], env, { stdout: { write: value => { output += String(value); return true; } } });
    let document;
    try { document = JSON.parse(output); }
    catch (_) { throw Error('Profile decrypt utility returned invalid JSON.'); }
    return { exitCode, document };
  }
  const invocation = buildInvocation(name, args, { host, port });
  return spawnTool({ root, script: invocation.script, args: invocation.args, env, timeoutMs: invocation.timeoutMs });
}

module.exports = {
  TOOL_CATALOG, getDeveloperToolCatalog, listStoredProfilePlayers,
  buildInvocation, runDeveloperTool
};
