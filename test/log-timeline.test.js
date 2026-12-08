'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { parseInstant, discover, timeline } = require('../src/diagnostics/log-timeline');
const { createStructuredLogger } = require('../src/diagnostics/structured-logger');
const ROOT = path.resolve(__dirname, '..');
const SESSION = 'a'.repeat(32), TRACE = 'b'.repeat(32), OP = 'c'.repeat(32);
const row = (timestamp, subsystem, event, extra = {}) => ({ timestamp, subsystem, event, level: 'INFO', applicationId: 'd'.repeat(32), sessionId: SESSION, traceId: TRACE, operationId: OP, sequence: 1, context: { messageLength: 2 }, ...extra });
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'filbot-timeline-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  async function file(name, data) { const dest = path.join(root, name); await fs.mkdir(path.dirname(dest), { recursive: true }); await fs.writeFile(dest, data); return dest; }
  return { root, file };
}
function cli(root, ...args) { return spawnSync(process.execPath, [path.join(ROOT, 'tools/logs-range.js'), '--root', root, ...args], { encoding: 'utf8', cwd: ROOT, timeout: 15000 }); }

test('timeline merges structured, archive, and opt-in legacy records in UTC across midnight', async t => {
  const f = await fixture(t);
  await f.file('minecraft/chat/2026-12-08.jsonl', JSON.stringify(row('2026-12-07T23:59:59.000Z', 'minecraft.chat', 'MESSAGE_RECEIVED')) + '\nmalformed\n' + JSON.stringify(row('2026-12-08T00:00:02.000Z', 'minecraft.chat', 'REPLY_SENT')) + '\n');
  await f.file('ai/requests/2026-12-08.part-001.jsonl.gz', zlib.gzipSync(JSON.stringify(row('2026-12-08T01:00:00.000+01:00', 'ai.requests', 'REQUEST_STARTED')) + '\n'));
  await f.file('structured/ai/requests-old.jsonl', JSON.stringify(row('2026-12-08T00:00:01Z', 'ai', 'REQUEST_COMPLETED', { level: 'WARN' })) + '\n');
  await f.file('session-legacy.jsonl', JSON.stringify({ timestamp: '2026-12-08T00:00:01.500Z', kind: 'session', name: 'start', sequence: 1 }) + '\n');
  await f.file('movement-legacy.jsonl', JSON.stringify({ timestamp: '2026-12-08T00:00:01.750Z', type: 'physics_tick', detail: { x: 5 } }) + '\n');
  const out = cli(f.root, '--from', '2026-12-08T00:59:59+01:00', '--to', '2026-12-08T00:00:02Z', '--format', 'jsonl', '--include-legacy');
  assert.equal(out.status, 0, out.stderr);
  const values = out.stdout.trim().split('\n').map(JSON.parse);
  assert.deepEqual(values.map(r => r.event), ['MESSAGE_RECEIVED', 'REQUEST_STARTED', 'REQUEST_COMPLETED', 'LEGACY_SESSION', 'LEGACY_PHYSICS_TICK']);
  assert.deepEqual(values.map(r => r.subsystem), ['minecraft.chat', 'ai.requests', 'ai.requests', 'application.sessions', 'gameplay.movement']);
  assert.match(out.stderr, /5 files \(1 archives\), matched 5, malformed 1/);
  assert.equal((await fs.readFile(path.join(f.root, 'session-legacy.jsonl'), 'utf8')).includes('session'), true);
});

test('session, trace, operation, subsystem, severity, event and limit filters are applied', async t => {
  const f = await fixture(t);
  const data = [row('2026-12-08T00:00:00Z', 'chat', 'MESSAGE_RECEIVED'), row('2026-12-08T00:00:01Z', 'ai', 'REQUEST_STARTED', { level: 'ERROR' }), row('2026-12-08T00:00:02Z', 'ai', 'REQUEST_COMPLETED', { sessionId: 'e'.repeat(32), traceId: 'f'.repeat(32) })];
  await f.file('structured/ai/current.jsonl', data.map(JSON.stringify).join('\n') + '\n');
  let r = cli(f.root, '--session', SESSION, '--trace', TRACE, '--operation', OP, '--subsystem', 'ai.requests,minecraft.chat', '--min-level', 'WARN', '--format', 'jsonl');
  assert.equal(r.status, 0, r.stderr); assert.equal(JSON.parse(r.stdout).event, 'REQUEST_STARTED');
  r = cli(f.root, '--level', 'INFO', '--event', 'REQUEST_COMPLETED', '--format', 'jsonl'); assert.equal(r.status, 0); assert.equal(JSON.parse(r.stdout).sessionId, 'e'.repeat(32));
  r = cli(f.root, '--limit', '1', '--format', 'jsonl'); assert.equal(r.status, 0); assert.equal(r.stdout.trim().split('\n').length, 1);
  r = cli(f.root, '--trace', 'invalid'); assert.notEqual(r.status, 0);
});

test('timestamp validation, local DST folds and gaps are explicit', () => {
  assert.equal(parseInstant('2026-12-08T01:00:00+01:00'), Date.parse('2026-12-08T00:00:00Z'));
  assert.equal(parseInstant('2026-12-08T01:00:00', 'Europe/Stockholm'), Date.parse('2026-12-08T00:00:00Z'));
  assert.throws(() => parseInstant('2026-02-30T12:00Z'), /calendar/);
  assert.throws(() => parseInstant('2026-10-25T02:30', 'Europe/Stockholm'), /Ambiguous/);
  assert.throws(() => parseInstant('2026-03-29T02:30', 'Europe/Stockholm'), /Nonexistent/);
  assert.throws(() => parseInstant('2026-01-01T00:00'), /timezone/);
});

test('output is exclusive, sources are not overwritten, and partial and oversized lines are bounded', async t => {
  const f = await fixture(t);
  await f.file('minecraft/chat/today.jsonl', JSON.stringify(row('2026-12-08T00:00:00Z', 'chat', 'MESSAGE_RECEIVED')) + '\n' + 'x'.repeat(300000) + '\n{"partial"');
  const output = path.join(os.tmpdir(), 'filbot-out-' + process.pid + '-' + Date.now() + '.jsonl'); t.after(() => fs.rm(output, { force: true }));
  let r = cli(f.root, '--format', 'jsonl', '--output', output); assert.equal(r.status, 0, r.stderr); assert.match(r.stderr, /malformed 1, incomplete lines 1/);
  assert.equal(JSON.parse(await fs.readFile(output, 'utf8')).event, 'MESSAGE_RECEIVED');
  r = cli(f.root, '--output', output); assert.notEqual(r.status, 0);
  r = cli(f.root, '--output', path.join(f.root, 'minecraft/chat/today.jsonl')); assert.notEqual(r.status, 0);
});

test('corrupt gzip, out of order timestamps, and hostile paths fail closed', async t => {
  const f = await fixture(t); await f.file('ai/requests/bad.jsonl.gz', 'not gzip');
  let r = cli(f.root); assert.notEqual(r.status, 0); assert.match(r.stderr, /logs:range:/);
  await fs.rm(path.join(f.root, 'ai/requests/bad.jsonl.gz'));
  await f.file('ai/requests/current.jsonl', [row('2026-12-08T00:00:02Z', 'ai', 'REQUEST_STARTED'), row('2026-12-08T00:00:01Z', 'ai', 'REQUEST_COMPLETED')].map(JSON.stringify).join('\n') + '\n');
  r = cli(f.root); assert.notEqual(r.status, 0); assert.match(r.stderr, /not ordered/);
  await fs.symlink(path.join(f.root, 'ai'), path.join(f.root, 'security'));
  assert.equal((await discover(f.root)).length, 1);
});

test('independent structured streams rotate by event count and do not lose records', async t => {
  const f = await fixture(t), logger = createStructuredLogger({ directory: f.root, maxFileEvents: 2 });
  for (let i = 0; i < 5; i++) { logger.chat.info('MESSAGE_RECEIVED', { count: i }); await logger.flush(); }
  logger.ai.info('REQUEST_STARTED', {}); await logger.close();
  assert.equal(logger.status().subsystems.chat.rotations, 2); assert.equal(logger.status().subsystems.ai.rotations, 0);
  const files = await discover(f.root); const stats = { matched: 0, malformed: 0, partial: 0, archives: 0 };
  const rows = []; for await (const r of timeline(files, {}, stats)) rows.push(r);
  assert.equal(rows.filter(r => r.subsystem === 'minecraft.chat').length, 5); assert.equal(stats.archives, 2);
  assert.throws(() => createStructuredLogger({ directory: f.root, maxFileEvents: 0 }), /configuration/);
});

test('queued AI requests retain their own traces across a shared scheduler and provider', async t => {
  const f = await fixture(t); const logger = createStructuredLogger({ directory: f.root });
  const { createRequestManager } = require('../src/ai/request-manager');
  const { createTokenManager } = require('../src/ai/token-manager');
  let release;
  const manager = createRequestManager({ tokenManager: createTokenManager(), diagnostics: logger.ai, maxActive: 1, maxPerModel: 1,
    modelLimits: { model: { context: 4096, maxInput: 4000, maxOutput: 100 } },
    invoke: async () => { logger.ai.info('REQUEST_STARTED', {}); if (!release) await new Promise(resolve => { release = resolve; }); logger.ai.info('REQUEST_COMPLETED', {}); return { text: 'ok', usage: { promptTokens: 8, completionTokens: 2 } }; } });
  const req = { model: 'model', maxOutputTokens: 30, messages: [{ role: 'system', content: 'safe' }, { role: 'user', content: 'private' }] };
  const first = logger.withTrace(() => manager.submit('ollama', req).promise, { sessionId: '1'.repeat(32), traceId: 'a'.repeat(32), operationId: '3'.repeat(32) });
  while (!release) await new Promise(resolve => setImmediate(resolve));
  const second = logger.withTrace(() => manager.submit('ollama', req).promise, { sessionId: '2'.repeat(32), traceId: 'b'.repeat(32), operationId: '4'.repeat(32) });
  release(); await Promise.all([first, second]); await manager.close(); await logger.close();
  const data = (await fs.readFile(logger.status().subsystems.ai.file, 'utf8')).trim().split('\n').map(JSON.parse);
  for (const event of ['AI_REQUEST_QUEUED', 'AI_REQUEST_DISPATCHED', 'REQUEST_STARTED', 'REQUEST_COMPLETED', 'AI_REQUEST_PROVIDER_SETTLED']) {
    const events = data.filter(r => r.event === event); assert.equal(events.length, 2, event);
    assert.deepEqual(events.map(r => r.traceId), ['a'.repeat(32), 'b'.repeat(32)], event);
    assert.deepEqual(events.map(r => r.sessionId), ['1'.repeat(32), '2'.repeat(32)], event);
  }
  assert.doesNotMatch(JSON.stringify(data), /private/);
});

test('chat routing and the real request manager share one trace through asynchronous provider delivery', async t => {
  const f = await fixture(t); const logger = createStructuredLogger({ directory: f.root });
  const { createRequestManager } = require('../src/ai/request-manager');
  const { createTokenManager } = require('../src/ai/token-manager');
  const { createPlayerConversation } = require('../src/ai/player-conversation');
  const { createProfileRegistry } = require('../src/ai/profile-registry');
  const { createPrivacyGuard } = require('../src/social/privacy-guard');
  const { routeAiChat } = require('../src/social/ai-chat-router');
  const manager = createRequestManager({ tokenManager: createTokenManager(), diagnostics: logger.ai,
    modelLimits: { model: { context: 16000, maxInput: 12000, maxOutput: 100 } },
    invoke: async () => { logger.ai.info('REQUEST_STARTED', {}); await new Promise(resolve => setImmediate(resolve)); logger.ai.info('REQUEST_COMPLETED', {}); return { text: '{"version":1,"reply":"hello"}', usage: { promptTokens: 20, completionTokens: 2 } }; } });
  const conversation = createPlayerConversation({ registry: { generate() {}, has: () => true }, requestManager: manager,
    getProvider: () => 'ollama', getModel: () => 'model', getProfile: () => createProfileRegistry().get('default') });
  const event = { sender: 'WahramV', senderUuid: '12345678-1234-4234-8234-123456789abc', source: 'system_chat_roster_resolved', body: 'hello', message: '@Bot hello', translation: 'chat.type.text', identityContext: null };
  let sent = '';
  const result = await logger.withTrace(() => routeAiChat({ event, binding: { isCurrentMessage: () => true }, conversation, privacyGuard: createPrivacyGuard(), botName: 'Bot',
    identityPolicy: 'session', isReady: () => true, isEnabled: () => true, getContext: () => ({}), send: text => { sent = text; return true; },
    diagnostic: (subsystem, level, name, context) => logger.child(subsystem)[level](name, context) }), { sessionId: SESSION, traceId: TRACE, operationId: OP });
  assert.equal(result.status, 'sent'); assert.equal(sent, 'hello'); await manager.close(); await logger.close();
  const files = await discover(f.root), stats = { matched: 0, malformed: 0, partial: 0, archives: 0 }; const rows = [];
  for await (const r of timeline(files, {}, stats)) rows.push(r);
  for (const e of ['MESSAGE_RECEIVED', 'IDENTITY_RESOLVED', 'MESSAGE_ROUTED', 'CONVERSATION_STARTED', 'AI_REQUEST_QUEUED', 'AI_REQUEST_DISPATCHED', 'REQUEST_STARTED', 'REQUEST_COMPLETED', 'AI_REQUEST_PROVIDER_SETTLED', 'AI_RESPONSE_RECEIVED', 'REPLY_SENT']) assert.ok(rows.some(r => r.event === e), e);
  for (const r of rows.filter(r => r.event !== 'AI_REQUEST_MANAGER_CLOSING' && r.event !== 'AI_REQUEST_MANAGER_CLOSED')) { assert.equal(r.traceId, TRACE, r.event); assert.equal(r.sessionId, SESSION, r.event); assert.equal(r.operationId, OP, r.event); }
  assert.doesNotMatch(JSON.stringify(rows), /WahramV|12345678|@Bot hello/);
});

test('large timeline is streamed under a small V8 heap', { timeout: 30000 }, async t => {
  const f = await fixture(t), file = path.join(f.root, 'minecraft/chat/many.jsonl');
  await fs.mkdir(path.dirname(file), { recursive: true });
  const handle = await fs.open(file, 'w');
  const line = JSON.stringify(row('2026-12-08T00:00:00Z', 'chat', 'MESSAGE_RECEIVED')) + '\n';
  const block = line.repeat(1000);
  try { for (let i = 0; i < 125; i++) await handle.writeFile(block); } finally { await handle.close(); }
  const output = path.join(os.tmpdir(), 'filbot-large-' + process.pid + '-' + Date.now() + '.jsonl'); t.after(() => fs.rm(output, { force: true }));
  const result = spawnSync(process.execPath, ['--max-old-space-size=32', path.join(ROOT, 'tools/logs-range.js'), '--root', f.root, '--output', output], { cwd: ROOT, encoding: 'utf8', timeout: 25000 });
  assert.equal(result.status, 0, result.stderr); assert.match(result.stderr, /matched 125000/);
});

test('external merge reads more than 256 segments with bounded input descriptors', { timeout: 20000 }, async t => {
  const f = await fixture(t); const lines = [];
  for (let i = 0; i < 300; i++) {
    const when = new Date(Date.parse('2026-12-08T00:00:00Z') + (299 - i) * 1000).toISOString();
    const rec = row(when, i % 2 ? 'minecraft.chat' : 'ai.requests', 'MESSAGE_RECEIVED', { sequence: i + 1 });
    const target = `archive/${i % 2 ? 'minecraft/chat' : 'ai/requests'}/${String(i).padStart(4, '0')}.jsonl${i % 3 === 0 ? '.gz' : ''}`;
    lines.push(f.file(target, i % 3 === 0 ? zlib.gzipSync(JSON.stringify(rec) + '\n') : JSON.stringify(rec) + '\n'));
  }
  await Promise.all(lines);
  const output = cli(f.root, '--trace', TRACE, '--format', 'jsonl'); assert.equal(output.status, 0, output.stderr);
  const result = output.stdout.trim().split('\n').map(JSON.parse); assert.equal(result.length, 300);
  assert.ok(result.every((r, i) => !i || Date.parse(result[i - 1].timestamp) <= Date.parse(r.timestamp)));
  assert.match(output.stderr, /300 files \(100 archives\), matched 300/);
});

test('refuses a symlink log root rather than traversing outside the requested tree', async t => {
  const f = await fixture(t); await f.file('minecraft/chat/log.jsonl', JSON.stringify(row('2026-12-08T12:00:00Z', 'minecraft.chat', 'MESSAGE_RECEIVED')) + '\n');
  const symlink = f.root + '-link'; await fs.symlink(f.root, symlink); t.after(() => fs.unlink(symlink));
  const result = cli(symlink); assert.notEqual(result.status, 0); assert.match(result.stderr, /Unsafe log directory/);
});

test('timeline exports strip fake credentials by default and require explicit raw opt-in', async t => {
  const f=await fixture(t), secrets=['pw-FAKE-12','Bearer-FAKE-34','api-FAKE-56','cookie-FAKE-78','query-FAKE-90'];
  const entry=row('2026-12-08T00:00:00Z','minecraft.chat','MESSAGE_RECEIVED',{password:secrets[0],headers:{authorization:secrets[1]},context:{messageLength:3,apiKey:secrets[2],cookie:secrets[3],url:'https://example.invalid/?token='+secrets[4]},error:{message:secrets.join(' ')}});
  const file=await f.file('minecraft/chat/today.jsonl',JSON.stringify(entry)+'\n');
  const output=path.join(os.tmpdir(),`filbot-safe-${process.pid}-${Date.now()}.jsonl`); t.after(()=>fs.rm(output,{force:true}));
  let result=cli(f.root,'--format','jsonl','--output',output); assert.equal(result.status,0,result.stderr); const text=await fs.readFile(output,'utf8');
  for(const secret of secrets) assert.ok(!text.includes(secret)); assert.equal(JSON.parse(text).context.messageLength,3);
  result=cli(f.root,'--format','jsonl','--unsafe-raw'); assert.equal(result.status,0); assert.ok(result.stdout.includes(secrets[0]));
  assert.ok((await fs.readFile(file,'utf8')).includes(secrets[0]));
});

test('legacy range output minimizes credentials without modifying historical bytes', async t => {
  const f=await fixture(t), secret='legacy-password-FAKE-612'; const original=JSON.stringify({timestamp:'2026-12-08T00:00:00Z',kind:'session',sequence:1,password:secret,headers:{authorization:secret}})+'\n';
  const file=await f.file('session-history.jsonl',original); const result=cli(f.root,'--include-legacy','--format','jsonl','--context');
  assert.equal(result.status,0,result.stderr); assert.doesNotMatch(result.stdout,/legacy-password-FAKE-612/); assert.equal(JSON.parse(result.stdout).event,'LEGACY_SESSION'); assert.equal(await fs.readFile(file,'utf8'),original);
});
