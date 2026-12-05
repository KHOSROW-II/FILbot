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
const autoAuthAttempts = Number.parseInt(process.argv[7] || '0', 10);
const autoAuth = Number.isInteger(autoAuthAttempts) && autoAuthAttempts > 0;
const keyControlEnabledAtStart = process.argv[8] === 'true';
const registerCommand = (process.env.FILBOT_REGISTER_COMMAND || 'register').trim().replace(/^\/+/, '');
const loginCommand = (process.env.FILBOT_LOGIN_COMMAND || 'login').trim().replace(/^\/+/, '');

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('Invalid port.');
  process.exit(1);
}

let bot = null;
let ready = false;
let shuttingDown = false;
let statusTimer = null;
let movement = null;
let followTimer = null;
let followUsername = null;
let keyControlEnabled = keyControlEnabledAtStart;
let authAttempted = false;
let authFallbackTimer = null;
let receivedServerMessage = false;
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
  const length = crypto.randomInt(8, 13);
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

function forceAutoRegisterAfterSilence() {
  if (!autoAuth || !bot || shuttingDown || authAttempted || receivedServerMessage) return;

  const record = getAuthRecord();
  const hasSavedPassword = Boolean(record && record.password);
  const knownRegistered = Boolean(record && ['registered', 'already_registered'].includes(record.status));

  authAttempted = true;

  // If this account was previously confirmed as registered, log in instead
  // of trying to register it again.
  if (knownRegistered) {
    if (hasSavedPassword) {
      sendAuthCommand(`/${loginCommand} ${record.password}`, 'Auto-login (5-second fallback)');
    } else {
      log('WARN', 'No server chat arrived within 5 seconds, but this account is already marked registered and has no saved password. Skipping forced registration.');
    }
    return;
  }

  const password = hasSavedPassword ? record.password : makeRandomPassword();
  const repeatCount = Math.min(10, Math.max(1, autoAuthAttempts));
  saveAuthRecord({ ...(record || {}), password, status: 'pending_registration', registerArguments: repeatCount });
  const repeatedPassword = Array(repeatCount).fill(password).join(' ');
  sendAuthCommand(`/${registerCommand} ${repeatedPassword}`, `Forced auto-register after 5 seconds of server-chat silence (${repeatCount} password argument${repeatCount === 1 ? '' : 's'})`);
}

function handleAuthMessage(rawMessage) {
  if (!autoAuth || !bot || shuttingDown) return;
  const text = cleanText(rawMessage).replace(/\s+/g, ' ').trim();
  if (!text) return;
  const record = getAuthRecord();
  const saysAlreadyRegistered = /(already\s+registered|account\s+(?:is\s+)?registered|account\s+already\s+exists|username\s+already\s+registered|قبلاً\s*ثبت|قبلا\s*ثبت|از\s*قبل\s*ثبت)/i.test(text);
  const asksLogin = /(\/?login\b|please\s+log\s*in|enter\s+your\s+password|لطفاً?\s*(وارد|ورود)|ابتدا\s*(وارد|ورود))/i.test(text);
  const asksRegister = /(\/?register\b|please\s+register|you\s+need\s+to\s+register|لطفاً?\s*ثبت\s*نام|ابتدا\s*ثبت\s*نام)/i.test(text);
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
  // A saved registered account must log in even if a plugin uses a generic
  // registration-looking prompt. Never generate a second password for it.
  const hasSavedPassword = Boolean(record && record.password);
  const knownRegistered = Boolean(record && ['registered', 'already_registered'].includes(record.status));
  if (saysAlreadyRegistered || asksLogin || (knownRegistered && asksRegister)) {
    authAttempted = true;
    if (hasSavedPassword) {
      sendAuthCommand(`/${loginCommand} ${record.password}`, 'Auto-login');
    } else {
      saveAuthRecord({ status: 'already_registered', password: null });
      log('WARN', `Username ${username} is already registered, but auth-data.json has no saved password. Automatic login is not possible.`);
    }
    return;
  }

  // Allow a late "already registered" or login prompt to recover from the
  // 5-second forced-registration fallback, but never send registration twice.
  if (authAttempted) return;

  if (asksRegister && !knownRegistered) {
    authAttempted = true;
    const password = hasSavedPassword ? record.password : makeRandomPassword();
    saveAuthRecord({ ...(record || {}), password, status: 'pending_registration', registerArguments: autoAuthAttempts });
    const repeatCount = Math.min(10, Math.max(1, autoAuthAttempts));
    const repeatedPassword = Array(repeatCount).fill(password).join(' ');
    sendAuthCommand(`/${registerCommand} ${repeatedPassword}`, `Auto-register (${repeatCount} password argument${repeatCount === 1 ? '' : 's'})`);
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
let completionState = null;
let movementKeyTimer = null;

async function completeInput() {
  const current = String(input.getValue() || '');
  if (!current) return;
  if (completionState && current === completionState.lastValue) {
    completionState.index = (completionState.index + 1) % completionState.items.length;
    completionState.lastValue = completionState.items[completionState.index];
    input.setValue(completionState.lastValue);
    screen.render();
    return;
  }
  const localCommands = ['chat ', 'cmd ', '.move ', '.keycontroll ', 'stop', '.players', '.follow ', '.unfollow', '.item ', '.plugins', '.file ', '.help', '.exit'];
  let matches = [];
  if (current.startsWith('cmd ')) {
    if (!ready || !bot) return log('WARN', 'Server tab completion requires a connected bot.');
    let query = current.slice(4);
    if (!query.startsWith('/')) query = `/${query}`;
    try {
      const result = await bot.tabComplete(query, true, false, 3000);
      matches = (result || []).map(entry => typeof entry === 'string' ? entry : entry.match).filter(Boolean)
        .map(match => `cmd ${match}`);
    } catch (error) {
      log('WARN', `Server tab completion failed: ${error.message}`);
      return;
    }
  } else {
    matches = localCommands.filter(value => value.startsWith(current));
  }
  if (!matches.length) {
    completionState = null;
    return log('INFO', 'No completion matches.');
  }
  completionState = { items: matches, index: 0, lastValue: matches[0] };
  input.setValue(matches[0]);
  if (matches.length > 1) log('DATA', `Tab matches (${matches.length}): ${matches.slice(0, 12).join(' | ')}`);
  screen.render();
}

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
  if (movementKeyTimer) clearTimeout(movementKeyTimer);
  movementKeyTimer = null;
  if (followTimer) clearInterval(followTimer);
  followTimer = null;
  followUsername = null;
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

function followPlayer(playerName) {
  if (!ready || !bot) return log('WARN', 'Bot is not connected yet.');
  if (!playerName) return log('WARN', 'Usage: .follow <player>');
  const player = bot.players[playerName];
  if (!player) return log('WARN', `Player ${playerName} is not currently known to the bot.`);
  if (!player.entity) return log('WARN', `Player ${playerName} is online but has not spawned nearby.`);
  if (!bot.entity) return log('WARN', 'Bot has not spawned into the world yet.');

  stopMovement();
  followUsername = playerName;
  movement = `following ${playerName}`;
  log('INFO', `Following ${playerName}. Use stop or .unfollow to stop.`);
  followTimer = setInterval(async () => {
    if (!ready || !bot || !followUsername) return stopMovement();
    const target = bot.players[followUsername] && bot.players[followUsername].entity;
    if (!target) {
      log('WARN', `Lost sight of ${followUsername}; follow stopped.`);
      stopMovement();
      return;
    }
    const distance = bot.entity.position.distanceTo(target.position);
    if (distance <= 2.5) {
      bot.setControlState('forward', false);
    } else {
      bot.setControlState('forward', true);
      try { await bot.lookAt(target.position.offset(0, 1, 0), true); } catch (_) {}
    }
    renderStatus();
  }, 300);
  renderStatus();
}

async function addCreativeItem(itemName, countText, slotText) {
  if (!ready || !bot) return log('WARN', 'Bot is not connected yet.');
  if (!bot.game || !(String(bot.game.gameMode || '').toLowerCase() === 'creative' || bot.game.gameMode === 1)) {
    return log('WARN', 'The .item command works only when the bot is in Creative mode.');
  }
  if (!bot.creative || typeof bot.creative.setInventorySlot !== 'function') {
    return log('ERROR', 'Creative inventory API is unavailable in this Mineflayer version.');
  }
  const normalized = String(itemName || '').toLowerCase().replace(/\s+/g, '_');
  const itemDef = bot.registry && bot.registry.itemsByName && bot.registry.itemsByName[normalized];
  if (!itemDef) return log('ERROR', `Unknown item: ${itemName}. Use the Minecraft item name, e.g. diamond_block.`);
  const count = countText ? Number.parseInt(countText, 10) : 1;
  const slot = slotText ? Number.parseInt(slotText, 10) : 36;
  if (!Number.isInteger(count) || count < 1 || count > 64) return log('ERROR', 'Item count must be between 1 and 64.');
  if (!Number.isInteger(slot) || slot < 9 || slot > 44) return log('ERROR', 'Inventory slot must be between 9 and 44 (36–44 are hotbar slots).');
  try {
    const Item = require('prismarine-item')(bot.version);
    await bot.creative.setInventorySlot(slot, new Item(itemDef.id, count, 0));
    log('INFO', `Creative item set: ${normalized} x${count} in inventory slot ${slot}.`);
  } catch (error) {
    log('ERROR', `Could not set creative inventory slot: ${error.message}`);
  }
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

function setKeyControl(value) {
  if (value === 'on' || value === 'enable') keyControlEnabled = true;
  else if (value === 'off' || value === 'disable') keyControlEnabled = false;
  else keyControlEnabled = !keyControlEnabled;
  if (!keyControlEnabled) stopMovement();
  log('INFO', `Keyboard movement ${keyControlEnabled ? 'enabled' : 'disabled'} (WASD / Space; F6 toggles).`);
}

function showHelp() {
  [
    'Commands:',
    '  chat <message>        Send a public chat message',
    '  cmd <command>         Send a server command (slash added automatically)',
    '  .move <direction>     Toggle forward/back/left/right/jump/sprint/sneak',
    '  .keycontroll [on|off] Toggle keyboard movement (WASD / Space; F6)',
    '  stop                  Stop all movement',
    '  .players              Print currently known players',
    '  .follow <player>      Follow a currently visible player (simple steering)',
    '  .unfollow / stop      Stop following and release movement',
    '  .item <name> [count] [slot]  Put an item into inventory in Creative mode',
    '  .plugins              Query tab-completion hints (not a guaranteed plugin list)',
    '  .file <filename>      Send lines from files/<filename> at 1.1s intervals',
    '  .help                 Show this help',
    '  Auto-auth             --auto-auth [1..10], default: 2 password arguments',
    '  Key control           --key-control; WASD/Space toggles movement when input is empty; F6 toggles it',
    '  Tab                   Complete local commands or server commands after cmd',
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

  if (command === '.keycontroll' || command === 'keycontroll') return setKeyControl(rest.toLowerCase());
  if (command === '.players') return showPlayers();
  if (command === '.follow') return followPlayer(rest.split(/\s+/)[0]);
  if (command === '.unfollow') { stopMovement(); log('INFO', 'Follow stopped.'); return; }
  if (command === '.item') {
    const parts = rest.split(/\s+/).filter(Boolean);
    if (!parts.length) return log('WARN', 'Usage: .item <item_name> [count] [slot]');
    return addCreativeItem(parts[0], parts[1], parts[2]);
  }
  if (command === '.plugins') return listPluginsHints();

  if (command === '.file') {
    if (!rest) return log('WARN', 'Usage: .file <filename>');
    return runFile(rest);
  }

  // Convenient fallback: unprefixed text is sent as chat.
  sendChat(text);
}

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  ready = false;
  if (statusTimer) clearInterval(statusTimer);
  if (authFallbackTimer) clearTimeout(authFallbackTimer);
  authFallbackTimer = null;
  if (followTimer) clearInterval(followTimer);
  followTimer = null;
  followUsername = null;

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
  const submitted = String(value || '').trim();
  if (submitted) {
    history.push(submitted);
    if (history.length > 100) history.shift();
    historyIndex = history.length;
  }
  input.clearValue();
  input.focus();
  completionState = null;
  if (submitted) executeCommand(submitted).catch(error => log('ERROR', error.stack || error.message));
  screen.render();
});

screen.key(['C-c'], () => shutdown());
input.on('keypress', (ch, key) => {
  if (key && key.ctrl && key.name === 'c') return shutdown();
  if (!keyControlEnabled || !ready || !key) return;
  const current = String(input.getValue() || '');
  const keyName = String(key.name || '').toLowerCase();
  const typed = String(ch || '').toLowerCase();
  const controls = { w: 'forward', a: 'left', s: 'back', d: 'right', ' ': 'jump' };
  const control = controls[typed] || (keyName === 'space' ? 'jump' : null);
  if (control && current === ch) {
    input.clearValue();
    if (followTimer) { clearInterval(followTimer); followTimer = null; followUsername = null; }
    if (movementKeyTimer) clearTimeout(movementKeyTimer);
    try { bot.setControlState(control, true); movement = control; } catch (_) {}
    movementKeyTimer = setTimeout(() => {
      try { if (bot) bot.setControlState(control, false); } catch (_) {}
      movement = null;
      movementKeyTimer = null;
      renderStatus();
    }, 180);
    renderStatus();
  }
});
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
screen.key(['tab'], () => { completeInput().catch(error => log('ERROR', `Completion error: ${error.message}`)); });
screen.key(['f6'], () => {
  keyControlEnabled = !keyControlEnabled;
  log('INFO', `Keyboard movement ${keyControlEnabled ? 'enabled' : 'disabled'}.`);
});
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

function connect() {
  loadAuthStore();
  log('INFO', `Connecting directly to ${host}:${port}`);
  log('INFO', `Automatic authentication: ${autoAuth ? `enabled (${Math.min(10, Math.max(1, autoAuthAttempts))} registration password argument(s))` : 'disabled'}`);
  log('INFO', `Keyboard movement: ${keyControlEnabled ? 'enabled (F6 toggles)' : 'disabled'}`);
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
    if (autoAuth && !authAttempted && !receivedServerMessage) {
      if (authFallbackTimer) clearTimeout(authFallbackTimer);
      log('AUTH', 'No server-chat message detected yet; waiting 5 seconds before forced registration.');
      authFallbackTimer = setTimeout(() => {
        authFallbackTimer = null;
        forceAutoRegisterAfterSilence();
      }, 5000);
    }
    renderStatus();
  });

  bot.on('message', message => {
    // Use one chat event only to avoid duplicate output from message + messagestr.
    const messageText = message && typeof message.toString === 'function' ? message.toString() : String(message);
    if (messageText.trim()) receivedServerMessage = true;
    chat(messageText);
    handleAuthMessage(messageText);
  });

  // Player join/leave traffic belongs to the server/player feed, not bot logs.
  // Refresh the status panel without polluting the bot event log.
  bot.on('playerJoined', renderStatus);
  bot.on('playerLeft', renderStatus);

  bot.on('kicked', reason => {
    if (authFallbackTimer) clearTimeout(authFallbackTimer);
    authFallbackTimer = null;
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
    if (authFallbackTimer) clearTimeout(authFallbackTimer);
    authFallbackTimer = null;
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
