// MCPTool interactive terminal dashboard
// Drop-in replacement for src/scripts/connect.js
// Requires: mineflayer and blessed

'use strict';

const mineflayer = require('mineflayer');
const blessed = require('blessed');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

if (process.argv.length < 6) {
  console.error('Usage: node connect.js <host> <port> <username> <version> <spaces>');
  process.exit(1);
}

const host = process.argv[2];
const port = Number.parseInt(process.argv[3], 10);
const username = process.argv[4];
const version = process.argv[5];
const spaces = process.argv[6] || '0';
const autoAuth = process.argv[7] === 'true';

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Invalid port.');
  process.exit(1);
}

let bot = null;
let ready = false;
let shuttingDown = false;
let statusTimer = null;
let movement = null;
let authAttempted = false;
const authFile = path.resolve(process.cwd(), 'auth-data.json');
const authKey = `${host}:${port}|${username}`;
let authStore = { version: 1, accounts: {} };

function loadAuthStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(authFile, 'utf8'));
    if (parsed && parsed.accounts && typeof parsed.accounts === 'object') authStore = parsed;
  } catch (error) {
    if (error.code !== 'ENOENT') log('WARN', `Could not read auth-data.json: ${error.message}`);
  }
}

function saveAuthRecord(record) {
  authStore.accounts[authKey] = {
    host, port, username,
    ...record,
    updatedAt: new Date().toISOString()
  };
  const temporary = `${authFile}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(authStore, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temporary, authFile);
  try { fs.chmodSync(authFile, 0o600); } catch (_) {}
}

function getAuthRecord() {
  return authStore.accounts[authKey] || null;
}

function makeRandomPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const length = crypto.randomInt(8, 17);
  let password = '';
  for (let i = 0; i < length; i++) password += alphabet[crypto.randomInt(0, alphabet.length)];
  return password;
}

function sendAuthCommand(command, description) {
  if (!bot || shuttingDown) return;
  try {
    bot.chat(command);
    log('AUTH', `${description} command sent; waiting for server response.`);
  } catch (error) {
    log('ERROR', `Authentication command failed: ${error.message}`);
  }
}

function handleAuthMessage(rawMessage) {
  if (!autoAuth || !bot || shuttingDown) return;
  const text = cleanText(rawMessage).replace(/\s+/g, ' ').trim();
  if (!text) return;
  const record = getAuthRecord();
  const saysAlreadyRegistered = /(already\s+registered|account\s+already\s+exists|username\s+already\s+registered|قبلاً\s*ثبت|قبلا\s*ثبت|از\s*قبل\s*ثبت)/i.test(text);
  const asksLogin = /(\/login|please\s+login|please\s+log\s*in|enter\s+your\s+password|لطفاً?\s*(وارد|ورود)|ابتدا\s*(وارد|ورود))/i.test(text);
  const asksRegister = /(\/register|please\s+register|you\s+need\s+to\s+register|لطفاً?\s*ثبت\s*نام|ابتدا\s*ثبت\s*نام)/i.test(text);
  const loginSuccess = /(successfully\s+logged\s*in|login\s+successful|you\s+are\s+now\s+logged\s*in|ورود\s*موفق)/i.test(text);
  const registerSuccess = /(successfully\s+registered|registration\s+successful|account\s+created|ثبت\s*نام\s*موفق)/i.test(text);

  if (loginSuccess && record && record.password) {
    saveAuthRecord({ ...record, status: 'registered' });
    log('AUTH', 'Server confirmed successful login.');
    return;
  }
  if (registerSuccess && record && record.password) {
    saveAuthRecord({ ...record, status: 'registered' });
    log('AUTH', 'Server confirmed successful registration; credentials saved locally.');
    return;
  }
  if (saysAlreadyRegistered && record && record.status === 'pending_registration') {
    authAttempted = true;
    saveAuthRecord({ ...record, status: 'already_registered', password: null });
    log('WARN', `Username ${username} is already registered, but no existing password was saved.`);
    return;
  }
  if (authAttempted) return;
  if (saysAlreadyRegistered) {
    if (record && record.password) {
      authAttempted = true;
      sendAuthCommand(`/login ${record.password}`, 'Auto-login (account already registered)');
    } else {
      authAttempted = true;
      saveAuthRecord({ status: 'already_registered', password: null });
      log('WARN', `Username ${username} is already registered on this server, but no saved password exists. Automatic login is not possible.`);
    }
    return;
  }
  if (asksLogin) {
    authAttempted = true;
    if (record && record.password) {
      sendAuthCommand(`/login ${record.password}`, 'Auto-login');
    } else {
      saveAuthRecord({ status: 'already_registered', password: null });
      log('WARN', `Username ${username} is already registered, but no saved password exists. Automatic login is not possible.`);
    }
    return;
  }
  if (asksRegister && (!record || !record.password)) {
    authAttempted = true;
    const password = makeRandomPassword();
    saveAuthRecord({ password, status: 'pending_registration' });
    sendAuthCommand(`/register ${password} ${password}`, 'Auto-register');
  }
}

const chatLines = [];
const logLines = [];
const MAX_LINES = 500;

const screen = blessed.screen({
  smartCSR: true,
  title: `FILbot — ${host}:${port}`,
  fullUnicode: true,
  dockBorders: false
});

const chatPanel = blessed.box({
  parent: screen,
  top: 0,
  left: 0,
  width: 1,
  height: 1,
  label: ' SERVER CHAT ',
  border: { type: 'line' },
  scrollable: true,
  alwaysScroll: true,
  scrollbar: { ch: ' ', inverse: true },
  keys: true,
  mouse: true,
  tags: false,
  style: {
    border: { fg: 'cyan' },
    label: { fg: 'cyan', bold: true },
    fg: 'white'
  }
});

const statusPanel = blessed.box({
  parent: screen,
  top: 0,
  left: 1,
  width: 1,
  height: 1,
  label: ' BOT / SERVER STATUS ',
  border: { type: 'line' },
  tags: false,
  style: {
    border: { fg: 'green' },
    label: { fg: 'green', bold: true },
    fg: 'white'
  }
});

const logPanel = blessed.box({
  parent: screen,
  top: 1,
  left: 1,
  width: 1,
  height: 1,
  label: ' BOT EVENTS / LOGS ',
  border: { type: 'line' },
  scrollable: true,
  alwaysScroll: true,
  keys: true,
  mouse: true,
  tags: false,
  style: {
    border: { fg: 'yellow' },
    label: { fg: 'yellow', bold: true },
    fg: 'white'
  }
});

const divider = blessed.box({
  parent: screen,
  top: 0,
  left: 0,
  width: 1,
  height: 1,
  content: '',
  border: { left: { ch: '│', fg: 'gray' } },
  style: { fg: 'gray', border: { fg: 'gray' } },
  tags: false
});

const input = blessed.textbox({
  parent: screen,
  bottom: 0,
  left: 0,
  width: '100%',
  height: 3,
  label: ' COMMAND INPUT  (Enter: run · ↑/↓: history · Ctrl+C: quit) ',
  border: { type: 'line' },
  inputOnFocus: true,
  keys: true,
  mouse: true,
  cursor: 'line',
  style: {
    border: { fg: 'white' },
    label: { fg: 'white', bold: true },
    fg: 'white',
    focus: { border: { fg: 'cyan' } }
  }
});

const history = [];
let historyIndex = 0;

// Compute integer cell coordinates instead of percentage dimensions. Blessed's
// percentage sizing plus borders can overlap by one cell at panel boundaries.
function layoutPanels() {
  const width = Math.max(20, screen.width);
  const height = Math.max(8, screen.height);
  const inputHeight = 3;
  const workHeight = Math.max(5, height - inputHeight);
  const leftWidth = Math.max(10, Math.floor((width - 1) / 2));
  const rightLeft = leftWidth + 1; // reserve one full cell for the divider
  const rightWidth = Math.max(10, width - rightLeft);
  const statusHeight = Math.max(4, Math.min(workHeight - 4, Math.floor(workHeight * 0.55)));
  const logTop = statusHeight + 1; // keep a blank row between the two right panels
  const logHeight = Math.max(3, workHeight - logTop);

  chatPanel.position = { left: 0, top: 0, width: leftWidth, height: workHeight };
  statusPanel.position = { left: rightLeft, top: 0, width: rightWidth, height: statusHeight };
  logPanel.position = { left: rightLeft, top: logTop, width: rightWidth, height: logHeight };
  divider.position = { left: leftWidth, top: 0, width: 1, height: workHeight };
  input.position = { left: 0, bottom: 0, width, height: inputHeight };
  screen.render();
}

function timestamp() {
  return new Date().toLocaleTimeString([], { hour12: false });
}

function cleanText(value) {
  return String(value ?? '')
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/§[0-9a-fk-or]/gi, '')
    .replace(/\r/g, '');
}

function addLine(target, panel, prefix, message) {
  const compact = cleanText(message).replace(/\s+/g, ' ').trim();
  const line = `[${timestamp()}] ${prefix}${compact}`;
  target.push(line);
  if (target.length > MAX_LINES) target.splice(0, target.length - MAX_LINES);
  panel.setContent(target.join('\n'));
  panel.setScrollPerc(100);
  screen.render();
}

function log(level, message) {
  const shortLevel = ({ CONNECTED: 'UP', DISCONNECTED: 'DOWN', 'NETWORK/CLIENT ERROR': 'ERR' })[level] || level;
  addLine(logLines, logPanel, `[${shortLevel}] `, message);
}

function chat(message) {
  addLine(chatLines, chatPanel, '', message);
}

function renderStatus() {
  const p = bot && bot.entity ? bot.entity.position : null;
  const players = bot && bot.players ? Object.keys(bot.players) : [];
  const playerCount = players.length;
  const ping = bot && bot.player && Number.isFinite(bot.player.ping)
    ? `${bot.player.ping} ms`
    : 'unknown';
  const position = p
    ? `${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}`
    : 'not spawned';
  const health = bot && Number.isFinite(bot.health) ? `${bot.health}/20` : 'unknown';
  const food = bot && Number.isFinite(bot.food) ? `${bot.food}/20` : 'unknown';
  const dimension = bot && bot.game ? (bot.game.dimension || 'unknown') : 'unknown';
  const held = bot && bot.heldItem ? bot.heldItem.name : 'empty';
  const moveState = movement ? movement : 'idle';

  statusPanel.setContent([
    `Connection : ${ready ? 'CONNECTED' : 'CONNECTING / OFFLINE'}`,
    `Target     : ${host}:${port}`,
    `Username   : ${username}`,
    `Version    : ${version}`,
    `Ping       : ${ping}`,
    `Players    : ${playerCount}`,
    `Health     : ${health}`,
    `Food       : ${food}`,
    `Position   : ${position}`,
    `Dimension  : ${dimension}`,
    `Held item  : ${held}`,
    `Movement   : ${moveState}`,
    '',
    'Online players:',
    ...players.slice(0, 14).map(name => ` • ${name}`),
    ...(playerCount > 14 ? [` • ... and ${playerCount - 14} more`] : [])
  ].join('\n'));
  screen.render();
}

function stopMovement() {
  if (!bot) return;
  const controls = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'];
  for (const control of controls) {
    try { bot.setControlState(control, false); } catch (_) {}
  }
  movement = null;
  renderStatus();
}

function setMovement(control) {
  if (!ready || !bot) {
    log('WARN', 'Bot is not connected yet.');
    return;
  }
  const allowed = ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'];
  if (!allowed.includes(control)) {
    log('ERROR', `Unknown movement: ${control}`);
    return;
  }
  const next = !bot.getControlState(control);
  if (next) {
    stopMovement();
    bot.setControlState(control, true);
    movement = control;
  } else {
    bot.setControlState(control, false);
    movement = null;
  }
  log('INFO', `${control} ${next ? 'enabled' : 'disabled'}`);
  renderStatus();
}

function sendChat(message) {
  if (!ready || !bot) return log('WARN', 'Cannot send chat: bot is not connected.');
  if (!message) return;
  try {
    bot.chat(message);
    log('OUT', `Chat sent: ${message}`);
  } catch (error) {
    log('ERROR', `Chat send failed: ${error.message}`);
  }
}

function sendCommand(command) {
  const normalized = command.startsWith('/') ? command : `/${command}`;
  sendChat(normalized);
  log('INFO', 'Sent to server; this does not prove the server executed it.');
}

async function runFile(filename) {
  const fullPath = path.resolve(process.cwd(), 'files', filename);
  let lines;
  try {
    lines = fs.readFileSync(fullPath, 'utf8')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
  } catch (error) {
    log('ERROR', `Cannot read ${fullPath}: ${error.message}`);
    return;
  }
  log('INFO', `Sending ${lines.length} lines from ${filename}`);
  for (const line of lines) {
    if (!ready || !bot || shuttingDown) break;
    sendChat(line);
    await new Promise(resolve => setTimeout(resolve, 1100));
  }
  log('INFO', `Finished file: ${filename}`);
}

async function listPluginsHints() {
  if (!ready || !bot) return log('WARN', 'Bot is not connected.');
  const probes = ['/version ', '/about ', '/plugins '];
  log('INFO', 'Checking tab completion suggestions (results depend on server settings).');
  for (const probe of probes) {
    try {
      const result = await bot.tabComplete(probe);
      const matches = Array.isArray(result) ? result.map(x => x.match || String(x)) : [];
      if (matches.length) log('DATA', `${probe.trim()}: ${matches.join(', ')}`);
    } catch (error) {
      log('WARN', `Tab completion unavailable for ${probe.trim()}: ${error.message}`);
    }
  }
}

function showPlayers() {
  if (!bot || !bot.players) return log('WARN', 'Player list is not available.');
  const rows = Object.values(bot.players).map(p =>
    `${p.username} | UUID: ${p.uuid || 'unknown'} | ping: ${p.ping ?? 'unknown'}`
  );
  log('DATA', rows.length ? rows.join(' || ') : 'No players currently listed.');
}

function showHelp() {
  [
    'Commands:',
    '  chat <message>        Send a public chat message',
    '  cmd <command>         Send a server command (slash added automatically)',
    '  .move <direction>     Toggle forward/back/left/right/jump/sprint/sneak',
    '  stop                  Stop all movement',
    '  .players              Print currently known players',
    '  .plugins              Query tab-completion hints (not a guaranteed plugin list)',
    '  .file <filename>      Send lines from files/<filename> at 1.1s intervals',
    '  .help                 Show this help',
    '  Auto-auth             Enable with launcher flag --auto-auth (or --auto-login)',
    '  .exit                 Disconnect and close dashboard',
    '  Plain text            Also sends a chat message'
  ].forEach(line => log('HELP', line));
}

async function executeCommand(raw) {
  const text = raw.trim();
  if (!text) return;
  log('INPUT', text);

  const firstSpace = text.indexOf(' ');
  const command = firstSpace === -1 ? text : text.slice(0, firstSpace);
  const rest = firstSpace === -1 ? '' : text.slice(firstSpace + 1).trim();

  if (command === '.help' || command === 'help') return showHelp();
  if (command === '.exit' || command === 'exit' || command === 'quit') return shutdown();

  if (command === 'chat') {
    if (!rest) return log('WARN', 'Usage: chat <message>');
    return sendChat(rest);
  }

  if (command === 'cmd') {
    if (!rest) return log('WARN', 'Usage: cmd <server command>');
    return sendCommand(rest);
  }

  if (command === 'stop') {
    stopMovement();
    log('INFO', 'All movement controls released.');
    return;
  }

  if (command === '.move') {
    if (!rest) return log('WARN', 'Usage: .move <forward|back|left|right|jump|sprint|sneak>');
    return setMovement(rest.split(/\s+/)[0]);
  }

  if (command === '.players') return showPlayers();
  if (command === '.plugins') return listPluginsHints();

  if (command === '.file') {
    if (!rest) return log('WARN', 'Usage: .file <filename>');
    return runFile(rest);
  }

  if (text.endsWith(' ')) {
    try {
      const suggestions = await bot.tabComplete(text);
      log('DATA', `Suggestions: ${(suggestions || []).map(x => x.match || x).join(', ')}`);
    } catch (error) {
      log('WARN', `Tab completion failed: ${error.message}`);
    }
    return;
  }

  // Convenient fallback: unprefixed text is sent as chat.
  sendChat(text);
}

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  ready = false;
  if (statusTimer) clearInterval(statusTimer);

  // Release every control before closing the socket.
  if (bot) {
    for (const control of ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak']) {
      try { bot.setControlState(control, false); } catch (_) {}
    }
  }
  movement = null;

  try { if (bot && bot.quit) bot.quit('Dashboard closed'); } catch (_) {}

  // Restore the terminal even if Mineflayer does not emit `end` promptly.
  const cleanup = () => {
    try { screen.destroy(); } catch (_) {}
    process.exitCode = 0;
  };
  const fallback = setTimeout(() => {
    cleanup();
    process.exit(0);
  }, 700);
  if (!bot) cleanup();
}

input.on('submit', value => {
  input.clearValue();
  input.focus();
  executeCommand(value).catch(error => log('ERROR', error.stack || error.message));
  screen.render();
});

screen.key(['C-c'], () => shutdown());
input.on('keypress', (_ch, key) => {
  if (key && key.ctrl && key.name === 'c') shutdown();
});
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
screen.key(['escape'], () => {
  stopMovement();
  log('INFO', 'Escape: movement stopped.');
});
screen.key(['up'], () => {
  if (!history.length) return;
  historyIndex = Math.max(0, historyIndex - 1);
  input.setValue(history[historyIndex] || '');
  screen.render();
});
screen.key(['down'], () => {
  historyIndex = Math.min(history.length, historyIndex + 1);
  input.setValue(history[historyIndex] || '');
  screen.render();
});

// Store submitted commands for ↑/↓ history.
input.on('submit', value => {
  const text = String(value || '').trim();
  if (text) {
    history.push(text);
    if (history.length > 100) history.shift();
    historyIndex = history.length;
  }
});

function connect() {
  loadAuthStore();
  log('INFO', `Connecting directly to ${host}:${port}`);
  log('INFO', `Automatic authentication: ${autoAuth ? 'enabled' : 'disabled'}`);
  log('INFO', 'If the network edge blocks this source IP, a client-side UI change cannot alter it.');
  try {
    bot = mineflayer.createBot({
      host,
      port,
      username,
      version,
      hideErrors: false
    });
  } catch (error) {
    log('FATAL', error.stack || error.message);
    return;
  }

  bot.on('login', () => {
    ready = true;
    log('CONNECTED', `Minecraft login accepted by ${host}:${port}`);
    renderStatus();
  });

  bot.on('spawn', () => {
    ready = true;
    log('INFO', 'Spawn event received; world state is available.');
    renderStatus();
  });

  bot.on('message', message => {
    // Use one chat event only to avoid duplicate output from message + messagestr.
    const messageText = message && typeof message.toString === 'function' ? message.toString() : String(message);
    chat(messageText);
    handleAuthMessage(messageText);
  });

  // Player join/leave traffic belongs to the server/player feed, not bot logs.
  // Refresh the status panel without polluting the bot event log.
  bot.on('playerJoined', renderStatus);
  bot.on('playerLeft', renderStatus);

  bot.on('kicked', reason => {
    ready = false;
    stopMovement();
    let detail;
    try {
      detail = typeof reason === 'string' ? reason : JSON.stringify(reason);
    } catch (_) {
      detail = String(reason);
    }
    log('KICKED', detail);
    renderStatus();
  });

  bot.on('error', error => {
    ready = false;
    stopMovement();
    log('NETWORK/CLIENT ERROR', `${error.code || error.name || 'Error'}: ${error.message || error}`);
    renderStatus();
  });

  bot.on('end', reason => {
    ready = false;
    stopMovement();
    log('DISCONNECTED', reason || 'Connection ended');
    renderStatus();
  });

  statusTimer = setInterval(renderStatus, 1000);
  renderStatus();
}

screen.on('resize', layoutPanels);
layoutPanels();
input.focus();
showHelp();
connect();
