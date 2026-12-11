'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const PAGE = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>FILbot Control</title><style>
:root{color-scheme:dark;--bg:#0b0d12;--panel:#121722;--panel2:#171e2b;--line:#252e3d;--muted:#8792a6;--text:#edf2fa;--accent:#a3e635;--blue:#8ba8ff;--red:#ff6b78}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse at 70% -20%,#202c42 0,transparent 42%),var(--bg);color:var(--text);font:14px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif}
button,input{font:inherit}button{cursor:pointer;border:1px solid var(--line);border-radius:10px;padding:10px 14px;background:#1a2331;color:var(--text)}button:hover{border-color:#64748b}button.primary{background:var(--accent);border-color:var(--accent);color:#11180a;font-weight:700}button:disabled{opacity:.5;cursor:not-allowed}
.shell{display:grid;grid-template-columns:230px minmax(0,1fr);min-height:100vh}.side{border-right:1px solid var(--line);padding:26px 18px;background:#0e121a}.brand{display:flex;align-items:center;gap:11px;font-size:17px;font-weight:750;letter-spacing:.02em}.mark{width:34px;height:34px;border-radius:11px;background:var(--accent);color:#17210a;display:grid;place-items:center;font-weight:900}.sub{color:var(--muted);font-size:11px;letter-spacing:.12em;text-transform:uppercase;margin:34px 10px 10px}.nav{display:grid;gap:6px}.nav button{text-align:left;background:transparent;border-color:transparent;color:#aab5c7}.nav button.active{background:#1b2635;border-color:#2d3b50;color:white}.sidefoot{position:fixed;bottom:20px;color:#667286;font-size:11px}.main{padding:30px clamp(18px,4vw,54px);max-width:1500px;width:100%;margin:auto}.top{display:flex;align-items:center;justify-content:space-between;gap:20px;margin-bottom:28px}.eyebrow{color:var(--accent);font-size:11px;letter-spacing:.15em;text-transform:uppercase;font-weight:700}.title{font-size:28px;letter-spacing:-.04em;margin:4px 0}.muted{color:var(--muted)}.pill{display:inline-flex;align-items:center;gap:8px;padding:7px 11px;border:1px solid var(--line);border-radius:99px;background:#121925;color:#b9c4d5;font-size:12px}.dot{width:7px;height:7px;border-radius:50%;background:#68758a}.dot.live{background:var(--accent);box-shadow:0 0 12px #a3e63577}.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}.card{background:linear-gradient(145deg,#161e2b,#111722);border:1px solid var(--line);border-radius:16px;padding:18px;min-width:0}.label{color:var(--muted);font-size:12px}.value{font-size:24px;font-weight:700;letter-spacing:-.04em;margin:8px 0 2px;overflow-wrap:anywhere}.small{font-size:12px;color:var(--muted)}.section{margin-top:20px}.sectionhead{display:flex;align-items:center;justify-content:space-between;gap:14px;margin-bottom:12px}.sectionhead h2{font-size:16px;margin:0}.split{display:grid;grid-template-columns:1.2fr .8fr;gap:14px}.row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0;border-bottom:1px solid #222b38}.row:last-child{border:0}.row strong{font-size:13px}.actions{display:flex;gap:8px;flex-wrap:wrap}.file{display:grid;grid-template-columns:minmax(0,1fr) 90px 100px;gap:12px;align-items:center;padding:11px 0;border-bottom:1px solid #222b38}.file:last-child{border:0}.file button{padding:6px 10px;font-size:12px}.codebox{width:min(420px,calc(100vw - 36px));margin:12vh auto;background:var(--panel);border:1px solid var(--line);padding:28px;border-radius:18px;box-shadow:0 30px 100px #0008}.codebox input{width:100%;padding:14px;background:#0c111a;border:1px solid #303b4c;border-radius:10px;color:white;letter-spacing:.35em;font-size:20px;margin:16px 0}.hidden{display:none!important}.toast{position:fixed;right:22px;bottom:22px;background:#202b3b;border:1px solid #35445a;border-radius:12px;padding:12px 16px;max-width:360px;box-shadow:0 10px 40px #0008}.danger{color:var(--red)}.console-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}.console-box{height:42vh;min-height:220px;overflow:auto;background:#090e16;border:1px solid var(--line);border-radius:10px;padding:12px;white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace}.console-form{display:flex;gap:8px;margin-top:12px}.console-form input{flex:1;min-width:0;background:#0c111a;border:1px solid #303b4c;border-radius:10px;color:white;padding:11px}.console-form button{white-space:nowrap}@media(max-width:650px){.console-grid{grid-template-columns:1fr}.console-box{height:28vh}}@media(max-width:950px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}.split{grid-template-columns:1fr}}@media(max-width:650px){.shell{grid-template-columns:1fr}.side{border-right:0;border-bottom:1px solid var(--line);padding:14px 18px}.sub,.sidefoot{display:none}.nav{display:flex;overflow:auto;margin-top:12px}.nav button{white-space:nowrap}.main{padding:22px 14px}.top{align-items:flex-start}.title{font-size:23px}.grid{gap:9px}.card{padding:14px}.value{font-size:20px}.file{grid-template-columns:minmax(0,1fr) 70px 82px;gap:6px}}
</style></head><body>
<div id="login" class="codebox"><div class="brand"><div class="mark">F</div> FILbot <span class="muted">/ secure access</span></div><p class="muted">Enter your panel password. When no password is configured, use the six-digit Owner access code.</p><form id="loginForm"><input id="credential" type="password" autocomplete="current-password" maxlength="256" placeholder="Panel password" required><button class="primary" style="width:100%">Unlock dashboard</button></form><p id="loginError" class="small danger"></p><p class="small">Five failed attempts trigger a 15-minute lockout.</p></div>
<div id="app" class="shell hidden"><aside class="side"><div class="brand"><div class="mark">F</div><div>FILbot<span class="small" style="display:block;font-weight:400">CONTROL CENTER</span></div></div><div class="sub">Workspace</div><div class="nav"><button class="active" data-view="overview">◫ &nbsp; Overview</button><button data-view="console">⌘ &nbsp; Console</button><button data-view="files">▤ &nbsp; Data & files</button><button data-view="backups">⤓ &nbsp; Backups</button></div><div class="sidefoot">AUTHENTICATED REMOTE CONTROL</div></aside>
<main class="main"><header class="top"><div><div class="eyebrow">Operations / Live session</div><h1 class="title">Control center</h1><div class="muted">Bot telemetry, ambient behavior and local data management.</div></div><div class="actions"><span class="pill"><i class="dot" id="statusDot"></i><span id="connection">Checking…</span></span><button id="logout">Lock panel</button></div></header>
<section id="overview" class="view"><div class="grid"><div class="card"><div class="label">Connection</div><div class="value" id="sConnection">—</div><div class="small" id="sServer">Server not available</div></div><div class="card"><div class="label">Players online</div><div class="value" id="sPlayers">—</div><div class="small">Visible to Mineflayer</div></div><div class="card"><div class="label">Health / Food</div><div class="value" id="sVitals">—</div><div class="small" id="sDimension">Dimension —</div></div><div class="card"><div class="label">Position</div><div class="value" id="sPosition" style="font-size:17px">—</div><div class="small">Server-authoritative coordinates</div></div></div>
<div class="split section"><div class="card"><div class="sectionhead"><h2>Ambient movement</h2><span class="pill"><i class="dot" id="motionDot"></i><span id="motionState">Disabled</span></span></div><p class="muted">Vanilla client controls: walk 5 blocks forward, retrace 5 blocks, then rotate the head 360° with subtle pitch motion.</p><div class="row"><span>Cycle interval</span><strong>20 seconds</strong></div><div class="row"><span>Movement distance</span><strong>5 + 5 blocks</strong></div><div class="row"><span>Look animation</span><strong>360° · physics-limited</strong></div><div class="actions" style="margin-top:16px"><button class="primary" id="motionToggle">Enable ambient motion</button><button id="motionStop">Stop now</button></div></div>
<div class="card"><div class="sectionhead"><h2>Runtime</h2><span class="small">Live snapshot</span></div><div class="row"><span>Bot username</span><strong id="sUsername">—</strong></div><div class="row"><span>Uptime</span><strong id="sUptime">—</strong></div><div class="row"><span>Last movement cycle</span><strong id="sLastCycle">Never</strong></div><div class="row"><span>Web panel</span><strong id="sPanel">Authenticated</strong></div></div></div>
<div class="card section"><div class="sectionhead"><h2>Quick actions</h2><span class="small">Actions are local to this process</span></div><div class="actions"><button id="refresh">Refresh status</button><button id="downloadBackup" class="primary">Create & download backup</button><button data-jump="files">Browse data files →</button></div></div></section>
<section id="console" class="view hidden"><div class="sectionhead"><div><div class="eyebrow">Live operations</div><h2>Remote console</h2><div class="muted small">Same operator command router as the Blessed terminal. Remote shutdown and Owner-code rotation are disabled here.</div></div><button id="refreshConsole">Refresh console</button></div><div class="console-grid"><div class="card"><div class="sectionhead"><h2>Server chat</h2><span class="small">Latest messages</span></div><pre id="consoleChat" class="console-box">Waiting for chat…</pre></div><div class="card"><div class="sectionhead"><h2>Bot events & logs</h2><span class="small">Latest events</span></div><pre id="consoleLogs" class="console-box">Waiting for events…</pre></div></div><form id="consoleForm" class="console-form"><input id="consoleCommand" type="text" autocomplete="off" maxlength="1024" placeholder="help · chat <message> · cmd <server command> · .follow PLAYER" required><button class="primary" type="submit">Run command</button></form><p class="small muted">Commands run inside the live FILbot process. Be careful with server commands and movement commands.</p></section>
<section id="files" class="view hidden"><div class="sectionhead"><div><div class="eyebrow">Storage</div><h2>Data & files</h2><div class="muted small">Only approved runtime data folders are exposed. Secrets and .env are excluded.</div></div><button id="reloadFiles">Refresh files</button></div><div class="card"><div id="fileList" class="muted">Loading…</div></div></section>
<section id="backups" class="view hidden"><div class="eyebrow">Recovery</div><h2>Backups</h2><p class="muted">Create a compressed archive of structured logs, AI usage data, offline chat logs and agent memory. API keys, .env and plaintext Minecraft credentials are never included.</p><div class="card"><div class="sectionhead"><h2>Runtime data archive</h2><span class="pill">.tar.gz</span></div><div class="row"><span>Included</span><strong>logs/structured · data/offline-logs · data/ai-usage · agent memory · encrypted profiles · social memory</strong></div><div class="row"><span>Excluded</span><strong>Secrets · .env · auth-data.json</strong></div><button id="backup2" class="primary" style="margin-top:14px">Create backup archive</button></div></section>
</main></div><div id="toast" class="toast hidden"></div>
<script>
const $=id=>document.getElementById(id);let poll=null;
function toast(message){$('toast').textContent=message;$('toast').classList.remove('hidden');setTimeout(()=>$('toast').classList.add('hidden'),3500)}
async function api(url,options={}){const r=await fetch(url,{credentials:'same-origin',...options});if(r.status===401){showLogin();throw new Error('Session expired')}if(!r.ok){const d=await r.json().catch(()=>({}));throw new Error(d.error||'Request failed')}return r}
function showLogin(){$('app').classList.add('hidden');$('login').classList.remove('hidden');if(poll)clearInterval(poll)}
function showApp(){$('login').classList.add('hidden');$('app').classList.remove('hidden');refresh();if(poll)clearInterval(poll);poll=setInterval(()=>{refresh();if(!$('console').classList.contains('hidden'))loadConsole()},2500)}
$('loginForm').onsubmit=async e=>{e.preventDefault();$('loginError').textContent='';try{await api('/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({credential:$('credential').value})});$('credential').value='';showApp()}catch(err){$('loginError').textContent=err.message;$('credential').select()}};
$('logout').onclick=async()=>{try{await api('/api/logout',{method:'POST'})}catch(_){}showLogin()};
document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>view(b.dataset.view));document.querySelectorAll('[data-jump]').forEach(b=>b.onclick=()=>view(b.dataset.jump));
function view(name){document.querySelectorAll('.view').forEach(x=>x.classList.toggle('hidden',x.id!==name));document.querySelectorAll('[data-view]').forEach(x=>x.classList.toggle('active',x.dataset.view===name));if(name==='files')loadFiles();if(name==='console')loadConsole()}
async function refresh(){try{const d=await (await api('/api/status')).json();$('connection').textContent=d.connected?'Connected':'Disconnected';$('statusDot').classList.toggle('live',d.connected);$('sConnection').textContent=d.connected?'Online':'Offline';$('sServer').textContent=d.server||'No server';$('sPlayers').textContent=d.players??'—';$('sVitals').textContent=d.health==null?'—':d.health+' / '+(d.food??'—');$('sDimension').textContent='Dimension '+(d.dimension||'—');$('sPosition').textContent=d.position||'—';$('sUsername').textContent=d.username||'—';$('sUptime').textContent=d.uptime||'—';const m=d.ambient||{};$('motionState').textContent=m.enabled?(m.state||'Enabled'):'Disabled';$('motionDot').classList.toggle('live',m.enabled);$('motionToggle').textContent=m.enabled?'Disable ambient motion':'Enable ambient motion';$('sLastCycle').textContent=m.lastCycleAt?new Date(m.lastCycleAt).toLocaleTimeString():'Never'}catch(e){if(!String(e.message).includes('Session expired'))toast(e.message)}}
async function loadConsole(){try{const d=await (await api('/api/console')).json();for(const [id,lines] of [['consoleChat',d.chat],['consoleLogs',d.logs]]){const box=$(id);const pinned=box.scrollHeight-box.scrollTop-box.clientHeight<48;box.textContent=Array.isArray(lines)&&lines.length?lines.join('\n'):'No output yet.';if(pinned)box.scrollTop=box.scrollHeight}}catch(e){if(!String(e.message).includes('Session expired'))toast(e.message)}}
$('consoleForm').onsubmit=async e=>{e.preventDefault();const command=$('consoleCommand').value.trim();if(!command)return;const button=$('consoleForm').querySelector('button');button.disabled=true;try{await api('/api/command',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({command})});$('consoleCommand').value='';await loadConsole()}catch(err){toast(err.message)}finally{button.disabled=false}};
async function loadFiles(){try{const d=await (await api('/api/files')).json();$('fileList').innerHTML='';if(!d.files.length){$('fileList').textContent='No files available yet.';return}for(const f of d.files){const row=document.createElement('div');row.className='file';const name=document.createElement('strong');name.textContent=f.path;const size=document.createElement('span');size.className='small';size.textContent=formatBytes(f.size);const btn=document.createElement('button');btn.textContent='Download';btn.onclick=()=>download('/api/download?file='+encodeURIComponent(f.path),f.path.split('/').pop());row.append(name,size,btn);$('fileList').append(row)}}catch(e){toast(e.message)}}
function formatBytes(n){if(n<1024)return n+' B';if(n<1048576)return(n/1024).toFixed(1)+' KB';return(n/1048576).toFixed(1)+' MB'}
async function download(url,name){const r=await api(url);const blob=await r.blob();const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name||'filbot-backup.tar.gz';a.click();URL.revokeObjectURL(a.href)}
async function backup(){try{toast('Building backup archive…');await download('/api/backup','filbot-backup.tar.gz');toast('Backup downloaded')}catch(e){toast(e.message)}}
$('motionToggle').onclick=async()=>{try{const d=await (await api('/api/ambient',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({enabled:$('motionToggle').textContent.startsWith('Enable')})})).json();toast(d.enabled?'Ambient motion enabled':'Ambient motion disabled');refresh()}catch(e){toast(e.message)}};
$('motionStop').onclick=async()=>{try{await api('/api/ambient/stop',{method:'POST'});toast('Movement stopped');refresh()}catch(e){toast(e.message)}};
$('refresh').onclick=refresh;$('refreshConsole').onclick=loadConsole;$('reloadFiles').onclick=loadFiles;$('downloadBackup').onclick=backup;$('backup2').onclick=backup;
fetch('/api/session',{credentials:'same-origin'}).then(r=>r.ok?showApp():showLogin()).catch(showLogin);
</script></body></html>`;

function createWebDashboard(options = {}) {
  const root = path.resolve(options.root || process.cwd());
  const ownerAuth = options.ownerAuth;
  const getStatus = typeof options.getStatus === 'function' ? options.getStatus : () => ({});
  const getAmbientMotion = typeof options.getAmbientMotion === 'function' ? options.getAmbientMotion : () => null;
  const getConsole = typeof options.getConsole === 'function' ? options.getConsole : () => ({ chat: [], logs: [] });
  const onCommand = typeof options.onCommand === 'function' ? options.onCommand : null;
  const onAmbientToggle = typeof options.onAmbientToggle === 'function' ? options.onAmbientToggle : () => false;
  const onAmbientStop = typeof options.onAmbientStop === 'function' ? options.onAmbientStop : () => {};
  const host = String(options.host || '127.0.0.1');
  const port = Number(options.port === undefined ? 8765 : options.port);
  const password = options.password === undefined ? String(process.env.FILBOT_WEB_DASHBOARD_PASSWORD || '') : String(options.password || '');
  const isLoopbackHost = host === 'localhost' || host === '::1' || host === '::ffff:127.0.0.1' || host.startsWith('127.');
  if (password && (Buffer.byteLength(password, 'utf8') < 16 || Buffer.byteLength(password, 'utf8') > 1024)) throw new TypeError('FILBOT_WEB_DASHBOARD_PASSWORD must contain 16–1024 bytes');
  if (!isLoopbackHost && !password) throw new TypeError('Set FILBOT_WEB_DASHBOARD_PASSWORD (at least 16 bytes) before exposing the dashboard beyond loopback');
  if (!ownerAuth || typeof ownerAuth.snapshot !== 'function') throw new TypeError('Web dashboard requires Owner authentication state');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new TypeError('Invalid web dashboard port');

  const sessions = new Map();
  const failures = new Map();
  const allowedRoots = ['logs/structured', 'data/offline-logs', 'data/ai-usage', 'data/agent-memory', 'data/player-profiles', 'data/social-memory', 'social-memory'];
  const sessionTtlMs = 8 * 60 * 60 * 1000;
  const maxAttempts = 5;
  const lockoutMs = 15 * 60 * 1000;
  let server = null;
  let commandInFlight = false;

  function send(res, status, body, headers = {}) {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'",
      ...headers });
    res.end(payload);
  }

  function cookieToken(req) {
    const cookie = String(req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('filbot_session='));
    return cookie ? cookie.slice('filbot_session='.length) : '';
  }
  function authenticated(req) {
    const token = cookieToken(req);
    const expiry = sessions.get(token);
    if (!token || !expiry || expiry < Date.now()) { sessions.delete(token); return false; }
    sessions.set(token, Date.now() + sessionTtlMs);
    return true;
  }
  function clearSession(req, res) {
    sessions.delete(cookieToken(req));
    res.setHeader('set-cookie', 'filbot_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
  }
  function safeEqualCredential(value) {
    if (typeof value !== 'string' || value.length === 0 || Buffer.byteLength(value, 'utf8') > 1024) return false;
    const expected = password || String(ownerAuth.snapshot().code || '');
    if (!password && !/^\d{6}$/.test(expected)) return false;
    const candidateDigest = crypto.createHash('sha256').update(value, 'utf8').digest();
    const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
    return crypto.timingSafeEqual(candidateDigest, expectedDigest);
  }
  async function bodyJson(req) {
    let raw = '';
    for await (const chunk of req) {
      raw += chunk.toString('utf8');
      if (raw.length > 4096) throw new Error('Request body too large');
    }
    try { return JSON.parse(raw || '{}'); } catch (_) { throw new Error('Invalid JSON body'); }
  }
  function clientKey(req) {
    // Loopback binding is the default. Do not trust forwarded IP headers.
    return String(req.socket.remoteAddress || 'unknown').slice(0, 80);
  }
  async function walkFiles(relativeRoot, output, maxFiles = 1000) {
    const absolute = path.join(root, relativeRoot);
    let entries;
    try { entries = await fs.readdir(absolute, { withFileTypes: true }); } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      if (output.length >= maxFiles) return;
      if (entry.isSymbolicLink()) continue;
      const relative = path.posix.join(relativeRoot, entry.name);
      const full = path.join(root, relative);
      if (entry.isDirectory()) await walkFiles(relative, output, maxFiles);
      else if (entry.isFile()) {
        const stat = await fs.stat(full);
        output.push({ path: relative, size: stat.size, modifiedAt: stat.mtime.toISOString() });
      }
    }
  }
  async function resolveAllowedFile(relative) {
    if (typeof relative !== 'string' || relative.length > 512 || relative.includes('\\') || relative.includes('\0')) return null;
    const normalized = path.posix.normalize(relative).replace(/^\.\//, '');
    if (normalized !== relative || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) return null;
    const allowed = allowedRoots.some(base => normalized.startsWith(base + '/'));
    if (!allowed) return null;
    const absolute = path.resolve(root, normalized);
    if (!absolute.startsWith(root + path.sep)) return null;
    let cursor = root;
    const segments = normalized.split('/');
    for (let index = 0; index < segments.length; index += 1) {
      cursor = path.join(cursor, segments[index]);
      const segmentStat = await fs.lstat(cursor).catch(() => null);
      if (!segmentStat || segmentStat.isSymbolicLink()) return null;
      if (index < segments.length - 1 && !segmentStat.isDirectory()) return null;
      if (index === segments.length - 1 && !segmentStat.isFile()) return null;
    }
    const stat = await fs.stat(absolute);
    const allowedRoot = allowedRoots.find(base => normalized.startsWith(base + '/'));
    const realRoot = await fs.realpath(path.join(root, allowedRoot));
    const realFile = await fs.realpath(absolute);
    if (!realFile.startsWith(realRoot + path.sep)) return null;
    return { absolute: realFile, stat };
  }
  async function createBackup(res) {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-backup-'));
    const archive = path.join(tempDir, 'filbot-backup.tar.gz');
    const included = [];
    for (const relative of allowedRoots) {
      const stat = await fs.lstat(path.join(root, relative)).catch(() => null);
      if (stat && stat.isDirectory() && !stat.isSymbolicLink()) included.push(relative);
    }
    if (!included.length) { await fs.rm(tempDir, { recursive: true, force: true }); send(res, 404, { error: 'No backup data is available yet' }); return; }
    const child = spawn('tar', ['-czf', archive, '--', ...included], { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-2000); });
    child.on('error', async () => { await fs.rm(tempDir, { recursive: true, force: true }); if (!res.headersSent) send(res, 500, { error: 'Could not start tar backup utility' }); });
    child.on('close', async code => {
      if (code !== 0) { await fs.rm(tempDir, { recursive: true, force: true }); if (!res.headersSent) send(res, 500, { error: 'Backup failed: ' + stderr.slice(0, 300) }); return; }
      try {
        const stat = await fs.stat(archive);
        res.writeHead(200, { 'content-type': 'application/gzip', 'content-length': stat.size,
          'content-disposition': 'attachment; filename="filbot-backup.tar.gz"', 'cache-control': 'no-store',
          'x-content-type-options': 'nosniff' });
        const stream = require('node:fs').createReadStream(archive);
        stream.on('error', () => res.destroy());
        stream.on('close', () => fs.rm(tempDir, { recursive: true, force: true }).catch(() => {}));
        stream.pipe(res);
      } catch (_) { await fs.rm(tempDir, { recursive: true, force: true }); if (!res.headersSent) send(res, 500, { error: 'Could not read backup archive' }); }
    });
  }

  async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/') return send(res, 200, PAGE);
    if (req.method === 'POST' && url.pathname === '/api/login') {
      const key = clientKey(req);
      const record = failures.get(key) || { attempts: 0, blockedUntil: 0 };
      if (record.blockedUntil > Date.now()) return send(res, 429, { error: 'Too many failed attempts. Try again later.' });
      let body;
      try { body = await bodyJson(req); } catch (error) { return send(res, 400, { error: error.message }); }
      const credential = typeof body.credential === 'string' ? body.credential : String(body.code || '');
      if (!safeEqualCredential(credential)) {
        record.attempts += 1;
        if (record.attempts >= maxAttempts) { record.attempts = 0; record.blockedUntil = Date.now() + lockoutMs; }
        failures.set(key, record);
        return send(res, 401, { error: record.blockedUntil ? 'Five attempts failed. Locked for 15 minutes.' : 'Invalid panel password or Owner access code.' });
      }
      failures.delete(key);
      const token = crypto.randomBytes(32).toString('base64url');
      sessions.set(token, Date.now() + sessionTtlMs);
      return send(res, 200, { ok: true }, { 'set-cookie': 'filbot_session=' + token + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + Math.floor(sessionTtlMs / 1000) });
    }
    if (req.method === 'GET' && url.pathname === '/api/session') return authenticated(req) ? send(res, 200, { ok: true }) : send(res, 401, { error: 'Authentication required' });
    if (req.method === 'POST' && url.pathname === '/api/logout') {
      clearSession(req, res); return send(res, 200, { ok: true });
    }
    if (!authenticated(req)) return send(res, 401, { error: 'Authentication required' });
    if (req.method === 'GET' && url.pathname === '/api/status') {
      let snapshot = {};
      try { snapshot = getStatus() || {}; } catch (_) {}
      let ambient = null;
      try { ambient = getAmbientMotion() || null; } catch (_) {}
      return send(res, 200, { ...snapshot, ambient });
    }
    if (req.method === 'GET' && url.pathname === '/api/console') {
      let snapshot = {};
      try { snapshot = getConsole() || {}; } catch (_) {}
      const safeLines = value => Array.isArray(value) ? value.slice(-160).map(line => String(line).replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '').slice(0, 2000)) : [];
      return send(res, 200, { chat: safeLines(snapshot.chat), logs: safeLines(snapshot.logs) });
    }
    if (req.method === 'POST' && url.pathname === '/api/command') {
      if (!onCommand) return send(res, 503, { error: 'Remote command execution is unavailable' });
      if (commandInFlight) return send(res, 429, { error: 'Another remote command is still running' });
      let body;
      try { body = await bodyJson(req); } catch (error) { return send(res, 400, { error: error.message }); }
      const command = typeof body.command === 'string' ? body.command.trim() : '';
      if (!command || command.length > 1024 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(command)) return send(res, 400, { error: 'Command must be 1–1024 characters without control characters' });
      const commandName = command.split(/\s+/u, 1)[0].toLowerCase();
      if (['.exit', 'exit', 'quit', 'show-code', 'regenerate-code', 'regnrate-code'].includes(commandName)) return send(res, 403, { error: 'This command is not available from the remote console' });
      commandInFlight = true;
      try { await onCommand(command); return send(res, 202, { ok: true }); }
      catch (error) { return send(res, 400, { error: 'Command failed: ' + String(error && error.message || 'unknown error').slice(0, 240) }); }
      finally { commandInFlight = false; }
    }
    if (req.method === 'POST' && url.pathname === '/api/ambient') {
      let body;
      try { body = await bodyJson(req); } catch (error) { return send(res, 400, { error: error.message }); }
      if (typeof body.enabled !== 'boolean') return send(res, 400, { error: 'enabled must be boolean' });
      let result = false;
      try { result = onAmbientToggle(body.enabled) === true; } catch (_) {}
      return send(res, 200, { enabled: result });
    }
    if (req.method === 'POST' && url.pathname === '/api/ambient/stop') {
      try { onAmbientStop(); } catch (_) {}
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET' && url.pathname === '/api/files') {
      const files = [];
      for (const relative of allowedRoots) await walkFiles(relative, files);
      files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
      return send(res, 200, { files: files.slice(0, 1000) });
    }
    if (req.method === 'GET' && url.pathname === '/api/download') {
      const file = await resolveAllowedFile(url.searchParams.get('file'));
      if (!file) return send(res, 404, { error: 'File not found or not permitted' });
      res.writeHead(200, { 'content-type': 'application/octet-stream',
        'content-length': file.stat.size, 'content-disposition': 'attachment; filename="' + path.basename(file.absolute).replace(/["\\\r\n]/g, '_') + '"',
        'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      return require('node:fs').createReadStream(file.absolute).pipe(res);
    }
    if (req.method === 'GET' && url.pathname === '/api/backup') return createBackup(res);
    return send(res, 404, { error: 'Not found' });
  }

  async function start() {
    if (server) return server.address();
    server = http.createServer((req, res) => {
      handler(req, res).catch(() => { if (!res.headersSent) send(res, 500, { error: 'Internal dashboard error' }); else res.destroy(); });
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => { server.removeListener('error', reject); resolve(); });
    });
    return server.address();
  }
  async function close() {
    if (!server) return false;
    const current = server; server = null; sessions.clear(); failures.clear();
    await new Promise(resolve => current.close(() => resolve()));
    return true;
  }
  return Object.freeze({ start, close, address: () => server ? server.address() : null });
}

module.exports = { createWebDashboard };
